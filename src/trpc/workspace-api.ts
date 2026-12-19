import { TRPCError } from "@trpc/server";
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import {
	type RuntimeAgentId,
	type RuntimeGitCheckoutResponse,
	type RuntimeGitDiscardResponse,
	type RuntimeGitSummaryResponse,
	type RuntimeGitSyncAction,
	type RuntimeGitSyncResponse,
	type RuntimeTaskCommitLandedResponse,
	type RuntimeTaskCommitResponse,
	type RuntimeTaskSessionSummary,
	type RuntimeTaskStateBeforeHooksResponse,
	type RuntimeWorkspaceChangesMode,
	type RuntimeWorkspaceFileSearchResponse,
	type RuntimeWorkspaceStateResponse,
	runtimeAgentIdSchema,
} from "../core/api-contract";
import {
	parseGitCheckoutRequest,
	parseWorktreeDeleteRequest,
	parseWorktreeEnsureRequest,
} from "../core/api-validation";
import { createHomeAgentSessionId } from "../core/home-agent-session";
import { EARLIER_TASKS_CHAT_ID } from "../core/task-board-mutations";
import { getIndicationApprovalRegistry } from "../indications/indication-approvals";
import {
	checkProjectIndicationSecret,
	loadProjectIndicationsResponse,
	requestIndicationApproval,
	saveProjectIndicationsResponse,
} from "../indications/indications-api";
import { getRuntimeIndicationScheduler } from "../indications/runtime-indication-scheduler";
import {
	activateKanbanChat,
	createKanbanChatGroup,
	deleteKanbanChat,
	deleteKanbanChatGroup,
	loadKanbanChatMessages,
	loadKanbanChats,
	moveKanbanChat,
	renameKanbanChat,
	saveWorkspaceState,
	startKanbanChat,
	updateKanbanChatGroup,
	WorkspaceStateConflictError,
} from "../state/workspace-state";
import type { TerminalSessionManager } from "../terminal/session-manager";
import { columnToTaskState, type TaskStateHookService } from "../workflow/task-state-hooks";
import {
	createEmptyWorkspaceChangesResponse,
	getWorkspaceChanges,
	getWorkspaceChangesBetweenRefs,
	getWorkspaceChangesFromRef,
} from "../workspace/get-workspace-changes";
import { getCommitDiff, getGitLog, getGitRefs } from "../workspace/git-history";
import { discardGitChanges, getGitSyncSummary, runGitCheckoutAction, runGitSyncAction } from "../workspace/git-sync";
import { searchWorkspaceFiles } from "../workspace/search-workspace-files";
import { getTaskCommitLandedOnBase } from "../workspace/task-commit-landed";
import { commitTaskToBase } from "../workspace/task-commit-to-base";
import {
	deleteTaskWorktree,
	ensureTaskWorktreeIfDoesntExist,
	getTaskWorkspaceInfo,
	resolveTaskCwd,
} from "../workspace/task-worktree";
import type { RuntimeTrpcContext } from "./app-router";

export interface CreateWorkspaceApiDependencies {
	ensureTerminalManagerForWorkspace: (workspaceId: string, repoPath: string) => Promise<TerminalSessionManager>;
	getScopedClineTaskSessionService: (scope: {
		workspaceId: string;
		workspacePath: string;
	}) => Promise<ClineTaskSessionService>;
	broadcastRuntimeWorkspaceStateUpdated: (workspaceId: string, workspacePath: string) => Promise<void> | void;
	broadcastRuntimeProjectsUpdated: (preferredCurrentProjectId: string | null) => Promise<void> | void;
	broadcastTaskChatCleared?: (workspaceId: string, taskId: string) => void;
	buildWorkspaceStateSnapshot: (workspaceId: string, workspacePath: string) => Promise<RuntimeWorkspaceStateResponse>;
	/** Runs the user's task state hooks; left out, no hooks run. */
	taskStateHooks?: TaskStateHookService;
}

function normalizeOptionalTaskWorkspaceScopeInput(
	input: { taskId: string; baseRef: string } | null,
): { taskId: string; baseRef: string } | null {
	if (!input) {
		return null;
	}
	const taskId = input.taskId.trim();
	const baseRef = input.baseRef.trim();
	if (!taskId || !baseRef) {
		throw new Error("baseRef query parameter requires taskId.");
	}
	return {
		taskId,
		baseRef,
	};
}

function normalizeRequiredTaskWorkspaceScopeInput(input: {
	taskId: string;
	baseRef: string;
	mode?: RuntimeWorkspaceChangesMode;
}): {
	taskId: string;
	baseRef: string;
	mode: RuntimeWorkspaceChangesMode;
} {
	const taskId = input.taskId.trim();
	const baseRef = input.baseRef.trim();
	if (!taskId) {
		throw new Error("Missing taskId query parameter.");
	}
	if (!baseRef) {
		throw new Error("Missing baseRef query parameter.");
	}
	const mode: RuntimeWorkspaceChangesMode = input.mode ?? "working_copy";
	return {
		taskId,
		baseRef,
		mode,
	};
}

function isActiveTaskSessionState(summary: RuntimeTaskSessionSummary | null): boolean {
	return summary?.state === "running" || summary?.state === "awaiting_review";
}

function selectLastTurnSummary(
	terminalSummary: RuntimeTaskSessionSummary | null,
	clineSummary: RuntimeTaskSessionSummary | null,
): RuntimeTaskSessionSummary | null {
	if (!terminalSummary) {
		return clineSummary;
	}
	if (!clineSummary) {
		return terminalSummary;
	}
	const terminalIsActive = isActiveTaskSessionState(terminalSummary);
	const clineIsActive = isActiveTaskSessionState(clineSummary);
	if (terminalIsActive !== clineIsActive) {
		return clineIsActive ? clineSummary : terminalSummary;
	}
	if (terminalSummary.updatedAt !== clineSummary.updatedAt) {
		return terminalSummary.updatedAt > clineSummary.updatedAt ? terminalSummary : clineSummary;
	}
	if (clineSummary.agentId === "cline" && terminalSummary.agentId !== "cline") {
		return clineSummary;
	}
	return terminalSummary;
}

function createEmptyGitSummaryErrorResponse(error: unknown): RuntimeGitSummaryResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		error: message,
	};
}

function createEmptyGitSyncErrorResponse(action: RuntimeGitSyncAction, error: unknown): RuntimeGitSyncResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		action,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function createEmptyGitCheckoutErrorResponse(error: unknown): RuntimeGitCheckoutResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		branch: "",
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function createEmptyGitDiscardErrorResponse(error: unknown): RuntimeGitDiscardResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function isMissingTaskWorktreeError(error: unknown): boolean {
	if (!(error instanceof Error)) {
		return false;
	}
	return error.message.startsWith("Task worktree not found for task ");
}

export function createWorkspaceApi(deps: CreateWorkspaceApiDependencies): RuntimeTrpcContext["workspaceApi"] {
	return {
		loadGitSummary: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input);
				let summaryCwd = workspaceScope.workspacePath;
				if (taskScope) {
					summaryCwd = await resolveTaskCwd({
						cwd: workspaceScope.workspacePath,
						taskId: taskScope.taskId,
						baseRef: taskScope.baseRef,
						ensure: false,
					});
				}
				const summary = await getGitSyncSummary(summaryCwd);
				return {
					ok: true,
					summary,
				} satisfies RuntimeGitSummaryResponse;
			} catch (error) {
				return createEmptyGitSummaryErrorResponse(error);
			}
		},
		runGitSyncAction: async (workspaceScope, input) => {
			try {
				return await runGitSyncAction({
					cwd: workspaceScope.workspacePath,
					action: input.action,
				});
			} catch (error) {
				return createEmptyGitSyncErrorResponse(input.action, error);
			}
		},
		checkoutGitBranch: async (workspaceScope, input) => {
			try {
				const body = parseGitCheckoutRequest(input);
				const response = await runGitCheckoutAction({
					cwd: workspaceScope.workspacePath,
					branch: body.branch,
				});
				if (response.ok) {
					void deps.broadcastRuntimeWorkspaceStateUpdated(
						workspaceScope.workspaceId,
						workspaceScope.workspacePath,
					);
				}
				return response;
			} catch (error) {
				return createEmptyGitCheckoutErrorResponse(error);
			}
		},
		discardGitChanges: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input);
				let discardCwd = workspaceScope.workspacePath;
				if (taskScope) {
					discardCwd = await resolveTaskCwd({
						cwd: workspaceScope.workspacePath,
						taskId: taskScope.taskId,
						baseRef: taskScope.baseRef,
						ensure: false,
					});
				}
				const response = await discardGitChanges({
					cwd: discardCwd,
				});
				if (response.ok) {
					void deps.broadcastRuntimeWorkspaceStateUpdated(
						workspaceScope.workspaceId,
						workspaceScope.workspacePath,
					);
				}
				return response;
			} catch (error) {
				return createEmptyGitDiscardErrorResponse(error);
			}
		},
		loadChanges: async (workspaceScope, input) => {
			const normalizedInput = normalizeRequiredTaskWorkspaceScopeInput(input);
			let taskCwd: string;
			try {
				taskCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: normalizedInput.taskId,
					baseRef: normalizedInput.baseRef,
					ensure: false,
				});
			} catch (error) {
				if (!isMissingTaskWorktreeError(error)) {
					throw error;
				}
				return await createEmptyWorkspaceChangesResponse(workspaceScope.workspacePath);
			}
			if (normalizedInput.mode === "last_turn") {
				const terminalManager = await deps.ensureTerminalManagerForWorkspace(
					workspaceScope.workspaceId,
					workspaceScope.workspacePath,
				);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = selectLastTurnSummary(
					terminalManager.getSummary(normalizedInput.taskId),
					clineTaskSessionService.getSummary(normalizedInput.taskId),
				);
				const fromCheckpoint = summary?.previousTurnCheckpoint;
				const toCheckpoint = summary?.latestTurnCheckpoint;
				if (!toCheckpoint) {
					return await createEmptyWorkspaceChangesResponse(taskCwd);
				}
				if (summary?.state === "running" || !fromCheckpoint) {
					return await getWorkspaceChangesFromRef({
						cwd: taskCwd,
						fromRef: toCheckpoint.commit,
					});
				}
				return await getWorkspaceChangesBetweenRefs({
					cwd: taskCwd,
					fromRef: fromCheckpoint.commit,
					toRef: toCheckpoint.commit,
				});
			}
			return await getWorkspaceChanges(taskCwd);
		},
		ensureWorktree: async (workspaceScope, input) => {
			const body = parseWorktreeEnsureRequest(input);
			return await ensureTaskWorktreeIfDoesntExist({
				cwd: workspaceScope.workspacePath,
				taskId: body.taskId,
				baseRef: body.baseRef,
			});
		},
		deleteWorktree: async (workspaceScope, input) => {
			const body = parseWorktreeDeleteRequest(input);
			return await deleteTaskWorktree({
				repoPath: workspaceScope.workspacePath,
				taskId: body.taskId,
			});
		},
		loadIndications: async (workspaceScope) => {
			return await loadProjectIndicationsResponse(workspaceScope.workspaceId);
		},
		saveIndications: async (workspaceScope, input) => {
			return await saveProjectIndicationsResponse(workspaceScope.workspaceId, input);
		},
		checkIndicationSecret: async (workspaceScope, input) => {
			return await checkProjectIndicationSecret(workspaceScope.workspaceId, input);
		},
		requestIndicationApproval: async (workspaceScope, input) => {
			return await requestIndicationApproval(workspaceScope.workspaceId, input);
		},
		listIndicationApprovals: (workspaceScope) => {
			return getIndicationApprovalRegistry().list(workspaceScope.workspaceId);
		},
		decideIndicationApproval: (workspaceScope, input) => {
			return getIndicationApprovalRegistry().decide(workspaceScope.workspaceId, input.approvalId, input.approved);
		},
		runIndicationNow: async (workspaceScope, input) => {
			try {
				const run = await getRuntimeIndicationScheduler().runNow(
					{ workspaceId: workspaceScope.workspaceId, repoPath: workspaceScope.workspacePath },
					input.indicationId,
				);
				return { ok: run.outcome === "started", run, ...(run.message ? { error: run.message } : {}) };
			} catch (error) {
				return { ok: false, run: null, error: error instanceof Error ? error.message : String(error) };
			}
		},
		runTaskStateBeforeHooks: async (workspaceScope, input) => {
			const hooks = deps.taskStateHooks;
			if (!hooks) {
				return { ok: true, blocked: false } satisfies RuntimeTaskStateBeforeHooksResponse;
			}
			try {
				const snapshot = await deps.buildWorkspaceStateSnapshot(
					workspaceScope.workspaceId,
					workspaceScope.workspacePath,
				);
				const column = snapshot.board.columns.find((candidate) =>
					candidate.cards.some((card) => card.id === input.taskId),
				);
				const card = column?.cards.find((candidate) => candidate.id === input.taskId);
				if (!column || !card) {
					return { ok: true, blocked: false } satisfies RuntimeTaskStateBeforeHooksResponse;
				}
				const result = await hooks.runBeforeHooks(workspaceScope, {
					taskId: card.id,
					title: card.title,
					baseRef: card.baseRef,
					from: columnToTaskState(column.id),
					to: input.toState,
				});
				return { ok: true, ...result };
			} catch (error) {
				return {
					ok: false,
					blocked: true,
					message: error instanceof Error ? error.message : String(error),
				} satisfies RuntimeTaskStateBeforeHooksResponse;
			}
		},
		checkTaskCommitLanded: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeRequiredTaskWorkspaceScopeInput(input);
				const taskCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
				const result = await getTaskCommitLandedOnBase({
					cwd: taskCwd,
					baseRef: taskScope.baseRef,
					startCommit: input.startCommit ?? null,
				});
				return {
					ok: true,
					landed: result.landed,
					reason: result.reason,
					cherryPicked: result.cherryPicked,
				} satisfies RuntimeTaskCommitLandedResponse;
			} catch (error) {
				return {
					ok: false,
					landed: false,
					reason: "git_error",
					error: error instanceof Error ? error.message : String(error),
				} satisfies RuntimeTaskCommitLandedResponse;
			}
		},
		commitTaskToBase: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeRequiredTaskWorkspaceScopeInput(input);
				const cwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
				const result = await commitTaskToBase({ cwd, baseRef: taskScope.baseRef, message: input.message });
				return (
					result.committed ? { committed: true } : { committed: false, error: result.reason }
				) satisfies RuntimeTaskCommitResponse;
			} catch (error) {
				return {
					committed: false,
					error: error instanceof Error ? error.message : String(error),
				} satisfies RuntimeTaskCommitResponse;
			}
		},
		loadTaskContext: async (workspaceScope, input) => {
			const normalizedInput = normalizeRequiredTaskWorkspaceScopeInput(input);
			return await getTaskWorkspaceInfo({
				cwd: workspaceScope.workspacePath,
				taskId: normalizedInput.taskId,
				baseRef: normalizedInput.baseRef,
			});
		},
		searchFiles: async (workspaceScope, input) => {
			const query = input.query.trim();
			const limit = input.limit;
			const files = await searchWorkspaceFiles(workspaceScope.workspacePath, query, limit);
			return {
				query,
				files,
			} satisfies RuntimeWorkspaceFileSearchResponse;
		},
		loadKanbanChatMessages: async (workspaceScope, input) => ({
			messages: await loadKanbanChatMessages(workspaceScope.workspacePath, input.chatId),
		}),
		loadKanbanChats: async (workspaceScope) => await loadKanbanChats(workspaceScope.workspacePath),
		activateKanbanChat: async (workspaceScope, input) => {
			await activateKanbanChat(workspaceScope.workspacePath, input.chatId);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		renameKanbanChat: async (workspaceScope, input) => {
			await renameKanbanChat(workspaceScope.workspacePath, input.chatId, input.title);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		moveKanbanChat: async (workspaceScope, input) => {
			await moveKanbanChat(workspaceScope.workspacePath, input.chatId, input.groupId);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		createKanbanChatGroup: async (workspaceScope, input) => {
			await createKanbanChatGroup(workspaceScope.workspacePath, input);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		updateKanbanChatGroup: async (workspaceScope, input) => {
			await updateKanbanChatGroup(workspaceScope.workspacePath, input);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		deleteKanbanChatGroup: async (workspaceScope, input) => {
			await deleteKanbanChatGroup(workspaceScope.workspacePath, input.groupId);
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		deleteKanbanChat: async (workspaceScope, input) => {
			const history = await loadKanbanChats(workspaceScope.workspacePath);
			const chat = history.chats.find((candidate) => candidate.id === input.chatId);
			// "Earlier tasks" is no chat: having no session id there does not mean the shared session.
			if (!chat || chat.id === EARLIER_TASKS_CHAT_ID) {
				return history;
			}
			const toSessionId = (agentId: RuntimeAgentId) =>
				createHomeAgentSessionId(workspaceScope.workspaceId, agentId, chat.sessionChatId ?? undefined);
			const terminalManager = await deps.ensureTerminalManagerForWorkspace(
				workspaceScope.workspaceId,
				workspaceScope.workspacePath,
			);
			// The chat may have been used with several agents, when the selected one changed.
			for (const agentId of runtimeAgentIdSchema.options) {
				terminalManager.stopTaskSession(toSessionId(agentId));
			}
			// First, so that the chat stays listed, to try again, when its conversation cannot be deleted.
			const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
			await clineTaskSessionService.deleteTaskSession(toSessionId("cline"));
			await deleteKanbanChat(workspaceScope.workspacePath, chat.id);
			deps.broadcastTaskChatCleared?.(workspaceScope.workspaceId, toSessionId("cline"));
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		startKanbanChat: async (workspaceScope, input) => {
			// The session keeps its own conversation, so there are no messages to save.
			await startKanbanChat(workspaceScope.workspacePath, [], input ?? {});
			return await loadKanbanChats(workspaceScope.workspacePath);
		},
		loadState: async (workspaceScope) => {
			const snapshot = await deps.buildWorkspaceStateSnapshot(
				workspaceScope.workspaceId,
				workspaceScope.workspacePath,
			);
			void deps.taskStateHooks?.observeBoard(workspaceScope, snapshot.board);
			return snapshot;
		},
		notifyStateUpdated: async (workspaceScope) => {
			// The CLI (for example the Kanban Agent) saved the board itself: run its moves' after hooks.
			if (deps.taskStateHooks) {
				const hooks = deps.taskStateHooks;
				void deps
					.buildWorkspaceStateSnapshot(workspaceScope.workspaceId, workspaceScope.workspacePath)
					.then((snapshot) => hooks.observeBoard(workspaceScope, snapshot.board))
					.catch(() => null);
			}
			void deps.broadcastRuntimeWorkspaceStateUpdated(workspaceScope.workspaceId, workspaceScope.workspacePath);
			void deps.broadcastRuntimeProjectsUpdated(workspaceScope.workspaceId);
			return {
				ok: true,
			};
		},
		saveState: async (workspaceScope, input) => {
			try {
				const terminalManager = await deps.ensureTerminalManagerForWorkspace(
					workspaceScope.workspaceId,
					workspaceScope.workspacePath,
				);
				for (const summary of terminalManager.listSummaries()) {
					input.sessions[summary.taskId] = summary;
				}
				const response = await saveWorkspaceState(workspaceScope.workspacePath, input);
				void deps.taskStateHooks?.observeBoard(workspaceScope, response.board);
				void deps.broadcastRuntimeWorkspaceStateUpdated(workspaceScope.workspaceId, workspaceScope.workspacePath);
				void deps.broadcastRuntimeProjectsUpdated(workspaceScope.workspaceId);
				return response;
			} catch (error) {
				if (error instanceof WorkspaceStateConflictError) {
					throw new TRPCError({
						code: "CONFLICT",
						message: error.message,
						cause: {
							currentRevision: error.currentRevision,
						},
					});
				}
				throw error;
			}
		},
		loadWorkspaceChanges: async (workspaceScope) => {
			return await getWorkspaceChanges(workspaceScope.workspacePath);
		},
		loadGitLog: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input.taskScope ?? null);
			let logCwd = workspaceScope.workspacePath;
			if (taskScope) {
				logCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getGitLog({
				cwd: logCwd,
				ref: input.ref ?? null,
				refs: input.refs ?? null,
				maxCount: input.maxCount,
				skip: input.skip,
			});
		},
		loadGitRefs: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input ?? null);
			let refsCwd = workspaceScope.workspacePath;
			if (taskScope) {
				refsCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getGitRefs(refsCwd);
		},
		loadCommitDiff: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input.taskScope ?? null);
			let diffCwd = workspaceScope.workspacePath;
			if (taskScope) {
				diffCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getCommitDiff({
				cwd: diffCwd,
				commitHash: input.commitHash,
			});
		},
	};
}

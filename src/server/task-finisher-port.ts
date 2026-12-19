// Connects the task finisher to the runtime: the same operations the board page calls, made from the
// server, plus the card moves the page would have made.
import type { RuntimeBoardData, RuntimeTaskSessionSummary, RuntimeWorkspaceStateResponse } from "../core/api-contract";
import { holdsAutoCommit } from "../core/failed-checks";
import { moveTaskToColumn, trashTaskAndGetReadyLinkedTaskIds } from "../core/task-board-mutations";
import { mutateWorkspaceState } from "../state/workspace-state";
import type { RuntimeTrpcContext, RuntimeTrpcWorkspaceScope } from "../trpc/app-router";
import type { FinisherCandidate, FinisherWorkspace, TaskFinisherPort } from "../workflow/server-task-finisher";

export interface TaskFinisherPortDependencies {
	listWorkspaces: () => FinisherWorkspace[];
	hasOpenPage: (workspace: FinisherWorkspace) => boolean;
	buildWorkspaceStateSnapshot: (workspaceId: string, workspacePath: string) => Promise<RuntimeWorkspaceStateResponse>;
	listAgentSummaries: (workspace: FinisherWorkspace) => Promise<RuntimeTaskSessionSummary[]>;
	usesClineChat: (workspace: FinisherWorkspace) => Promise<boolean>;
	createApis: () => Promise<Pick<RuntimeTrpcContext, "runtimeApi" | "workspaceApi">>;
	log: (message: string) => void;
}

const PASTE_SUBMIT_DELAY_MS = 200;

function toScope(workspace: FinisherWorkspace): RuntimeTrpcWorkspaceScope {
	return { workspaceId: workspace.workspaceId, workspacePath: workspace.workspacePath };
}

/** Cards linked to another card are left to the page, which also starts the tasks that were waiting. */
export function selectFinisherCandidates(
	workspace: FinisherWorkspace,
	board: RuntimeBoardData,
	sessions: Record<string, RuntimeTaskSessionSummary>,
): FinisherCandidate[] {
	const linkedTaskIds = new Set(board.dependencies.flatMap((link) => [link.fromTaskId, link.toTaskId]));
	const candidates: FinisherCandidate[] = [];
	for (const column of board.columns) {
		if (column.id !== "in_progress" && column.id !== "review") {
			continue;
		}
		for (const card of column.cards) {
			const commitsItself = card.autoReviewEnabled === true && (card.autoReviewMode ?? "commit") === "commit";
			if (!commitsItself || linkedTaskIds.has(card.id)) {
				continue;
			}
			// The owner decides what happens to work whose agent says it is not finished.
			if (column.id === "review" && holdsAutoCommit(sessions[card.id])) {
				continue;
			}
			candidates.push({
				workspace,
				taskId: card.id,
				title: card.title,
				prompt: card.prompt,
				baseRef: card.baseRef,
				columnId: column.id,
				summary: sessions[card.id] ?? null,
			});
		}
	}
	return candidates;
}

export function createTaskFinisherPort(deps: TaskFinisherPortDependencies): TaskFinisherPort {
	const isBlockedByHook = async (candidate: FinisherCandidate, toState: "review" | "done"): Promise<boolean> => {
		const { workspaceApi } = await deps.createApis();
		const result = await workspaceApi.runTaskStateBeforeHooks(toScope(candidate.workspace), {
			taskId: candidate.taskId,
			toState,
		});
		return result.blocked;
	};

	/** Saves a card move made here and tells open pages about it. Returns false if the card had already moved. */
	const moveCard = async (candidate: FinisherCandidate, to: "review" | "trash"): Promise<boolean> => {
		const mutation = await mutateWorkspaceState(candidate.workspace.workspacePath, (state) => {
			const isThere = state.board.columns.some(
				(column) => column.id === candidate.columnId && column.cards.some((card) => card.id === candidate.taskId),
			);
			if (!isThere) {
				return { board: state.board, value: false, save: false };
			}
			const moved =
				to === "trash"
					? trashTaskAndGetReadyLinkedTaskIds(state.board, candidate.taskId)
					: moveTaskToColumn(state.board, candidate.taskId, to);
			return { board: moved.board, value: moved.moved, save: moved.moved };
		});
		if (mutation.value) {
			const { workspaceApi } = await deps.createApis();
			await workspaceApi.notifyStateUpdated(toScope(candidate.workspace));
		}
		return mutation.value;
	};

	return {
		log: deps.log,
		hasOpenPage: deps.hasOpenPage,
		listCandidates: async () => {
			const candidates: FinisherCandidate[] = [];
			for (const workspace of deps.listWorkspaces()) {
				const snapshot = await deps.buildWorkspaceStateSnapshot(workspace.workspaceId, workspace.workspacePath);
				const sessions = { ...snapshot.sessions };
				for (const summary of await deps.listAgentSummaries(workspace)) {
					sessions[summary.taskId] = summary;
				}
				candidates.push(...selectFinisherCandidates(workspace, snapshot.board, sessions));
			}
			return candidates;
		},
		moveToReview: async (candidate) => {
			if (await isBlockedByHook(candidate, "review")) {
				return false;
			}
			await moveCard(candidate, "review");
			return true;
		},
		review: async (candidate) => {
			const { runtimeApi } = await deps.createApis();
			const scope = toScope(candidate.workspace);
			const config = await runtimeApi.loadConfig(scope);
			const reviewer = config.workflowAgents.reviewer;
			if (!reviewer.enabled) {
				return { kind: "approved" };
			}
			const result = await runtimeApi.reviewTask(scope, {
				taskId: candidate.taskId,
				baseRef: candidate.baseRef,
				taskPrompt: candidate.prompt,
			});
			if (result.superseded) {
				return { kind: "busy" };
			}
			if (!result.ok || !result.verdict) {
				deps.log(`Reviewer failed for task ${candidate.taskId}: ${result.error ?? "unknown error"}`);
				return { kind: "failed" };
			}
			return result.verdict === "approve"
				? { kind: "approved" }
				: { kind: "changes", feedback: result.feedback, maxRounds: reviewer.maxRounds };
		},
		sendFeedback: async (candidate, prompt) => {
			const { runtimeApi } = await deps.createApis();
			const scope = toScope(candidate.workspace);
			const { taskId } = candidate;
			if (await deps.usesClineChat(candidate.workspace)) {
				return (await runtimeApi.sendTaskChatMessage(scope, { taskId, text: prompt, mode: "act", automated: true }))
					.ok;
			}
			const pasted = await runtimeApi.sendTaskSessionInput(scope, {
				taskId,
				text: `\u001b[200~${prompt}\u001b[201~`,
				appendNewline: false,
				automated: true,
			});
			if (!pasted.ok) {
				return false;
			}
			await new Promise<void>((resolve) => setTimeout(resolve, PASTE_SUBMIT_DELAY_MS));
			return (
				await runtimeApi.sendTaskSessionInput(scope, { taskId, text: "\r", appendNewline: false, automated: true })
			).ok;
		},
		commit: async (candidate) => {
			const { workspaceApi } = await deps.createApis();
			const scope = toScope(candidate.workspace);
			const { taskId, baseRef } = candidate;
			const committed = await workspaceApi.commitTaskToBase(scope, { taskId, baseRef, message: candidate.title });
			const check = await workspaceApi.checkTaskCommitLanded(scope, { taskId, baseRef, startCommit: null });
			// Done deletes the worktree, so only a commit seen on the base branch counts.
			const landed = check.ok && check.landed && (committed.committed || check.cherryPicked === true);
			if (!landed) {
				deps.log(`Task ${taskId} stays in Review: ${committed.error ?? check.error ?? check.reason}`);
			}
			return landed;
		},
		finish: async (candidate) => {
			if (await isBlockedByHook(candidate, "done")) {
				return false;
			}
			if (!(await moveCard(candidate, "trash"))) {
				return true;
			}
			const { runtimeApi, workspaceApi } = await deps.createApis();
			const scope = toScope(candidate.workspace);
			await runtimeApi.stopTaskSession(scope, { taskId: candidate.taskId });
			const removed = await workspaceApi.deleteWorktree(scope, { taskId: candidate.taskId });
			if (!removed.ok) {
				deps.log(`Could not delete the worktree of task ${candidate.taskId}: ${removed.error}`);
			}
			return true;
		},
	};
}

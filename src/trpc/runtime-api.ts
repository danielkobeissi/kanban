// Coordinates the runtime-side TRPC handlers used by the browser.
// This is the main backend entrypoint for sessions, settings, git, and
// workspace actions, but detailed Cline, terminal, and config behavior
// should stay in focused services instead of accumulating here.

import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { TRPCError } from "@trpc/server";
import { createClineMcpRuntimeService } from "../cline-sdk/cline-mcp-runtime-service";
import { createClineMcpSettingsService } from "../cline-sdk/cline-mcp-settings-service";
import { createClineProviderService } from "../cline-sdk/cline-provider-service";
import { isClineClearSlashCommand } from "../cline-sdk/cline-slash-commands";
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import { toKanbanChatMessages } from "../cline-sdk/kanban-chat-transcript";
import { readProjectRules } from "../config/project-rules";
import type { RuntimeConfigState } from "../config/runtime-config";
import {
	readClinePassForOpenWeightModelsEnabled,
	updateGlobalRuntimeConfig,
	updateRuntimeConfig,
} from "../config/runtime-config";
import type {
	RuntimeCommandRunResponse,
	RuntimeRunUpdateResponse,
	RuntimeTaskSessionSummary,
	RuntimeUpdateStatusResponse,
} from "../core/api-contract";
import {
	parseClineAccountSwitchRequest,
	parseClineAddProviderRequest,
	parseClineDeviceAuthCompleteRequest,
	parseClineMcpOAuthRequest,
	parseClineMcpSettingsSaveRequest,
	parseClineOauthLoginRequest,
	parseClineProviderModelsRequest,
	parseClineProviderSettingsSaveRequest,
	parseClineUpdateProviderRequest,
	parseCommandRunRequest,
	parseRuntimeConfigSaveRequest,
	parseShellSessionStartRequest,
	parseTaskChatAbortRequest,
	parseTaskChatCancelRequest,
	parseTaskChatMessagesRequest,
	parseTaskChatReloadRequest,
	parseTaskChatSendRequest,
	parseTaskReviewRequest,
	parseTaskSessionInputRequest,
	parseTaskSessionStartRequest,
	parseTaskSessionStopRequest,
} from "../core/api-validation";
import { isHomeAgentSessionId, parseHomeAgentSessionId } from "../core/home-agent-session";
import { buildTaskRestartPrompt } from "../core/task-session-staleness";
import { resolveTaskTitle } from "../core/task-title.js";
import { buildProjectIndicationsPromptSection, type IndicationAgentRole } from "../indications/indications-prompt";
import { listProjectIndications } from "../indications/indications-store";
import { resolveAppendSystemPromptCommandPrefix } from "../prompts/append-system-prompt";
import { openInBrowser } from "../server/browser";
import { noteKanbanChatMessage, startKanbanChat } from "../state/workspace-state";
import { buildRuntimeConfigResponse, resolveAgentCommand } from "../terminal/agent-registry";
import type { TerminalSessionManager } from "../terminal/session-manager";
import type { AgentInbox } from "../workflow/agent-inbox";
import { DEFAULT_TASK_ACTIVITY_LIMIT, formatChatActivityLines } from "../workflow/task-activity";
import { appendTaskHandoffSections } from "../workflow/task-handoff-kickoff";
import type { TaskOrchestrator } from "../workflow/task-orchestrator";
import { ORCHESTRATOR_KICKOFF_SECTION } from "../workflow/task-orchestrator-messages";
import type { TaskStateHookService } from "../workflow/task-state-hooks";
import { buildPlanningSessionSummary, planTask, reviewTask } from "../workflow/task-workflow-service";
import { buildExecutorPromptWithRules } from "../workflow/workflow-prompts";
import { resolveTaskCwd } from "../workspace/task-worktree";
import { captureTaskTurnCheckpoint } from "../workspace/turn-checkpoints";
import type { RuntimeTrpcContext, RuntimeTrpcWorkspaceScope } from "./app-router";

export interface CreateRuntimeApiDependencies {
	getActiveWorkspaceId: () => string | null;
	getActiveRuntimeConfig?: () => RuntimeConfigState;
	loadScopedRuntimeConfig: (scope: RuntimeTrpcWorkspaceScope) => Promise<RuntimeConfigState>;
	setActiveRuntimeConfig: (config: RuntimeConfigState) => void;
	getScopedTerminalManager: (scope: RuntimeTrpcWorkspaceScope) => Promise<TerminalSessionManager>;
	getScopedClineTaskSessionService: (scope: RuntimeTrpcWorkspaceScope) => Promise<ClineTaskSessionService>;
	resolveInteractiveShellCommand: () => { binary: string; args: string[] };
	runCommand: (command: string, cwd: string) => Promise<RuntimeCommandRunResponse>;
	broadcastClineMcpAuthStatusesUpdated?: (
		statuses: Awaited<ReturnType<ReturnType<typeof createClineMcpRuntimeService>["getAuthStatuses"]>>,
	) => void;
	broadcastTaskChatCleared?: (workspaceId: string, taskId: string) => void;
	bumpClineSessionContextVersion?: () => void;
	prepareForStateReset?: () => Promise<void>;
	getUpdateStatus: () => RuntimeUpdateStatusResponse;
	runUpdateNow: () => Promise<RuntimeRunUpdateResponse>;
	/** Runs the user's task state hooks; left out, no hooks run. */
	taskStateHooks?: TaskStateHookService;
	/** Delivers messages between the project's agents; left out, agents cannot message each other. */
	agentInbox?: AgentInbox;
	/** Keeps blocked tasks moving; left out, nothing does. */
	orchestrator?: TaskOrchestrator;
	/** Shows a task's status while its planner runs (a summary), and clears it (null) afterwards. */
	setTaskPlanningSummary?: (
		scope: RuntimeTrpcWorkspaceScope,
		taskId: string,
		summary: RuntimeTaskSessionSummary | null,
		options?: { broadcastCleared?: boolean },
	) => void;
}

async function resolveExistingTaskCwdOrEnsure(options: {
	cwd: string;
	taskId: string;
	baseRef: string;
}): Promise<string> {
	try {
		return await resolveTaskCwd({
			cwd: options.cwd,
			taskId: options.taskId,
			baseRef: options.baseRef,
			ensure: false,
		});
	} catch {
		return await resolveTaskCwd({
			cwd: options.cwd,
			taskId: options.taskId,
			baseRef: options.baseRef,
			ensure: true,
		});
	}
}

export function createRuntimeApi(deps: CreateRuntimeApiDependencies): RuntimeTrpcContext["runtimeApi"] {
	const noteTaskStopped = async (scope: RuntimeTrpcWorkspaceScope, taskId: string): Promise<void> => {
		if (!isHomeAgentSessionId(taskId)) {
			await deps.orchestrator?.noteTaskEvent(scope, taskId, "stopped_by_user");
		}
	};
	const noteTaskResumed = async (
		scope: RuntimeTrpcWorkspaceScope,
		request: { taskId: string; automated?: boolean },
	): Promise<void> => {
		if (!isHomeAgentSessionId(request.taskId)) {
			await deps.orchestrator?.noteTaskEvent(
				scope,
				request.taskId,
				request.automated ? "resumed_by_automation" : "resumed_by_user",
			);
		}
	};
	const clineProviderService = createClineProviderService({
		isClinePassRoutingEnabled: readClinePassForOpenWeightModelsEnabled,
	});
	const clineMcpSettingsService = createClineMcpSettingsService();
	const clineMcpRuntimeService = createClineMcpRuntimeService({
		onAuthStatusesChanged: (statuses) => {
			deps.broadcastClineMcpAuthStatusesUpdated?.(statuses);
		},
	});
	const debugResetTargetPaths = [
		join(homedir(), ".cline", "data"),
		join(homedir(), ".cline", "kanban"),
		join(homedir(), ".cline", "worktrees"),
	] as const;

	const buildConfigResponse = (runtimeConfig: RuntimeConfigState) =>
		buildRuntimeConfigResponse(runtimeConfig, clineProviderService.getProviderSettingsSummary());

	return {
		loadConfig: async (workspaceScope) => {
			const activeRuntimeConfig = deps.getActiveRuntimeConfig?.();
			if (!workspaceScope && !activeRuntimeConfig) {
				throw new Error("No active runtime config provider is available.");
			}
			let scopedRuntimeConfig: RuntimeConfigState;
			if (workspaceScope) {
				scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
			} else if (activeRuntimeConfig) {
				scopedRuntimeConfig = activeRuntimeConfig;
			} else {
				throw new Error("No active runtime config provider is available.");
			}
			return buildConfigResponse(scopedRuntimeConfig);
		},
		saveConfig: async (workspaceScope, input) => {
			const parsed = parseRuntimeConfigSaveRequest(input);
			let nextRuntimeConfig: RuntimeConfigState;
			if (workspaceScope) {
				nextRuntimeConfig = await updateRuntimeConfig(workspaceScope.workspacePath, parsed);
			} else {
				const activeRuntimeConfig = deps.getActiveRuntimeConfig?.();
				if (!activeRuntimeConfig) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "No active runtime config is available.",
					});
				}
				nextRuntimeConfig = await updateGlobalRuntimeConfig(activeRuntimeConfig, parsed);
			}
			if (workspaceScope && workspaceScope.workspaceId === deps.getActiveWorkspaceId()) {
				deps.setActiveRuntimeConfig(nextRuntimeConfig);
			}
			if (!workspaceScope) {
				deps.setActiveRuntimeConfig(nextRuntimeConfig);
			}
			return buildConfigResponse(nextRuntimeConfig);
		},
		saveClineProviderSettings: async (_workspaceScope, input) => {
			const body = parseClineProviderSettingsSaveRequest(input);
			const response = clineProviderService.saveProviderSettings(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		addClineProvider: async (_workspaceScope, input) => {
			const body = parseClineAddProviderRequest(input);
			const response = await clineProviderService.addCustomProvider(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		updateClineProvider: async (_workspaceScope, input) => {
			const body = parseClineUpdateProviderRequest(input);
			const response = await clineProviderService.updateCustomProvider(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		startTaskSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionStartRequest(input);
				if (body.resumeFromTrash) {
					deps.broadcastTaskChatCleared?.(workspaceScope.workspaceId, body.taskId);
				}
				const requestedClineTaskMode = body.mode ?? "act";
				const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
				const taskCwd = isHomeAgentSessionId(body.taskId)
					? workspaceScope.workspacePath
					: await resolveExistingTaskCwdOrEnsure({
							cwd: workspaceScope.workspacePath,
							taskId: body.taskId,
							baseRef: body.baseRef,
						});
				await noteTaskResumed(workspaceScope, body);
				const shouldCaptureTurnCheckpoint = !body.resumeFromTrash && !isHomeAgentSessionId(body.taskId);
				const isRestart = body.restart === true && !body.resumeFromTrash && !isHomeAgentSessionId(body.taskId);
				const basePrompt = isRestart ? buildTaskRestartPrompt(body.prompt) : body.prompt;
				// What the cards this one waited on left for it, and how to leave a note for the cards waiting on it.
				const kickoffPrompt =
					body.resumeFromTrash || isHomeAgentSessionId(body.taskId)
						? basePrompt
						: await appendTaskHandoffSections({
								workspaceId: workspaceScope.workspaceId,
								workspacePath: workspaceScope.workspacePath,
								taskId: body.taskId,
								prompt: basePrompt,
								commandPrefix: resolveAppendSystemPromptCommandPrefix(),
							});

				// Starting a task moves it to In Progress, so its before hooks can stop the start.
				if (deps.taskStateHooks && !isRestart && !body.resumeFromTrash && !isHomeAgentSessionId(body.taskId)) {
					const beforeHooks = await deps.taskStateHooks.runBeforeHooks(workspaceScope, {
						taskId: body.taskId,
						title: body.taskTitle?.trim() || body.taskId,
						baseRef: body.baseRef,
						from: "backlog",
						to: "in_progress",
					});
					if (beforeHooks.blocked) {
						return {
							ok: false,
							summary: null,
							error: beforeHooks.message ?? "A before-In Progress hook stopped this task from starting.",
						};
					}
				}

				// Planner stage: a separate read-only agent researches the task and writes a plan
				// that is handed to the executor as part of its kickoff prompt.
				const plannerSettings = scopedRuntimeConfig.workflowAgents.planner;
				// The Kanban Agent gets the project's rules in its system prompt instead.
				const projectRules = isHomeAgentSessionId(body.taskId)
					? ""
					: await readProjectRules(workspaceScope.workspacePath);
				const indicationsFor = async (role: IndicationAgentRole) =>
					buildProjectIndicationsPromptSection(await listProjectIndications(workspaceScope.workspaceId), {
						role,
						workspaceId: workspaceScope.workspaceId,
						kanbanCommand: resolveAppendSystemPromptCommandPrefix(),
						taskId: body.taskId,
					});
				let executorPrompt = kickoffPrompt;
				if (
					plannerSettings.enabled &&
					!body.skipPlanner &&
					!body.resumeFromTrash &&
					!isHomeAgentSessionId(body.taskId)
				) {
					deps.setTaskPlanningSummary?.(
						workspaceScope,
						body.taskId,
						buildPlanningSessionSummary({
							taskId: body.taskId,
							workspacePath: taskCwd,
						}),
					);
					try {
						executorPrompt = await planTask({
							workspaceId: workspaceScope.workspaceId,
							taskId: body.taskId,
							cwd: taskCwd,
							taskPrompt: kickoffPrompt,
							settings: plannerSettings,
							reuseExistingPlan: isRestart,
							projectRules,
							indicationsSection: await indicationsFor("planner"),
						});
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						// No agent session follows, so the board must be told the planning status is gone.
						deps.setTaskPlanningSummary?.(workspaceScope, body.taskId, null, { broadcastCleared: true });
						return {
							ok: false,
							summary: null,
							error: `Planner failed: ${message}`,
						};
					} finally {
						// The agent session started next reports its own status.
						deps.setTaskPlanningSummary?.(workspaceScope, body.taskId, null);
					}
				}
				executorPrompt = buildExecutorPromptWithRules(executorPrompt, projectRules);
				// The Kanban Agent gets its indications in its system prompt instead.
				if (!isHomeAgentSessionId(body.taskId) && executorPrompt.trim()) {
					const executorIndications = await indicationsFor("taskAgent");
					if (executorIndications) {
						executorPrompt = `${executorPrompt.trimEnd()}\n\n---\n${executorIndications}`;
					}
				}
				if (deps.taskStateHooks && !body.resumeFromTrash && !isHomeAgentSessionId(body.taskId)) {
					const instructions = await deps.taskStateHooks.getKickoffInstructions(workspaceScope);
					if (instructions && executorPrompt.trim()) {
						executorPrompt = `${executorPrompt.trimEnd()}\n\n---\nInstructions from the project's task state hooks:\n\n${instructions}`;
					}
				}

				if (
					deps.orchestrator &&
					!body.resumeFromTrash &&
					!body.startInPlanMode &&
					!isHomeAgentSessionId(body.taskId) &&
					executorPrompt.trim() &&
					(await deps.orchestrator.isEnabled(workspaceScope))
				) {
					executorPrompt = `${executorPrompt.trimEnd()}\n\n${ORCHESTRATOR_KICKOFF_SECTION}`;
				}

				// Per-task config source-of-truth precedence:
				//
				// agentId resolution (which agent runtime to use):
				//   1. previousTerminalAgentId — persisted in the terminal session summary from
				//      the last run; ensures trash-restore resumes with the same agent runtime.
				//   2. body.agentId — the card's current per-task agent override.
				//   3. scopedRuntimeConfig.selectedAgentId — the workspace-level default.
				//
				// clineSettings (which LLM model and reasoning profile the Cline agent uses):
				//   Always taken from the card's current override object. There is no
				//   session-level persistence for these;
				//   if the user changes the model on the card, the next session launch
				//   (including trash-restore) uses the updated values.
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				if (isRestart) {
					// Drop the stuck or stopped session without reporting it as exited or interrupted,
					// so the card stays in progress while the new agent starts.
					const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
					await clineTaskSessionService.discardTaskSessionForRestart(body.taskId);
					terminalManager.discardTaskSessionForRestart(body.taskId);
				}
				const previousTerminalAgentId = body.resumeFromTrash
					? (terminalManager.getSummary(body.taskId)?.agentId ?? null)
					: null;
				const effectiveAgentId = previousTerminalAgentId ?? body.agentId ?? scopedRuntimeConfig.selectedAgentId;
				let useClinePath = effectiveAgentId === "cline";
				const shouldProbePersistedClineSession =
					body.resumeFromTrash && !useClinePath && previousTerminalAgentId === null;
				if (shouldProbePersistedClineSession) {
					// If the terminal summary already has a concrete non-Cline agentId,
					// skip Cline persisted-session probing. That probe can cold-start the
					// Cline session host and adds multi-second latency to Codex restores.
					const clineSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
					const persistedSession = await clineSessionService
						.rebindPersistedTaskSession(body.taskId)
						.catch(() => null);
					if (persistedSession) {
						useClinePath = true;
					}
				}

				if (useClinePath) {
					const hasTaskLevelClineSettingsOverride = body.clineSettings !== undefined;
					const clineLaunchConfig = await clineProviderService.resolveLaunchConfig({
						providerIdOverride: body.clineSettings?.providerId ?? undefined,
						modelIdOverride: body.clineSettings?.modelId ?? undefined,
						...(hasTaskLevelClineSettingsOverride
							? {
									reasoningEffortOverride: body.clineSettings?.reasoningEffort ?? null,
								}
							: {}),
					});
					const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
					const resolvedClineTitle = resolveTaskTitle(body.taskTitle?.trim(), body.prompt);
					const summary = await clineTaskSessionService.startTaskSession({
						taskId: body.taskId,
						cwd: taskCwd,
						prompt: executorPrompt,
						taskTitle: resolvedClineTitle.length > 0 ? resolvedClineTitle : undefined,
						images: body.images,
						resumeFromTrash: body.resumeFromTrash,
						providerId: clineLaunchConfig.providerId,
						modelId: clineLaunchConfig.modelId,
						mode: requestedClineTaskMode,
						startInPlanMode: body.startInPlanMode,
						apiKey: clineLaunchConfig.apiKey,
						baseUrl: clineLaunchConfig.baseUrl,
						reasoningEffort: clineLaunchConfig.reasoningEffort,
					});

					let nextSummary = summary;
					if (shouldCaptureTurnCheckpoint) {
						try {
							const nextTurn = (summary.latestTurnCheckpoint?.turn ?? 0) + 1;
							const checkpoint = await captureTaskTurnCheckpoint({
								cwd: taskCwd,
								taskId: body.taskId,
								turn: nextTurn,
							});
							nextSummary = clineTaskSessionService.applyTurnCheckpoint(body.taskId, checkpoint) ?? summary;
						} catch {
							// Best effort checkpointing only.
						}
					}

					return {
						ok: true,
						summary: nextSummary,
					};
				}

				const resolvedConfig =
					effectiveAgentId !== scopedRuntimeConfig.selectedAgentId
						? { ...scopedRuntimeConfig, selectedAgentId: effectiveAgentId }
						: scopedRuntimeConfig;
				const resolved = resolveAgentCommand(resolvedConfig);
				if (!resolved) {
					return {
						ok: false,
						summary: null,
						error: "No runnable agent command is configured. Open Settings, install a supported CLI, and select it.",
					};
				}
				const summary = await terminalManager.startTaskSession({
					taskId: body.taskId,
					agentId: resolved.agentId,
					binary: resolved.binary,
					args: resolved.args,
					autonomousModeEnabled: scopedRuntimeConfig.agentAutonomousModeEnabled,
					cwd: taskCwd,
					prompt: executorPrompt,
					images: body.images,
					startInPlanMode: body.startInPlanMode,
					resumeFromTrash: body.resumeFromTrash,
					cols: body.cols,
					rows: body.rows,
					workspaceId: workspaceScope.workspaceId,
				});

				let nextSummary = summary;
				if (shouldCaptureTurnCheckpoint) {
					try {
						const nextTurn = (summary.latestTurnCheckpoint?.turn ?? 0) + 1;
						const checkpoint = await captureTaskTurnCheckpoint({
							cwd: taskCwd,
							taskId: body.taskId,
							turn: nextTurn,
						});
						nextSummary = terminalManager.applyTurnCheckpoint(body.taskId, checkpoint) ?? summary;
					} catch {
						// Best effort checkpointing only.
					}
				}
				return {
					ok: true,
					summary: nextSummary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		reviewTask: async (workspaceScope, input) => {
			try {
				const body = parseTaskReviewRequest(input);
				const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
				const reviewerSettings = scopedRuntimeConfig.workflowAgents.reviewer;
				if (!reviewerSettings.enabled) {
					return { ok: false, verdict: null, feedback: "", error: "The reviewer agent is not enabled." };
				}
				const taskCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: body.taskId,
					baseRef: body.baseRef,
					ensure: false,
				});
				return await reviewTask({
					workspaceId: workspaceScope.workspaceId,
					taskId: body.taskId,
					cwd: taskCwd,
					baseRef: body.baseRef,
					taskPrompt: body.taskPrompt,
					settings: reviewerSettings,
					projectRules: await readProjectRules(workspaceScope.workspacePath),
					indicationsSection: buildProjectIndicationsPromptSection(
						await listProjectIndications(workspaceScope.workspaceId),
						{
							role: "reviewer",
							workspaceId: workspaceScope.workspaceId,
							kanbanCommand: resolveAppendSystemPromptCommandPrefix(),
							taskId: body.taskId,
						},
					),
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { ok: false, verdict: null, feedback: "", error: message };
			}
		},
		stopTaskSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionStopRequest(input);
				await noteTaskStopped(workspaceScope, body.taskId);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = await clineTaskSessionService.stopTaskSession(body.taskId);
				if (clineSummary) {
					return {
						ok: true,
						summary: clineSummary,
					};
				}
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const summary = terminalManager.stopTaskSession(body.taskId);
				return {
					ok: Boolean(summary),
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		sendTaskSessionInput: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionInputRequest(input);
				await noteTaskResumed(workspaceScope, body);
				const payloadText = body.appendNewline ? `${body.text}\n` : body.text;
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = await clineTaskSessionService.sendTaskSessionInput(body.taskId, payloadText);
				if (clineSummary) {
					return {
						ok: true,
						summary: clineSummary,
					};
				}
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const summary = terminalManager.writeInput(body.taskId, Buffer.from(payloadText, "utf8"));
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task session is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		getOrchestratorState: async (workspaceScope) =>
			(await deps.orchestrator?.getState(workspaceScope)) ?? { enabled: false, tasks: {} },
		configureOrchestrator: async (workspaceScope, input) =>
			(await deps.orchestrator?.configure(workspaceScope, input)) ?? { enabled: false, tasks: {} },
		getTaskActivity: async (workspaceScope, input) => {
			const limit = input.limit ?? DEFAULT_TASK_ACTIVITY_LIMIT;
			try {
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = clineTaskSessionService.getSummary(input.taskId);
				const messages = await clineTaskSessionService.loadTaskSessionMessages(input.taskId);
				if (clineSummary || messages.length > 0) {
					return {
						ok: true,
						kind: "chat",
						summary: clineSummary,
						lines: formatChatActivityLines(messages, limit),
					};
				}
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const summary = terminalManager.getSummary(input.taskId);
				const lines = await terminalManager.getRecentOutputLines(input.taskId, limit);
				return lines
					? { ok: true, kind: "terminal", summary, lines }
					: { ok: true, kind: "none", summary, lines: [] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { ok: false, kind: "none", summary: null, lines: [], error: message };
			}
		},
		sendAgentMessage: async (workspaceScope, input) => {
			if (!deps.agentInbox) {
				return { ok: false, status: "refused", reason: "Agent messages are not available in this runtime." };
			}
			try {
				const result = await deps.agentInbox.send(workspaceScope, {
					toTaskId: input.toTaskId,
					fromTaskId: input.fromTaskId ?? null,
					text: input.text,
				});
				return { ok: result.status !== "refused", ...result };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { ok: false, status: "refused", reason: message };
			}
		},
		configureAgentInbox: async (workspaceScope, input) => {
			if (!deps.agentInbox) {
				return {
					ok: false,
					policy: "accept",
					held: [],
					delivered: 0,
					discarded: 0,
					error: "Agent messages are not available in this runtime.",
				};
			}
			try {
				const result = await deps.agentInbox.configure(workspaceScope, input);
				return {
					ok: true,
					policy: result.policy,
					held: result.held.map((message) => ({
						id: message.id,
						from: message.sender.kind === "kanban_agent" ? "kanban-agent" : message.sender.taskId,
						text: message.text,
						reason: message.reason,
						createdAt: message.createdAt,
					})),
					delivered: result.delivered,
					discarded: result.discarded,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { ok: false, policy: "accept", held: [], delivered: 0, discarded: 0, error: message };
			}
		},
		getTaskChatMessages: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatMessagesRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = clineTaskSessionService.getSummary(body.taskId);
				const messages = await clineTaskSessionService.loadTaskSessionMessages(body.taskId);
				if (!summary && messages.length === 0) {
					return {
						ok: false,
						messages: [],
						error: "Task chat session is not available.",
					};
				}
				return {
					ok: true,
					messages,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					messages: [],
					error: message,
				};
			}
		},
		getClineSlashCommands: async (workspaceScope) => {
			if (!workspaceScope) {
				return {
					commands: [],
				};
			}
			const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
			return {
				commands: await clineTaskSessionService.listSlashCommands(workspaceScope.workspacePath),
			};
		},
		reloadTaskChatSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatReloadRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				let summary = await clineTaskSessionService.reloadTaskSession(body.taskId);
				if (!summary && isHomeAgentSessionId(body.taskId)) {
					const clineLaunchConfig = await clineProviderService.resolveLaunchConfig();
					summary = await clineTaskSessionService.startTaskSession({
						taskId: body.taskId,
						cwd: workspaceScope.workspacePath,
						prompt: "",
						resumeFromPersistence: true,
						providerId: clineLaunchConfig.providerId,
						modelId: clineLaunchConfig.modelId,
						apiKey: clineLaunchConfig.apiKey,
						baseUrl: clineLaunchConfig.baseUrl,
						reasoningEffort: clineLaunchConfig.reasoningEffort,
					});
				}
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session is not available.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		abortTaskChatTurn: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatAbortRequest(input);
				await noteTaskStopped(workspaceScope, body.taskId);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = await clineTaskSessionService.abortTaskSession(body.taskId);
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		cancelTaskChatTurn: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatCancelRequest(input);
				await noteTaskStopped(workspaceScope, body.taskId);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = await clineTaskSessionService.cancelTaskTurn(body.taskId);
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session turn is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		getClineProviderCatalog: async (_workspaceScope) => {
			return await clineProviderService.getProviderCatalog();
		},
		getClineAccountProfile: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountProfile();
		},
		getClineKanbanAccess: async (_workspaceScope) => {
			return await clineProviderService.getClineKanbanAccess();
		},
		getFeaturebaseToken: async (_workspaceScope) => {
			return await clineProviderService.getFeaturebaseToken();
		},
		getClineAccountBalance: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountBalance();
		},
		getClineAccountOrganizations: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountOrganizations();
		},
		switchClineAccount: async (_workspaceScope, input) => {
			const body = parseClineAccountSwitchRequest(input);
			return await clineProviderService.switchClineAccount(body.organizationId);
		},
		getClineProviderModels: async (_workspaceScope, input) => {
			const body = parseClineProviderModelsRequest(input);
			return await clineProviderService.getProviderModels(body.providerId);
		},
		getClineMcpAuthStatuses: async (_workspaceScope) => {
			const statuses = await clineMcpRuntimeService.getAuthStatuses();
			return {
				statuses,
			};
		},
		runClineMcpServerOAuth: async (_workspaceScope, input) => {
			const body = parseClineMcpOAuthRequest(input);
			const response = await clineMcpRuntimeService.authorizeServer({
				serverName: body.serverName,
				onAuthorizationUrl: (url: string) => {
					openInBrowser(url);
				},
			});
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		getClineMcpSettings: async (_workspaceScope) => {
			return clineMcpSettingsService.loadSettings();
		},
		saveClineMcpSettings: async (_workspaceScope, input) => {
			const body = parseClineMcpSettingsSaveRequest(input);
			const response = await clineMcpSettingsService.saveSettings(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		runClineProviderOAuthLogin: async (_workspaceScope, input) => {
			const body = parseClineOauthLoginRequest(input);
			const response = await clineProviderService.runOauthLogin({
				providerId: body.provider,
				baseUrl: body.baseUrl,
			});
			if (response.ok) {
				deps.bumpClineSessionContextVersion?.();
			}
			return response;
		},
		startClineDeviceAuth: async () => {
			return await clineProviderService.startDeviceAuth();
		},
		completeClineDeviceAuth: async (_workspaceScope, input) => {
			const body = parseClineDeviceAuthCompleteRequest(input);
			const response = await clineProviderService.completeDeviceAuth({
				deviceCode: body.deviceCode,
				expiresInSeconds: body.expiresInSeconds,
				pollIntervalSeconds: body.pollIntervalSeconds,
				baseUrl: body.baseUrl,
			});
			if (response.ok) {
				deps.bumpClineSessionContextVersion?.();
			}
			return response;
		},
		sendTaskChatMessage: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatSendRequest(input);
				await noteTaskResumed(workspaceScope, body);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				if (isClineClearSlashCommand(body.text)) {
					if (isHomeAgentSessionId(body.taskId)) {
						// Clearing deletes the conversation, so save it for History first. A failure here
						// stops the clear rather than losing it.
						const messages = await clineTaskSessionService.loadTaskSessionMessages(body.taskId);
						await startKanbanChat(workspaceScope.workspacePath, toKanbanChatMessages(messages));
					}
					const summary = await clineTaskSessionService.clearTaskSession(body.taskId);
					deps.broadcastTaskChatCleared?.(workspaceScope.workspaceId, body.taskId);
					return {
						ok: true,
						summary,
						message: null,
					};
				}
				const homeSession = parseHomeAgentSessionId(body.taskId);
				if (homeSession) {
					try {
						// Lists the chat in History under its first message.
						await noteKanbanChatMessage(workspaceScope.workspacePath, homeSession.chatId, body.text);
					} catch {
						// History is a convenience; the message still goes to the agent.
					}
				}
				const requestedMode = body.mode;
				if (!isHomeAgentSessionId(body.taskId) && !clineTaskSessionService.canContinueTaskSession(body.taskId)) {
					// Kanban restarted since this task's agent last ran, so the runtime no longer has the
					// session's launch config. Resume the persisted conversation with this message instead.
					const launchInfo = await clineTaskSessionService.getPersistedTaskSessionLaunchInfo(body.taskId);
					if (launchInfo) {
						const clineLaunchConfig = await clineProviderService.resolveLaunchConfig({
							providerIdOverride: launchInfo.providerId ?? undefined,
							modelIdOverride: launchInfo.modelId ?? undefined,
						});
						const resumedSummary = await clineTaskSessionService.startTaskSession({
							taskId: body.taskId,
							cwd: launchInfo.cwd,
							prompt: body.text,
							images: body.images,
							resumeFromPersistence: true,
							providerId: clineLaunchConfig.providerId,
							modelId: clineLaunchConfig.modelId,
							mode: requestedMode,
							apiKey: clineLaunchConfig.apiKey,
							baseUrl: clineLaunchConfig.baseUrl,
							reasoningEffort: clineLaunchConfig.reasoningEffort,
						});
						return {
							ok: true,
							summary: resumedSummary,
							message: clineTaskSessionService.listMessages(body.taskId).at(-1) ?? null,
						};
					}
				}
				let summary = await clineTaskSessionService.sendTaskSessionInput(
					body.taskId,
					body.text,
					requestedMode,
					body.images,
				);
				if (!summary) {
					if (!isHomeAgentSessionId(body.taskId)) {
						const reboundSummary = await clineTaskSessionService.rebindPersistedTaskSession(body.taskId);
						if (reboundSummary) {
							summary = await clineTaskSessionService.sendTaskSessionInput(
								body.taskId,
								body.text,
								requestedMode,
								body.images,
							);
						}
						if (!summary) {
							return {
								ok: false,
								summary: null,
								error: "Task chat session is not running.",
							};
						}
					} else {
						const clineLaunchConfig = await clineProviderService.resolveLaunchConfig();
						summary = await clineTaskSessionService.startTaskSession({
							taskId: body.taskId,
							cwd: workspaceScope.workspacePath,
							prompt: body.text,
							images: body.images,
							resumeFromPersistence: true,
							providerId: clineLaunchConfig.providerId,
							modelId: clineLaunchConfig.modelId,
							mode: requestedMode,
							apiKey: clineLaunchConfig.apiKey,
							baseUrl: clineLaunchConfig.baseUrl,
							reasoningEffort: clineLaunchConfig.reasoningEffort,
						});
					}
				}
				const latestMessage = clineTaskSessionService.listMessages(body.taskId).at(-1) ?? null;
				return {
					ok: true,
					summary,
					message: latestMessage,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		startShellSession: async (workspaceScope, input) => {
			try {
				const body = parseShellSessionStartRequest(input);
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const shell = deps.resolveInteractiveShellCommand();
				const shellCwd = body.workspaceTaskId
					? await resolveTaskCwd({
							cwd: workspaceScope.workspacePath,
							taskId: body.workspaceTaskId,
							baseRef: body.baseRef,
							ensure: true,
						})
					: workspaceScope.workspacePath;
				const summary = await terminalManager.startShellSession({
					taskId: body.taskId,
					cwd: shellCwd,
					cols: body.cols,
					rows: body.rows,
					binary: shell.binary,
					args: shell.args,
				});
				return {
					ok: true,
					summary,
					shellBinary: shell.binary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					shellBinary: null,
					error: message,
				};
			}
		},
		runCommand: async (workspaceScope, input) => {
			try {
				const body = parseCommandRunRequest(input);
				return await deps.runCommand(body.command, workspaceScope.workspacePath);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message,
				});
			}
		},
		resetAllState: async (_workspaceScope) => {
			await deps.prepareForStateReset?.();
			await Promise.all(
				debugResetTargetPaths.map(async (path) => {
					await rm(path, { recursive: true, force: true });
				}),
			);
			return {
				ok: true,
				clearedPaths: [...debugResetTargetPaths],
			};
		},
		openFile: async (input) => {
			const filePath = input.filePath.trim();
			if (!filePath) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "File path cannot be empty.",
				});
			}
			openInBrowser(filePath);
			return { ok: true };
		},
		getUpdateStatus: async () => {
			return deps.getUpdateStatus();
		},
		runUpdateNow: async () => {
			return await deps.runUpdateNow();
		},
	};
}

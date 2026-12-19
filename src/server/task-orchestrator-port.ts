// Connects the orchestrator to the runtime: which cards a project has started, and how to message or
// restart an agent. Messages go through the same delivery as instruction hooks, which never types
// into a permission prompt.
import { isCreditLimitError } from "../cline-sdk/cline-session-state";
import type {
	RuntimeAgentId,
	RuntimeBoardCard,
	RuntimeBoardData,
	RuntimeOrchestratorActionKind,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceStateResponse,
} from "../core/api-contract";
import { createHomeAgentSessionId } from "../core/home-agent-session";
import { getAgentInboxPolicy, readAgentInboxState } from "../state/agent-coordination-store";
import { loadKanbanChats } from "../state/workspace-state";
import type { RuntimeTrpcContext } from "../trpc/app-router";
import { KANBAN_AGENT_RECIPIENT_ID } from "../workflow/agent-inbox";
import { isAwaitingApproval } from "../workflow/agent-instruction-delivery";
import type {
	OrchestratorActionResult,
	OrchestratorCandidate,
	TaskOrchestratorPort,
} from "../workflow/task-orchestrator";
import { buildKanbanAgentMessage, buildPushMessage } from "../workflow/task-orchestrator-messages";
import type { DeliverInstruction, TaskStateHookScope } from "../workflow/task-state-hooks";

export interface TaskOrchestratorPortDependencies {
	listWorkspaces: () => TaskStateHookScope[];
	getWorkspaceDirectoryPath: (workspaceId: string) => string;
	buildWorkspaceStateSnapshot: (workspaceId: string, workspacePath: string) => Promise<RuntimeWorkspaceStateResponse>;
	listAgentSummaries: (scope: TaskStateHookScope) => RuntimeTaskSessionSummary[];
	getSelectedAgentId: (scope: TaskStateHookScope) => Promise<RuntimeAgentId>;
	deliverInstruction: DeliverInstruction;
	createApis: () => Promise<Pick<RuntimeTrpcContext, "runtimeApi">>;
	notifyChanged: (scope: TaskStateHookScope) => void;
	log: (message: string) => void;
}

const ACTION_LABELS: Record<RuntimeOrchestratorActionKind, string> = {
	push: "told the agent to unblock itself and finish",
	restart: "restarted the agent",
	kanban_agent: "asked you",
};

export function selectOrchestratorCandidates(
	board: RuntimeBoardData,
	sessions: Record<string, RuntimeTaskSessionSummary>,
): OrchestratorCandidate[] {
	return board.columns.flatMap((column) => {
		const columnId = column.id;
		if (columnId !== "in_progress" && columnId !== "review") {
			return [];
		}
		return column.cards.map((card) => {
			const summary = sessions[card.id] ?? null;
			return {
				taskId: card.id,
				title: card.title ?? card.id,
				columnId,
				cardUpdatedAt: card.updatedAt,
				commitsItself: card.autoReviewEnabled === true && (card.autoReviewMode ?? "commit") === "commit",
				startsInPlanMode: card.startInPlanMode,
				summary,
				isAwaitingApproval: summary !== null && isAwaitingApproval(summary),
				isOutOfCredit:
					summary?.latestHookActivity?.notificationType === "credit_limit" ||
					(summary?.reviewReason === "error" &&
						isCreditLimitError(summary.latestHookActivity?.finalMessage ?? null)),
			};
		});
	});
}

function findCard(board: RuntimeBoardData, taskId: string): RuntimeBoardCard | null {
	return board.columns.flatMap((column) => column.cards).find((card) => card.id === taskId) ?? null;
}

export function createTaskOrchestratorPort(deps: TaskOrchestratorPortDependencies): TaskOrchestratorPort {
	const loadCard = async (scope: TaskStateHookScope, taskId: string): Promise<RuntimeBoardCard | null> => {
		const snapshot = await deps.buildWorkspaceStateSnapshot(scope.workspaceId, scope.workspacePath);
		return findCard(snapshot.board, taskId);
	};

	/** Agents the user told not to take messages are not pushed either. */
	const acceptsMessages = async (scope: TaskStateHookScope, recipientId: string): Promise<boolean> => {
		const inbox = await readAgentInboxState(deps.getWorkspaceDirectoryPath(scope.workspaceId));
		return getAgentInboxPolicy(inbox, recipientId) === "accept";
	};

	/** The Cline chat can continue a saved conversation; a terminal agent that is gone cannot. */
	const continueClineChat = async (
		scope: TaskStateHookScope,
		sessionId: string,
		text: string,
	): Promise<OrchestratorActionResult> => {
		const { runtimeApi } = await deps.createApis();
		const sent = await runtimeApi.sendTaskChatMessage(scope, {
			taskId: sessionId,
			text,
			mode: "act",
			automated: true,
		});
		return { ok: sent.ok, error: sent.error };
	};

	return {
		listWorkspaces: deps.listWorkspaces,
		getWorkspaceDirectoryPath: deps.getWorkspaceDirectoryPath,
		notifyChanged: deps.notifyChanged,
		log: deps.log,
		listCandidates: async (scope) => {
			const snapshot = await deps.buildWorkspaceStateSnapshot(scope.workspaceId, scope.workspacePath);
			const sessions = { ...snapshot.sessions };
			for (const summary of deps.listAgentSummaries(scope)) {
				sessions[summary.taskId] = summary;
			}
			return selectOrchestratorCandidates(snapshot.board, sessions);
		},
		push: async (scope, candidate, block) => {
			const { taskId } = candidate;
			if (!(await acceptsMessages(scope, taskId))) {
				return { ok: false, error: "This task is set not to take messages from other agents." };
			}
			const text = buildPushMessage(block.reason);
			const result = await deps.deliverInstruction(scope, { target: "task_agent", taskId, text });
			if (result.delivered) {
				return { ok: true };
			}
			const card = await loadCard(scope, taskId);
			const agentId = candidate.summary?.agentId ?? card?.agentId ?? (await deps.getSelectedAgentId(scope));
			return result.code === "not_running" && agentId === "cline"
				? await continueClineChat(scope, taskId, text)
				: { ok: false, error: result.reason };
		},
		restart: async (scope, candidate) => {
			const card = await loadCard(scope, candidate.taskId);
			if (!card) {
				return { ok: false, error: "The card is no longer on the board." };
			}
			const { runtimeApi } = await deps.createApis();
			const started = await runtimeApi.startTaskSession(scope, {
				taskId: card.id,
				prompt: card.prompt,
				taskTitle: card.title,
				images: card.images,
				startInPlanMode: card.startInPlanMode,
				skipPlanner: card.skipPlanner,
				baseRef: card.baseRef,
				agentId: card.agentId,
				clineSettings: card.clineSettings,
				restart: true,
				automated: true,
			});
			return { ok: started.ok, error: started.error };
		},
		askKanbanAgent: async (scope, candidate, block, tried) => {
			if (!(await acceptsMessages(scope, KANBAN_AGENT_RECIPIENT_ID))) {
				return { ok: false, error: "The Kanban Agent is set not to take messages from other agents." };
			}
			const text = buildKanbanAgentMessage({
				taskId: candidate.taskId,
				title: candidate.title,
				description: block.description,
				tried: tried.map((kind) => ACTION_LABELS[kind]),
				lastMessage: candidate.summary?.latestHookActivity?.finalMessage ?? null,
			});
			// What is sent becomes part of that agent's conversation, so it only goes to the chat the task
			// belongs to. Tasks without a known chat belong to the shared session.
			const [card, chats] = await Promise.all([
				loadCard(scope, candidate.taskId),
				loadKanbanChats(scope.workspacePath),
			]);
			const chatId = chats.find((chat) => chat.id === card?.chatId)?.sessionChatId ?? null;
			const result = await deps.deliverInstruction(scope, {
				target: "kanban_agent",
				taskId: candidate.taskId,
				text,
				chatId,
			});
			if (result.delivered) {
				return { ok: true };
			}
			if (result.code !== "not_running" || (await deps.getSelectedAgentId(scope)) !== "cline") {
				return { ok: false, error: result.reason };
			}
			const sessionId = createHomeAgentSessionId(scope.workspaceId, "cline", chatId ?? undefined);
			return await continueClineChat(scope, sessionId, text);
		},
	};
}

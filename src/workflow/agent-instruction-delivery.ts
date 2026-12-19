// Sends an instruction hook's text to an agent that is already running: the task's own agent, or
// the Kanban Agent chat the task belongs to. Works for both the Cline chat and CLI terminals.
//
// A project can have several Kanban Agent chats. What is sent here becomes part of the receiving
// agent's conversation, so it only ever goes to the task's own chat, never to whichever was used last.
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import type { RuntimeTaskSessionSummary } from "../core/api-contract";
import { parseHomeAgentSessionId } from "../core/home-agent-session";
import type { TerminalSessionManager } from "../terminal/session-manager";
import type { DeliverInstruction, DeliverInstructionInput, TaskStateHookScope } from "./task-state-hooks";

const PTY_SUBMIT_DELAY_MS = 200;
// A chat that was just resumed refuses input for a moment, until its session exists.
const STARTING_RETRY_DELAY_MS = 250;
const STARTING_RETRY_ATTEMPTS = 40;

export interface AgentInstructionDeliveryDependencies {
	getTerminalManager: (scope: TaskStateHookScope) => Promise<TerminalSessionManager>;
	getClineService: (scope: TaskStateHookScope) => Promise<ClineTaskSessionService>;
	/** The chat in the session id of the task's Kanban Agent; null for the shared session, undefined when deleted. */
	getTaskChatId: (scope: TaskStateHookScope, taskId: string) => Promise<string | null | undefined>;
	/**
	 * Continues a chat that has no session (Kanban restarted since it was used) with `text`. False when
	 * the selected agent cannot be resumed this way.
	 */
	resumeKanbanAgent?: (scope: TaskStateHookScope, chatId: string | null, text: string) => Promise<boolean>;
	submitDelayMs?: number;
	startingRetryDelayMs?: number;
}

/** Typing into an agent that is asking for permission could answer the question, so never do it. */
export function isAwaitingApproval(summary: RuntimeTaskSessionSummary): boolean {
	const activity = summary.latestHookActivity;
	if (!activity) {
		return false;
	}
	const eventName = activity.hookEventName?.toLowerCase() ?? "";
	if (eventName === "permissionrequest") {
		return true;
	}
	// A hook keeps the last notification type until a newer one replaces it, so it only counts while
	// the latest event is that notification. After the prompt is answered, e.g. PostToolUse, it is stale.
	const isPermissionNotice =
		activity.notificationType === "permission_prompt" || activity.notificationType === "permission.asked";
	return isPermissionNotice && (eventName === "" || eventName === "notification");
}

function canTakeInstruction(summary: RuntimeTaskSessionSummary): boolean {
	return summary.state === "running" || summary.state === "awaiting_review" || summary.state === "idle";
}

async function wait(delayMs: number): Promise<void> {
	await new Promise<void>((resolve) => {
		setTimeout(resolve, delayMs);
	});
}

export function createAgentInstructionDelivery(deps: AgentInstructionDeliveryDependencies): DeliverInstruction {
	const sendToCline = async (
		service: ClineTaskSessionService,
		session: RuntimeTaskSessionSummary,
		text: string,
	): Promise<boolean> => {
		for (let attempt = 0; ; attempt += 1) {
			if (await service.sendTaskSessionInput(session.taskId, text, "act")) {
				return true;
			}
			if (session.state !== "running" || attempt >= STARTING_RETRY_ATTEMPTS) {
				return false;
			}
			await wait(deps.startingRetryDelayMs ?? STARTING_RETRY_DELAY_MS);
		}
	};

	const deliver = async (
		scope: TaskStateHookScope,
		input: DeliverInstructionInput,
		chatId: string | null,
	): ReturnType<DeliverInstruction> => {
		const [clineService, terminalManager] = await Promise.all([
			deps.getClineService(scope),
			deps.getTerminalManager(scope),
		]);
		const clineSummaries = clineService.listSummaries();
		const terminalSummaries = terminalManager.listSummaries().filter((summary) => summary.pid !== null);
		const isTarget = (summary: RuntimeTaskSessionSummary) => {
			if (input.target === "task_agent") {
				return summary.taskId === input.taskId;
			}
			const home = parseHomeAgentSessionId(summary.taskId);
			return home?.workspaceId === scope.workspaceId && home.chatId === chatId;
		};
		const targets = [...clineSummaries, ...terminalSummaries].filter(isTarget);
		const session = targets.filter(canTakeInstruction).sort((left, right) => right.updatedAt - left.updatedAt)[0];
		const agentName = input.target === "task_agent" ? "the task's agent" : "the Kanban Agent of the task's chat";
		const resume = async (): Promise<boolean> =>
			input.target === "kanban_agent" &&
			!input.onlyIfRunning &&
			(await deps.resumeKanbanAgent?.(scope, chatId, input.text)) === true;
		if (!session) {
			// A chat that is there but cannot take input was stopped, so it is left alone.
			if (targets.length === 0 && (await resume())) {
				return { delivered: true };
			}
			return { delivered: false, reason: `${agentName} is not running`, code: "not_running" };
		}
		if (isAwaitingApproval(session)) {
			return { delivered: false, reason: `${agentName} is waiting for an approval`, code: "awaiting_approval" };
		}
		if (clineSummaries.includes(session)) {
			// A chat only opened to be read since Kanban restarted has no session to send to either.
			const sent =
				(await sendToCline(clineService, session, input.text)) || (session.state !== "running" && (await resume()));
			return sent
				? { delivered: true }
				: { delivered: false, reason: `${agentName} did not accept it`, code: "rejected" };
		}
		// Bracketed paste keeps a multi-line instruction as one message; Enter submits it. Escape
		// characters are dropped so the text cannot end the paste early.
		const text = input.text.replaceAll("\u001b", "");
		if (!terminalManager.writeInput(session.taskId, Buffer.from(`\u001b[200~${text}\u001b[201~`, "utf8"))) {
			return { delivered: false, reason: `${agentName} is not running`, code: "not_running" };
		}
		await wait(deps.submitDelayMs ?? PTY_SUBMIT_DELAY_MS);
		// Enter on a permission prompt would answer it, so check again just before pressing it.
		const latest = terminalManager.getSummary(session.taskId);
		if (latest && isAwaitingApproval(latest)) {
			return { delivered: false, reason: `${agentName} started waiting for an approval`, code: "awaiting_approval" };
		}
		const submitted = terminalManager.writeInput(session.taskId, Buffer.from("\r", "utf8"));
		return submitted
			? { delivered: true }
			: { delivered: false, reason: `${agentName} stopped before it was sent`, code: "not_running" };
	};

	// One at a time per chat: two tasks finishing together must not both resume it.
	const queueByChat = new Map<string, Promise<unknown>>();
	return async (scope, input) => {
		if (input.target === "task_agent") {
			return await deliver(scope, input, null);
		}
		const chatId = await deps.getTaskChatId(scope, input.taskId);
		if (chatId === undefined) {
			return { delivered: false, reason: "the task's chat was deleted" };
		}
		const key = `${scope.workspaceId}:${chatId ?? ""}`;
		const run = (queueByChat.get(key) ?? Promise.resolve())
			.catch(() => undefined)
			.then(async () => await deliver(scope, input, chatId));
		queueByChat.set(key, run);
		return await run;
	};
}

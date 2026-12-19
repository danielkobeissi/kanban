// Sends an instruction hook's text to an agent that is already running: the task's own agent, or
// the project's Kanban Agent (the sidebar chat). Works for both the Cline chat and CLI terminals.
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import type { RuntimeTaskSessionSummary } from "../core/api-contract";
import { parseHomeAgentSessionId } from "../core/home-agent-session";
import type { TerminalSessionManager } from "../terminal/session-manager";
import type { DeliverInstruction, TaskStateHookScope } from "./task-state-hooks";

const PTY_SUBMIT_DELAY_MS = 200;

export interface AgentInstructionDeliveryDependencies {
	getTerminalManager: (scope: TaskStateHookScope) => Promise<TerminalSessionManager>;
	getClineService: (scope: TaskStateHookScope) => Promise<ClineTaskSessionService>;
	submitDelayMs?: number;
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

export function createAgentInstructionDelivery(deps: AgentInstructionDeliveryDependencies): DeliverInstruction {
	return async (scope, input) => {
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
			return home?.workspaceId === scope.workspaceId && (input.chatId === undefined || home.chatId === input.chatId);
		};
		const session = [...clineSummaries, ...terminalSummaries]
			.filter((summary) => isTarget(summary) && canTakeInstruction(summary))
			.sort((left, right) => right.updatedAt - left.updatedAt)[0];
		const agentName = input.target === "task_agent" ? "the task's agent" : "the Kanban Agent";
		if (!session) {
			return { delivered: false, reason: `${agentName} is not running`, code: "not_running" };
		}
		if (isAwaitingApproval(session)) {
			return { delivered: false, reason: `${agentName} is waiting for an approval`, code: "awaiting_approval" };
		}
		if (clineSummaries.includes(session)) {
			const sent = await clineService.sendTaskSessionInput(session.taskId, input.text, "act");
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
		await new Promise<void>((resolve) => {
			setTimeout(resolve, deps.submitDelayMs ?? PTY_SUBMIT_DELAY_MS);
		});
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
}

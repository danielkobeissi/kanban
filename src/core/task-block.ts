// Tells why a started card is not moving, from its column and its agent's session. The orchestrator
// acts on the answer, so a session the user stopped, and a finished one, are never called blocked.
import type { RuntimeBoardColumnId, RuntimeTaskBlockReason, RuntimeTaskSessionSummary } from "./api-contract";
import { reportsFailedChecks } from "./failed-checks";
import { getNeedsUserRequest } from "./needs-user";
import { getTaskSessionLastActivityAt, TASK_SESSION_STALE_AFTER_MS } from "./task-session-staleness";

/** A command such as a long test run prints nothing to the session while it runs. */
export const TOOL_SILENT_AFTER_MS = 45 * 60_000;
/** How long an approved card may sit in Review before its commit is called stuck. */
export const NOT_LANDED_AFTER_MS = 30 * 60_000;

/** Events that mean a tool is running right now, for the Cline chat and for terminal agents. */
const TOOL_RUNNING_EVENTS: ReadonlySet<string> = new Set(["tool_call", "tool_call_start", "pretooluse"]);
const PLANNER_ACTIVITY_SOURCE = "kanban-planner";
const HELD_COMMIT = /\bcommit (?:is |was |stays |remains )?(?:on hold|held)\b|\b(?:holding|held) the commit\b/iu;
const ASKS_USER =
	/\?[\s*_`)"]*$|\b(?:let me know|please confirm|want me to|should I|awaiting your|waiting (?:for|on) you|needs? your|your (?:call|decision|approval))\b/iu;
/** Kanban commits for the agent, so a question about that alone does not block anything. */
const ABOUT_COMMITTING = /\b(?:commit|merge|push|pull request|PR)\b/iu;

export interface TaskBlock {
	reason: RuntimeTaskBlockReason;
	/** Continues "Blocked: …" on the card. */
	description: string;
	/** Stays the same while nothing new has happened in the session. */
	key: string;
}

export interface TaskBlockInput {
	columnId: Extract<RuntimeBoardColumnId, "in_progress" | "review">;
	summary: RuntimeTaskSessionSummary | null;
	cardUpdatedAt: number;
	/** Kanban commits this card and moves it to Done by itself. */
	commitsItself: boolean;
	/** Its agent presents a plan first, and only the user approves a plan. */
	startsInPlanMode: boolean;
	isAwaitingApproval: boolean;
	isOutOfCredit: boolean;
	now: number;
}

function wasStoppedOnPurpose(summary: RuntimeTaskSessionSummary): boolean {
	return (
		summary.state === "interrupted" ||
		summary.reviewReason === "interrupted" ||
		summary.latestHookActivity?.hookEventName === "turn_canceled"
	);
}

/** True when the agent ended its turn by handing the problem to the user. */
export function handsProblemToUser(finalMessage: string): boolean {
	const text = finalMessage.trim();
	if (HELD_COMMIT.test(text.slice(-800))) {
		return true;
	}
	const end = text.slice(-300);
	return ASKS_USER.test(end) && !ABOUT_COMMITTING.test(end);
}

function classify(input: TaskBlockInput): Omit<TaskBlock, "key"> | null {
	const { summary, now } = input;
	if (!summary) {
		return input.columnId === "in_progress" && now - input.cardUpdatedAt >= TASK_SESSION_STALE_AFTER_MS
			? { reason: "no_agent", description: "no agent is running for it" }
			: null;
	}
	const activity = summary.latestHookActivity;
	if (wasStoppedOnPurpose(summary) || activity?.source === PLANNER_ACTIVITY_SOURCE) {
		return null;
	}
	if (input.isAwaitingApproval) {
		return { reason: "approval", description: "the agent is waiting for your approval" };
	}
	if (summary.state !== "running" && input.isOutOfCredit) {
		return { reason: "credit_limit", description: "the agent's account is out of credit" };
	}
	if (summary.state === "running") {
		const isToolRunning = TOOL_RUNNING_EVENTS.has(activity?.hookEventName?.toLowerCase() ?? "");
		const silentAfterMs = isToolRunning ? TOOL_SILENT_AFTER_MS : TASK_SESSION_STALE_AFTER_MS;
		return now - getTaskSessionLastActivityAt(summary) >= silentAfterMs
			? { reason: "silent", description: `the agent has been silent for ${silentAfterMs / 60_000} minutes` }
			: null;
	}
	if (summary.state === "failed") {
		return { reason: "error", description: "the agent failed" };
	}
	if (summary.state === "idle") {
		return input.columnId === "in_progress"
			? { reason: "no_agent", description: "its agent is no longer running" }
			: null;
	}
	if (summary.reviewReason === "error") {
		return { reason: "error", description: "the agent stopped on an error" };
	}
	const request = getNeedsUserRequest(summary);
	if (request) {
		return { reason: "needs_user", description: request };
	}
	if (reportsFailedChecks(summary)) {
		return { reason: "checks_failed", description: "the agent stopped with failing checks" };
	}
	if (activity?.notificationType === "user_attention" || handsProblemToUser(activity?.finalMessage ?? "")) {
		if (input.startsInPlanMode) {
			return { reason: "approval", description: "the agent may be waiting for you to approve its plan" };
		}
		return { reason: "gave_up", description: "the agent stopped and left a problem or question open" };
	}
	if (
		input.columnId === "review" &&
		input.commitsItself &&
		now - getTaskSessionLastActivityAt(summary) >= NOT_LANDED_AFTER_MS
	) {
		return { reason: "not_landed", description: "its work was not committed after review" };
	}
	return null;
}

export function getTaskBlock(input: TaskBlockInput): TaskBlock | null {
	const block = classify(input);
	if (!block) {
		return null;
	}
	// A checkpoint is taken each time a turn ends. Terminal output is not a sign of a new turn: opening
	// the card repaints the terminal, which would use up the attempts early.
	const { startedAt, latestTurnCheckpoint } = input.summary ?? {};
	return { ...block, key: `${block.reason}:${startedAt ?? 0}:${latestTurnCheckpoint?.createdAt ?? 0}` };
}

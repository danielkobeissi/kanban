import { describe, expect, it } from "vitest";

import type { RuntimeTaskHookActivity, RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import { holdsAutoCommit } from "../../../src/core/failed-checks";
import { getNeedsUserRequest } from "../../../src/core/needs-user";
import {
	getTaskBlock,
	NOT_LANDED_AFTER_MS,
	type TaskBlockInput,
	TOOL_SILENT_AFTER_MS,
} from "../../../src/core/task-block";
import { TASK_SESSION_STALE_AFTER_MS } from "../../../src/core/task-session-staleness";

type SummaryOverrides = Partial<Omit<RuntimeTaskSessionSummary, "latestHookActivity">> & {
	activity?: Partial<RuntimeTaskHookActivity>;
};

function summary({ activity, ...overrides }: SummaryOverrides = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "t",
		state: "awaiting_review",
		agentId: "cline",
		workspacePath: null,
		pid: null,
		startedAt: 0,
		updatedAt: 0,
		lastOutputAt: 0,
		reviewReason: "exit",
		exitCode: null,
		lastHookAt: 0,
		latestHookActivity: {
			activityText: null,
			toolName: null,
			toolInputSummary: null,
			finalMessage: null,
			hookEventName: null,
			notificationType: null,
			source: null,
			...activity,
		},
		...overrides,
	};
}

function reasonFor(overrides: Partial<TaskBlockInput>): string | null {
	return (
		getTaskBlock({
			columnId: "review",
			summary: summary(),
			cardUpdatedAt: 0,
			commitsItself: true,
			startsInPlanMode: false,
			isAwaitingApproval: false,
			isOutOfCredit: false,
			now: 1_000,
			...overrides,
		})?.reason ?? null
	);
}

const ended = (finalMessage: string, overrides: SummaryOverrides = {}) =>
	summary({ ...overrides, activity: { finalMessage } });

describe("getTaskBlock", () => {
	it("leaves finished, working and planning tasks alone", () => {
		expect(reasonFor({ summary: ended("All done, tests pass.") })).toBeNull();
		expect(
			reasonFor({ columnId: "in_progress", summary: summary({ state: "running", reviewReason: null }) }),
		).toBeNull();
		const planning = summary({ state: "running", activity: { source: "kanban-planner" } });
		expect(reasonFor({ columnId: "in_progress", summary: planning, now: TOOL_SILENT_AFTER_MS * 2 })).toBeNull();
	});

	it("leaves a task the user stopped alone", () => {
		const now = TOOL_SILENT_AFTER_MS * 2;
		const canceled = summary({ state: "idle", reviewReason: null, activity: { hookEventName: "turn_canceled" } });
		expect(reasonFor({ columnId: "in_progress", summary: canceled, now })).toBeNull();
		const interrupted = summary({ state: "interrupted", reviewReason: "interrupted" });
		expect(reasonFor({ columnId: "in_progress", summary: interrupted, now })).toBeNull();
	});

	it("sees a missing, stopped or silent agent", () => {
		const columnId = "in_progress";
		expect(reasonFor({ columnId, summary: null, now: TASK_SESSION_STALE_AFTER_MS - 1 })).toBeNull();
		expect(reasonFor({ columnId, summary: null, now: TASK_SESSION_STALE_AFTER_MS })).toBe("no_agent");
		expect(reasonFor({ columnId, summary: summary({ state: "idle", reviewReason: null }) })).toBe("no_agent");
		const running = summary({ state: "running", reviewReason: null });
		expect(reasonFor({ columnId, summary: running, now: TASK_SESSION_STALE_AFTER_MS })).toBe("silent");
	});

	it("gives a running command longer before calling the agent silent", () => {
		const running = summary({ state: "running", reviewReason: null, activity: { hookEventName: "PreToolUse" } });
		expect(reasonFor({ summary: running, now: TOOL_SILENT_AFTER_MS - 1 })).toBeNull();
		expect(reasonFor({ summary: running, now: TOOL_SILENT_AFTER_MS })).toBe("silent");
	});

	it("sends approvals, credit and explicit requests to the user", () => {
		expect(reasonFor({ isAwaitingApproval: true })).toBe("approval");
		expect(reasonFor({ isOutOfCredit: true, summary: summary({ reviewReason: "error" }) })).toBe("credit_limit");
		const asks = ended("The smoke test cannot run.\n\nNEEDS USER: the smoke test URL and VPN access.");
		expect(reasonFor({ summary: asks })).toBe("needs_user");
	});

	it("sees an agent that stopped without finishing", () => {
		expect(reasonFor({ summary: summary({ reviewReason: "error" }) })).toBe("error");
		expect(reasonFor({ summary: ended("Lint is red. CHECKS FAILED") })).toBe("checks_failed");
		expect(reasonFor({ summary: ended("Commit held: the smoke test is unverified.") })).toBe("gave_up");
		expect(reasonFor({ summary: ended("Two designs are possible. Which one do you prefer?") })).toBe("gave_up");
		expect(reasonFor({ summary: summary({ activity: { notificationType: "user_attention" } }) })).toBe("gave_up");
	});

	it("does not push an agent that only offers to commit, or whose plan needs approval", () => {
		expect(reasonFor({ summary: ended("Everything passes. Want me to commit it?") })).toBeNull();
		expect(reasonFor({ summary: ended("Here is the plan. Shall I go on?"), startsInPlanMode: true })).toBe(
			"approval",
		);
	});

	it("tells a new failed turn from a terminal that was only repainted", () => {
		const keyFor = (overrides: SummaryOverrides) =>
			getTaskBlock({
				columnId: "review",
				summary: ended("CHECKS FAILED", overrides),
				cardUpdatedAt: 0,
				commitsItself: true,
				startsInPlanMode: false,
				isAwaitingApproval: false,
				isOutOfCredit: false,
				now: 1_000,
			})?.key;
		const turn = (createdAt: number) => ({ latestTurnCheckpoint: { turn: 1, ref: "r", commit: "c", createdAt } });
		expect(keyFor({ ...turn(1), lastOutputAt: 500 })).toBe(keyFor(turn(1)));
		expect(keyFor(turn(2))).not.toBe(keyFor(turn(1)));
	});

	it("sees an auto-commit card left in Review, but not one the user reviews", () => {
		const input = { summary: ended("Done."), now: NOT_LANDED_AFTER_MS };
		expect(reasonFor(input)).toBe("not_landed");
		expect(reasonFor({ ...input, commitsItself: false })).toBeNull();
	});
});

describe("getNeedsUserRequest", () => {
	it("reads the request at the end, also after a terminal agent's text lost its line breaks", () => {
		expect(getNeedsUserRequest(ended("Work done. **NEEDS USER:** the API key**"))).toBe("the API key");
		expect(getNeedsUserRequest(ended("NEEDS USER: a\nb"))).toBe("a\nb");
	});

	it("ignores a mention far from the end, and nothing at all", () => {
		expect(
			getNeedsUserRequest(ended(`I will not write NEEDS USER: here. ${"More work done. ".repeat(60)}`)),
		).toBeNull();
		expect(getNeedsUserRequest(null)).toBeNull();
	});

	it("keeps unfinished work from being committed", () => {
		expect(holdsAutoCommit(ended("NEEDS USER: the API key"))).toBe(true);
		expect(holdsAutoCommit(ended("CHECKS FAILED"))).toBe(true);
		expect(holdsAutoCommit(ended("Done."))).toBe(false);
	});
});

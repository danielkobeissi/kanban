import { describe, expect, it } from "vitest";

import type { RuntimeTaskSessionSummary } from "../../src/core/api-contract";
import {
	buildTaskRestartPrompt,
	getInProgressTaskStaleReason,
	TASK_SESSION_STALE_AFTER_MS,
} from "../../src/core/task-session-staleness";

const NOW = 1_800_000_000_000;

function createSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: "/tmp/task-1",
		pid: 123,
		startedAt: NOW - 60_000,
		updatedAt: NOW - 60_000,
		lastOutputAt: NOW - 30_000,
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		...overrides,
	};
}

describe("getInProgressTaskStaleReason", () => {
	it("treats a recently active running agent as healthy", () => {
		expect(getInProgressTaskStaleReason({ summary: createSummary(), cardUpdatedAt: NOW, now: NOW })).toBeNull();
	});

	it("flags a running agent with no output or hook activity for the stale period", () => {
		const quietSince = NOW - TASK_SESSION_STALE_AFTER_MS;
		const summary = createSummary({ startedAt: quietSince, updatedAt: quietSince, lastOutputAt: quietSince });
		expect(getInProgressTaskStaleReason({ summary, cardUpdatedAt: quietSince, now: NOW })).toBe("inactive");
	});

	it("counts hook activity as recent activity", () => {
		const quietSince = NOW - TASK_SESSION_STALE_AFTER_MS;
		const summary = createSummary({
			startedAt: quietSince,
			updatedAt: quietSince,
			lastOutputAt: quietSince,
			lastHookAt: NOW - 1_000,
		});
		expect(getInProgressTaskStaleReason({ summary, cardUpdatedAt: quietSince, now: NOW })).toBeNull();
	});

	it("flags failed and idle sessions right away", () => {
		expect(
			getInProgressTaskStaleReason({ summary: createSummary({ state: "failed" }), cardUpdatedAt: NOW, now: NOW }),
		).toBe("failed");
		expect(
			getInProgressTaskStaleReason({ summary: createSummary({ state: "idle" }), cardUpdatedAt: NOW, now: NOW }),
		).toBe("stopped");
	});

	it("leaves review and interrupted states alone because the board moves those cards", () => {
		for (const state of ["awaiting_review", "interrupted"] as const) {
			expect(
				getInProgressTaskStaleReason({ summary: createSummary({ state }), cardUpdatedAt: 0, now: NOW }),
			).toBeNull();
		}
	});

	it("only flags a task without a session once the card has been untouched for the stale period", () => {
		expect(getInProgressTaskStaleReason({ summary: null, cardUpdatedAt: NOW - 60_000, now: NOW })).toBeNull();
		expect(
			getInProgressTaskStaleReason({ summary: null, cardUpdatedAt: NOW - TASK_SESSION_STALE_AFTER_MS, now: NOW }),
		).toBe("no_session");
	});
});

describe("buildTaskRestartPrompt", () => {
	it("keeps the task instructions and tells the agent to pick up existing work", () => {
		const prompt = buildTaskRestartPrompt("  Fix the login bug  ");
		expect(prompt.startsWith("Fix the login bug")).toBe(true);
		expect(prompt).toContain("this task was restarted");
		expect(prompt).toContain("git status");
	});

	it("leaves an empty prompt empty", () => {
		expect(buildTaskRestartPrompt("   ")).toBe("");
	});
});

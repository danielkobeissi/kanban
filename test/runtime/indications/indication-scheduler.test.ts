import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeBoardColumnId, RuntimeIndicationSchedule } from "../../../src/core/api-contract";

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("../../../src/state/workspace-state", () => ({
	getWorkspaceDirectoryPath: (workspaceId: string) => `${state.root}/${workspaceId}`,
}));

import {
	createIndicationScheduler,
	type IndicationSchedulerDependencies,
} from "../../../src/indications/indication-scheduler";
import { readIndicationRuns, saveProjectIndications } from "../../../src/indications/indications-store";

const workspace = { workspaceId: "ws1", repoPath: "/repo" };
const schedule: RuntimeIndicationSchedule = {
	enabled: true,
	cadence: { kind: "interval", everyMinutes: 60 },
	run: {
		prompt: "Check production health",
		agentId: "claude",
		baseRef: "main",
		autoReviewEnabled: false,
		autoReviewMode: "commit",
	},
};

describe("indication scheduler", () => {
	let now: Date;
	let column: RuntimeBoardColumnId | null;
	const startRunTask = vi.fn(
		async (_input: Parameters<IndicationSchedulerDependencies["startRunTask"]>[0]) =>
			`task-${startRunTask.mock.calls.length}`,
	);

	function createScheduler() {
		return createIndicationScheduler({
			listWorkspaces: async () => [workspace],
			startRunTask,
			getTaskColumn: async () => column,
			now: () => now,
		});
	}

	beforeEach(async () => {
		state.root = await mkdtemp(join(tmpdir(), "kanban-indications-scheduler-"));
		startRunTask.mockClear();
		column = null;
		now = new Date(2026, 11, 18, 10, 0);
		await saveProjectIndications(
			"ws1",
			[
				{
					title: "Health check",
					whenToUse: "",
					instructions: "",
					audience: { taskAgent: true, kanbanAgent: false, planner: false, reviewer: false },
					requireApproval: false,
					secrets: [],
					schedule,
				},
			],
			async () => Buffer.alloc(32),
			now.getTime(),
		);
	});

	afterEach(async () => {
		await rm(state.root, { recursive: true, force: true });
	});

	it("starts a run when due, from the saved run definition, and not again before the next one", async () => {
		const scheduler = createScheduler();
		await scheduler.tick();
		expect(startRunTask).not.toHaveBeenCalled();

		now = new Date(2026, 11, 18, 11, 0);
		await scheduler.tick();
		expect(startRunTask).toHaveBeenCalledTimes(1);
		expect(startRunTask.mock.calls[0]?.[0]).toMatchObject({ workspace, run: schedule.run });

		now = new Date(2026, 11, 18, 11, 30);
		await scheduler.tick();
		expect(startRunTask).toHaveBeenCalledTimes(1);
		expect((await readIndicationRuns("ws1")).map((run) => run.outcome)).toEqual(["started"]);
	});

	it("runs once after a long gap instead of once per missed run", async () => {
		const scheduler = createScheduler();
		now = new Date(2026, 11, 19, 10, 0);
		await scheduler.tick();
		await scheduler.tick();
		expect(startRunTask).toHaveBeenCalledTimes(1);
	});

	it("skips a run while the previous one is still going", async () => {
		const scheduler = createScheduler();
		now = new Date(2026, 11, 18, 11, 0);
		await scheduler.tick();
		column = "in_progress";
		now = new Date(2026, 11, 18, 12, 0);
		await scheduler.tick();
		expect(startRunTask).toHaveBeenCalledTimes(1);
		const runs = await readIndicationRuns("ws1");
		expect(runs.at(-1)).toMatchObject({ outcome: "skipped", taskId: "task-1" });
	});

	it("records a failed start and runs on demand", async () => {
		startRunTask.mockRejectedValueOnce(new Error("no agent"));
		const scheduler = createScheduler();
		const failed = await scheduler.runNow(workspace, "health-check");
		expect(failed).toMatchObject({ trigger: "manual", outcome: "failed", message: "no agent" });
		const started = await scheduler.runNow(workspace, "health-check");
		expect(started).toMatchObject({ trigger: "manual", outcome: "started" });
	});
});

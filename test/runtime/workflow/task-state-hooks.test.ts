import { describe, expect, it, vi } from "vitest";

import type { RuntimeBoardColumnId, RuntimeBoardData, RuntimeTaskStateHook } from "../../../src/core/api-contract";
import {
	createTaskStateHookService,
	type DeliverInstruction,
	diffBoardTransitions,
	type HookCommandRunner,
	runHookCommand,
	runTaskStateHooks,
	type TaskStateTransition,
} from "../../../src/workflow/task-state-hooks";

const scope = { workspaceId: "workspace-1", workspacePath: "/repo" };

function createBoard(cardsByColumn: Partial<Record<RuntimeBoardColumnId, string[]>>): RuntimeBoardData {
	const columnIds: RuntimeBoardColumnId[] = ["backlog", "in_progress", "review", "trash"];
	return {
		columns: columnIds.map((id) => ({
			id,
			title: id,
			cards: (cardsByColumn[id] ?? []).map((cardId) => ({
				id: cardId,
				title: `Task ${cardId}`,
				prompt: `Do ${cardId}`,
				startInPlanMode: false,
				baseRef: "main",
				createdAt: 1,
				updatedAt: 1,
			})),
		})),
		dependencies: [],
	};
}

function hook(overrides: Partial<RuntimeTaskStateHook>): RuntimeTaskStateHook {
	return {
		id: "hook-1",
		state: "done",
		phase: "after",
		command: "echo done",
		enabled: true,
		timeoutSeconds: 5,
		...overrides,
	};
}

const transitionToDone: TaskStateTransition = {
	taskId: "t1",
	title: "Task t1",
	baseRef: "main",
	from: "review",
	to: "done",
};

function succeedingRunner(): ReturnType<typeof vi.fn<HookCommandRunner>> {
	return vi.fn<HookCommandRunner>(async () => ({ exitCode: 0, timedOut: false, output: "" }));
}

describe("diffBoardTransitions", () => {
	it("reports cards that changed column, with Done for the trash column", () => {
		const previous = createBoard({ backlog: ["a"], in_progress: ["b"], review: ["c"] });
		const next = createBoard({ in_progress: ["a", "b"], trash: ["c"], backlog: ["d"] });

		expect(diffBoardTransitions(previous, next)).toEqual([
			{ taskId: "d", title: "Task d", baseRef: "main", from: null, to: "backlog" },
			{ taskId: "a", title: "Task a", baseRef: "main", from: "backlog", to: "in_progress" },
			{ taskId: "c", title: "Task c", baseRef: "main", from: "review", to: "done" },
		]);
	});
});

describe("runTaskStateHooks", () => {
	it("runs only the enabled hooks of the target state and phase, with the task in the environment", async () => {
		const runCommand = succeedingRunner();
		const result = await runTaskStateHooks({
			hooks: [
				hook({ id: "a", command: "after-done" }),
				hook({ id: "b", command: "disabled", enabled: false }),
				hook({ id: "c", command: "before-done", phase: "before" }),
				hook({ id: "d", command: "after-review", state: "review" }),
			],
			phase: "after",
			transition: transitionToDone,
			context: { projectPath: "/repo", worktreePath: "/worktrees/t1" },
			stopOnFailure: false,
			runCommand,
		});

		expect(result.ok).toBe(true);
		expect(runCommand).toHaveBeenCalledTimes(1);
		const call = runCommand.mock.calls[0]?.[0];
		expect(call?.command).toBe("after-done");
		expect(call?.cwd).toBe("/repo");
		expect(call?.timeoutMs).toBe(5000);
		expect(call?.env).toMatchObject({
			KANBAN_HOOK_PHASE: "after",
			KANBAN_TASK_ID: "t1",
			KANBAN_TASK_TITLE: "Task t1",
			KANBAN_FROM_STATE: "review",
			KANBAN_TO_STATE: "done",
			KANBAN_TASK_WORKTREE: "/worktrees/t1",
			KANBAN_PROJECT_PATH: "/repo",
		});
	});

	it("stops at the first failure when asked to", async () => {
		const runCommand = vi.fn<HookCommandRunner>(async () => ({ exitCode: 2, timedOut: false, output: "nope" }));
		const result = await runTaskStateHooks({
			hooks: [hook({ id: "a", phase: "before" }), hook({ id: "b", phase: "before" })],
			phase: "before",
			transition: transitionToDone,
			context: { projectPath: "/repo" },
			stopOnFailure: true,
			runCommand,
		});

		expect(runCommand).toHaveBeenCalledTimes(1);
		expect(result.ok).toBe(false);
		expect(result.failures[0]?.message).toContain("exited with code 2: nope");
	});
});

describe("runHookCommand", () => {
	it("reports the exit code and output of a real shell command", async () => {
		const ok = await runHookCommand({
			command: `node -e "console.log('hello')"`,
			cwd: process.cwd(),
			env: process.env,
			timeoutMs: 20_000,
		});
		expect(ok).toMatchObject({ exitCode: 0, timedOut: false, output: "hello" });

		const failed = await runHookCommand({
			command: `node -e "process.exit(3)"`,
			cwd: process.cwd(),
			env: process.env,
			timeoutMs: 20_000,
		});
		expect(failed).toMatchObject({ exitCode: 3, timedOut: false });
	});
});

describe("createTaskStateHookService", () => {
	it("uses the first board as a baseline and runs after hooks once per move", async () => {
		const runCommand = succeedingRunner();
		const service = createTaskStateHookService({
			loadHooks: async () => [hook({ state: "review" })],
			runCommand,
			warn: vi.fn(),
		});

		await service.observeBoard(scope, createBoard({ in_progress: ["t1"] }));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await vi.waitFor(() => expect(runCommand).toHaveBeenCalledTimes(1));

		expect(runCommand.mock.calls[0]?.[0].env).toMatchObject({
			KANBAN_FROM_STATE: "in_progress",
			KANBAN_TO_STATE: "review",
		});
	});

	it("blocks a move whose before hook fails, and skips that move's after hooks", async () => {
		const runCommand = vi.fn<HookCommandRunner>(async ({ command }) =>
			command === "check"
				? { exitCode: 1, timedOut: false, output: "not ready" }
				: { exitCode: 0, timedOut: false, output: "" },
		);
		const service = createTaskStateHookService({
			loadHooks: async () => [
				hook({ id: "before", phase: "before", command: "check" }),
				hook({ id: "after", phase: "after", command: "notify" }),
			],
			runCommand,
			warn: vi.fn(),
		});

		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		// The UI saves the card in Done before the before hooks have answered.
		await service.observeBoard(scope, createBoard({ trash: ["t1"] }));
		const result = await service.runBeforeHooks(scope, transitionToDone);

		expect(result.blocked).toBe(true);
		expect(result.message).toContain("not ready");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(runCommand.mock.calls.map(([call]) => call.command)).toEqual(["check"]);
	});

	it("runs a move's after hooks once its before hooks pass", async () => {
		const runCommand = succeedingRunner();
		const service = createTaskStateHookService({
			loadHooks: async () => [
				hook({ id: "before", phase: "before", command: "check" }),
				hook({ id: "after", phase: "after", command: "notify" }),
			],
			runCommand,
			warn: vi.fn(),
		});

		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await service.observeBoard(scope, createBoard({ trash: ["t1"] }));
		const result = await service.runBeforeHooks(scope, transitionToDone);

		expect(result.blocked).toBe(false);
		await vi.waitFor(() => expect(runCommand.mock.calls.map(([call]) => call.command)).toEqual(["check", "notify"]));
	});

	it("still runs after hooks for a move that never went through a before-hook check", async () => {
		const runCommand = succeedingRunner();
		const service = createTaskStateHookService({
			loadHooks: async () => [
				hook({ id: "before", phase: "before", command: "check", timeoutSeconds: 1 }),
				hook({ id: "after", phase: "after", command: "notify" }),
			],
			runCommand,
			warn: vi.fn(),
			decisionGraceMs: 0,
		});

		await service.observeBoard(scope, createBoard({ in_progress: ["t1"] }));
		await service.observeBoard(scope, createBoard({ trash: ["t1"] }));

		await vi.waitFor(() => expect(runCommand.mock.calls.map(([call]) => call.command)).toEqual(["notify"]), {
			timeout: 3000,
		});
	});

	it("does not run before hooks for states where a move cannot be stopped", async () => {
		const runCommand = succeedingRunner();
		const service = createTaskStateHookService({
			loadHooks: async () => [hook({ state: "backlog", phase: "before" })],
			runCommand,
		});

		const result = await service.runBeforeHooks(scope, { ...transitionToDone, to: "backlog" });

		expect(result.blocked).toBe(false);
		expect(runCommand).not.toHaveBeenCalled();
	});

	it("blocks the move to Review, running the hook once when two boards ask at the same time", async () => {
		const runCommand = vi.fn<HookCommandRunner>(async () => ({ exitCode: 1, timedOut: false, output: "tests fail" }));
		const service = createTaskStateHookService({
			loadHooks: async () => [hook({ state: "review", phase: "before", command: "npm test" })],
			runCommand,
		});
		const toReview: TaskStateTransition = { ...transitionToDone, from: "in_progress", to: "review" };

		const results = await Promise.all([
			service.runBeforeHooks(scope, toReview),
			service.runBeforeHooks(scope, toReview),
		]);

		expect(results.map((result) => result.blocked)).toEqual([true, true]);
		expect(results[0]?.message).toContain("tests fail");
		expect(runCommand).toHaveBeenCalledTimes(1);
	});

	it("warns, without throwing, when an after hook fails", async () => {
		const warn = vi.fn();
		const service = createTaskStateHookService({
			loadHooks: async () => [hook({ state: "review" })],
			runCommand: vi.fn<HookCommandRunner>(async () => ({ exitCode: null, timedOut: true, output: "" })),
			warn,
		});

		await service.observeBoard(scope, createBoard({ in_progress: ["t1"] }));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));

		await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("timed out after 5s")));
	});
});

describe("instruction hooks", () => {
	const instructionHook = (overrides: Partial<RuntimeTaskStateHook>) =>
		hook({
			type: "instruction",
			command: "",
			instruction: "Update the changelog.",
			target: "task_agent",
			...overrides,
		});

	it("sends the task agent its Review instruction only once per task, and never runs it as a command", async () => {
		const runCommand = succeedingRunner();
		const deliverInstruction = vi.fn(async () => ({ delivered: true }));
		const service = createTaskStateHookService({
			loadHooks: async () => [instructionHook({ state: "review" })],
			runCommand,
			deliverInstruction,
		});

		await service.observeBoard(scope, createBoard({ in_progress: ["t1"] }));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await vi.waitFor(() => expect(deliverInstruction).toHaveBeenCalledTimes(1));
		// The agent works on the instruction and comes back to Review.
		await service.observeBoard(scope, createBoard({ in_progress: ["t1"] }));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(deliverInstruction).toHaveBeenCalledTimes(1);
		expect(deliverInstruction).toHaveBeenCalledWith(scope, {
			target: "task_agent",
			taskId: "t1",
			text: expect.stringContaining("Update the changelog."),
		});
		expect(runCommand).not.toHaveBeenCalled();
	});

	it("tries again when the instruction could not be sent, and tells the Kanban Agent what moved", async () => {
		const warn = vi.fn();
		const deliverInstruction = vi
			.fn()
			.mockResolvedValueOnce({ delivered: false, reason: "the Kanban Agent is not running" })
			.mockResolvedValue({ delivered: true });
		const service = createTaskStateHookService({
			loadHooks: async () => [instructionHook({ state: "done", target: "kanban_agent" })],
			deliverInstruction,
			warn,
		});

		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await service.observeBoard(scope, createBoard({ trash: ["t1"] }));
		await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("is not running")));
		await service.observeBoard(scope, createBoard({ review: ["t1"] }));
		await service.observeBoard(scope, createBoard({ trash: ["t1"] }));

		await vi.waitFor(() => expect(deliverInstruction).toHaveBeenCalledTimes(2));
		expect(deliverInstruction.mock.calls[1]?.[1].text).toContain('task "Task t1" (id t1) moved from Review to Done');
	});

	it("holds the move to Review while the agent works on a before-Review instruction, then lets it go", async () => {
		const deliverInstruction = vi.fn<DeliverInstruction>(async () => ({ delivered: true }));
		const runCommand = succeedingRunner();
		const service = createTaskStateHookService({
			loadHooks: async () => [
				hook({ id: "doc", type: "instruction", state: "review", phase: "before", instruction: "Add docs." }),
				hook({ id: "test", state: "review", phase: "before", command: "npm test" }),
			],
			deliverInstruction,
			runCommand,
		});
		const toReview: TaskStateTransition = { ...transitionToDone, from: "in_progress", to: "review" };

		const first = await service.runBeforeHooks(scope, toReview);
		expect(first).toMatchObject({ blocked: true, waitingForAgent: true });
		expect(deliverInstruction.mock.calls[0]?.[1].text).toContain("is about to move to Review");
		expect(runCommand).not.toHaveBeenCalled();

		const second = await service.runBeforeHooks(scope, toReview);
		expect(second.blocked).toBe(false);
		expect(deliverInstruction).toHaveBeenCalledTimes(1);
		expect(runCommand).toHaveBeenCalledTimes(1);
	});

	it("gives the starting prompt only the task agent's In Progress instructions", async () => {
		const service = createTaskStateHookService({
			loadHooks: async () => [
				instructionHook({ id: "a", state: "in_progress", phase: "before", instruction: "Write tests first." }),
				instructionHook({ id: "b", state: "review" }),
				instructionHook({ id: "c", state: "in_progress", target: "kanban_agent" }),
				instructionHook({ id: "d", state: "in_progress", phase: "before", enabled: false }),
			],
		});

		expect(await service.getKickoffInstructions(scope)).toBe("Write tests first.");
	});
});

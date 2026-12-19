// Runs the user's task state hooks: shell commands, or instructions to an agent, configured per
// state (Backlog, In Progress, Review, Done) and phase.
//
// - "after" hooks run once a move is saved. The runtime remembers the last board it saw for each
//   project and diffs every newly saved board against it, so moves made from the UI, by automation
//   or by the Kanban Agent's CLI all trigger them exactly once. A failing after hook only warns.
// - "before" hooks run before the move and stop it when they fail. They only exist where a move can
//   still be stopped: starting a task (In Progress), moving a finished one to Review, and moving it
//   to Done. Backlog is where cards are created, so it only has after hooks.
import { spawn } from "node:child_process";

import type {
	RuntimeBoardColumnId,
	RuntimeBoardData,
	RuntimeTaskState,
	RuntimeTaskStateHook,
	RuntimeTaskStateHookPhase,
	RuntimeTaskStateHookTarget,
} from "../core/api-contract";
import { terminateProcessForTimeout } from "../server/process-termination";

export const BLOCKING_BEFORE_HOOK_STATES: readonly RuntimeTaskState[] = ["in_progress", "review", "done"];
const HOOK_OUTPUT_LIMIT_CHARS = 2000;

export interface TaskStateTransition {
	taskId: string;
	title: string;
	baseRef: string;
	from: RuntimeTaskState | null;
	to: RuntimeTaskState;
}

export interface TaskStateHookRunContext {
	projectPath: string;
	worktreePath?: string | null;
}

export interface TaskStateHookFailure {
	hook: RuntimeTaskStateHook;
	message: string;
}

export interface TaskStateHookRunResult {
	ok: boolean;
	failures: TaskStateHookFailure[];
}

export interface HookCommandResult {
	exitCode: number | null;
	timedOut: boolean;
	output: string;
	error?: string;
}

export type HookCommandRunner = (input: {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
}) => Promise<HookCommandResult>;

export function columnToTaskState(columnId: RuntimeBoardColumnId): RuntimeTaskState {
	return columnId === "trash" ? "done" : columnId;
}

export function describeTaskState(state: RuntimeTaskState): string {
	switch (state) {
		case "backlog":
			return "Backlog";
		case "in_progress":
			return "In Progress";
		case "review":
			return "Review";
		case "done":
			return "Done";
	}
}

/** Cards that entered a new state between two boards; a card that is new on the board comes from null. */
export function diffBoardTransitions(previous: RuntimeBoardData, next: RuntimeBoardData): TaskStateTransition[] {
	const previousStateByTaskId = new Map<string, RuntimeTaskState>();
	for (const column of previous.columns) {
		for (const card of column.cards) {
			previousStateByTaskId.set(card.id, columnToTaskState(column.id));
		}
	}
	const transitions: TaskStateTransition[] = [];
	for (const column of next.columns) {
		const to = columnToTaskState(column.id);
		for (const card of column.cards) {
			const from = previousStateByTaskId.get(card.id) ?? null;
			if (from === to) {
				continue;
			}
			transitions.push({ taskId: card.id, title: card.title, baseRef: card.baseRef, from, to });
		}
	}
	return transitions;
}

export function selectTaskStateHooks(
	hooks: readonly RuntimeTaskStateHook[],
	state: RuntimeTaskState,
	phase: RuntimeTaskStateHookPhase,
): RuntimeTaskStateHook[] {
	return hooks.filter(
		(hook) => hook.type !== "instruction" && hook.enabled && hook.state === state && hook.phase === phase,
	);
}

export interface DeliverInstructionInput {
	target: RuntimeTaskStateHookTarget;
	/** For the Kanban Agent: the task whose chat gets the text. */
	taskId: string;
	text: string;
	/** Do not resume the Kanban Agent's chat when it has no session; report it as not running. */
	onlyIfRunning?: boolean;
}

/** Why an instruction was not delivered: the agent is not running, is asking for approval, or refused it. */
export type DeliverInstructionFailureCode = "not_running" | "awaiting_approval" | "rejected";

export type DeliverInstructionResult =
	| { delivered: true }
	| { delivered: false; reason?: string; code?: DeliverInstructionFailureCode };

export type DeliverInstruction = (
	scope: TaskStateHookScope,
	input: DeliverInstructionInput,
) => Promise<DeliverInstructionResult>;

/** Instructions sent while a move to Review or Done is about to happen. */
function selectBeforeInstructionHooks(
	hooks: readonly RuntimeTaskStateHook[],
	state: RuntimeTaskState,
): RuntimeTaskStateHook[] {
	// Before In Progress there is no agent yet: those go into the starting prompt.
	if (state !== "review" && state !== "done") {
		return [];
	}
	return hooks.filter(
		(hook) => hook.enabled && hook.type === "instruction" && hook.phase === "before" && hook.state === state,
	);
}

function buildInstructionMessage(
	target: RuntimeTaskStateHookTarget,
	transition: TaskStateTransition,
	phase: RuntimeTaskStateHookPhase,
	instruction: string,
): string {
	const state = describeTaskState(transition.to);
	if (target === "task_agent") {
		const event = phase === "before" ? `is about to move to ${state}` : `reached ${state}`;
		return `Kanban state hook: this task ${event}.\n\n${instruction}`;
	}
	const from = transition.from ? ` from ${describeTaskState(transition.from)}` : "";
	const event = phase === "before" ? `is about to move${from} to ${state}` : `moved${from} to ${state}`;
	return `Kanban state hook: task "${transition.title}" (id ${transition.taskId}) ${event}.\n\n${instruction}`;
}

// Task agent instructions for In Progress go into the starting prompt, so only the rest are sent.
function selectAfterInstructionHooks(
	hooks: readonly RuntimeTaskStateHook[],
	state: RuntimeTaskState,
): RuntimeTaskStateHook[] {
	return hooks.filter(
		(hook) =>
			hook.enabled &&
			hook.type === "instruction" &&
			hook.phase === "after" &&
			hook.state === state &&
			((hook.target ?? "task_agent") === "kanban_agent" || state === "review"),
	);
}

export function buildTaskStateHookEnv(
	transition: TaskStateTransition,
	phase: RuntimeTaskStateHookPhase,
	context: TaskStateHookRunContext,
): NodeJS.ProcessEnv {
	return {
		...process.env,
		KANBAN_HOOK_PHASE: phase,
		KANBAN_TASK_ID: transition.taskId,
		KANBAN_TASK_TITLE: transition.title,
		KANBAN_TASK_BASE_REF: transition.baseRef,
		KANBAN_FROM_STATE: transition.from ?? "",
		KANBAN_TO_STATE: transition.to,
		KANBAN_PROJECT_PATH: context.projectPath,
		KANBAN_TASK_WORKTREE: context.worktreePath ?? "",
	};
}

function keepTail(text: string): string {
	return text.length > HOOK_OUTPUT_LIMIT_CHARS ? `…${text.slice(-HOOK_OUTPUT_LIMIT_CHARS)}` : text;
}

export const runHookCommand: HookCommandRunner = ({ command, cwd, env, timeoutMs }) =>
	new Promise((resolve) => {
		let output = "";
		let timedOut = false;
		let settled = false;
		const finish = (result: HookCommandResult) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const child = spawn(command, { cwd, env, shell: true, windowsHide: true });
		const collect = (chunk: Buffer) => {
			output = keepTail(output + chunk.toString("utf8"));
		};
		child.stdout?.on("data", collect);
		child.stderr?.on("data", collect);
		const timer = setTimeout(() => {
			timedOut = true;
			terminateProcessForTimeout(child);
			finish({ exitCode: null, timedOut: true, output: output.trim() });
		}, timeoutMs);
		child.on("error", (error) => {
			finish({ exitCode: null, timedOut, output: output.trim(), error: error.message });
		});
		child.on("close", (code) => {
			finish({ exitCode: code, timedOut, output: output.trim() });
		});
	});

function describeHookFailure(hook: RuntimeTaskStateHook, result: HookCommandResult): string {
	const what = result.timedOut
		? `timed out after ${hook.timeoutSeconds}s`
		: result.error
			? `could not run (${result.error})`
			: `exited with code ${result.exitCode}`;
	const output = result.output ? `: ${result.output.split("\n").slice(-5).join(" ").trim()}` : "";
	return `Hook "${hook.command}" ${what}${output}`;
}

/** Runs hooks one at a time; stops at the first failure when `stopOnFailure` is set (before hooks). */
export async function runTaskStateHooks(input: {
	hooks: readonly RuntimeTaskStateHook[];
	phase: RuntimeTaskStateHookPhase;
	transition: TaskStateTransition;
	context: TaskStateHookRunContext;
	stopOnFailure: boolean;
	runCommand?: HookCommandRunner;
}): Promise<TaskStateHookRunResult> {
	const runCommand = input.runCommand ?? runHookCommand;
	const failures: TaskStateHookFailure[] = [];
	for (const hook of selectTaskStateHooks(input.hooks, input.transition.to, input.phase)) {
		const result = await runCommand({
			command: hook.command,
			cwd: input.context.projectPath,
			env: buildTaskStateHookEnv(input.transition, input.phase, input.context),
			timeoutMs: hook.timeoutSeconds * 1000,
		});
		if (result.exitCode === 0 && !result.timedOut && !result.error) {
			continue;
		}
		failures.push({ hook, message: describeHookFailure(hook, result) });
		if (input.stopOnFailure) {
			break;
		}
	}
	return { ok: failures.length === 0, failures };
}

export interface TaskStateHookScope {
	workspaceId: string;
	workspacePath: string;
}

export interface TaskStateHookServiceDependencies {
	loadHooks: (scope: TaskStateHookScope) => Promise<readonly RuntimeTaskStateHook[]>;
	resolveWorktreePath?: (scope: TaskStateHookScope, transition: TaskStateTransition) => Promise<string | null>;
	runCommand?: HookCommandRunner;
	warn?: (message: string) => void;
	/** Sends an instruction hook's text to a running agent; left out, instruction hooks are not sent. */
	deliverInstruction?: DeliverInstruction;
	/** How long after hooks wait past the longest before hook for its verdict. */
	decisionGraceMs?: number;
	/** How long an unused before-hook verdict is kept. */
	decisionExpiryMs?: number;
}

interface BeforeHookDecision {
	promise: Promise<boolean>;
	resolve: (approved: boolean) => void;
	settled: boolean;
	timer: NodeJS.Timeout | null;
}

const DECISION_GRACE_MS = 15_000;
const DECISION_EXPIRY_MS = 5 * 60_000;

function decisionKey(scope: TaskStateHookScope, taskId: string, state: RuntimeTaskState): string {
	return `${scope.workspaceId}:${taskId}:${state}`;
}

export interface TaskStateHookService {
	/** Runs the before hooks of `transition.to`. A failure means the move must not happen. */
	runBeforeHooks: (
		scope: TaskStateHookScope,
		transition: TaskStateTransition,
	) => Promise<{ blocked: boolean; message?: string; waitingForAgent?: boolean }>;
	/**
	 * Diffs a saved board against the last one seen for the project and runs the after hooks of
	 * every move. The first board seen for a project only becomes the baseline.
	 */
	observeBoard: (scope: TaskStateHookScope, board: RuntimeBoardData) => Promise<void>;
	/** The instructions to add to a task agent's starting prompt ("before In Progress"), or "". */
	getKickoffInstructions: (scope: TaskStateHookScope) => Promise<string>;
}

export function createTaskStateHookService(deps: TaskStateHookServiceDependencies): TaskStateHookService {
	const lastBoardByWorkspaceId = new Map<string, RuntimeBoardData>();
	// Boards of one project are diffed in the order they were saved.
	const queueByWorkspaceId = new Map<string, Promise<void>>();
	const decisions = new Map<string, BeforeHookDecision>();
	const warn = deps.warn ?? ((message: string) => process.stderr.write(`[kanban] ${message}\n`));
	const decisionExpiryMs = deps.decisionExpiryMs ?? DECISION_EXPIRY_MS;

	// The UI moves a card before it asks to start it or to trash it, so the saved board can show
	// the move while its before hooks are still running. The after hooks of that move wait here
	// for the before hooks' verdict, and are skipped if the move was stopped.
	// `fresh` replaces a verdict that is already settled, so every before-hook run gives a new one.
	const getDecision = (key: string, options?: { fresh?: boolean }): BeforeHookDecision => {
		const existing = decisions.get(key);
		if (existing && !(options?.fresh && existing.settled)) {
			return existing;
		}
		if (existing?.timer) {
			clearTimeout(existing.timer);
		}
		let resolvePromise: (approved: boolean) => void = () => {};
		const promise = new Promise<boolean>((resolve) => {
			resolvePromise = resolve;
		});
		const decision: BeforeHookDecision = {
			promise,
			resolve: (approved) => {
				decision.settled = true;
				resolvePromise(approved);
			},
			settled: false,
			timer: null,
		};
		decision.timer = setTimeout(() => {
			if (decisions.get(key) === decision) {
				decisions.delete(key);
			}
		}, decisionExpiryMs);
		decision.timer.unref?.();
		decisions.set(key, decision);
		return decision;
	};

	const takeDecision = async (key: string, waitMs: number): Promise<boolean> => {
		const decision = getDecision(key);
		let timer: NodeJS.Timeout | null = null;
		const timeout = new Promise<boolean>((resolve) => {
			// A move that did not go through a before-hook check (for example a stopped agent moving
			// its card) still gets its after hooks.
			timer = setTimeout(() => resolve(true), waitMs);
			timer.unref?.();
		});
		const approved = await Promise.race([decision.promise, timeout]);
		if (timer) {
			clearTimeout(timer);
		}
		if (decisions.get(key) === decision) {
			decisions.delete(key);
			if (decision.timer) {
				clearTimeout(decision.timer);
			}
		}
		return approved;
	};

	// One send per task and hook: an instruction sent at Review makes the agent work and come back
	// to Review, which would otherwise send it again for ever.
	const sentInstructionKeys = new Set<string>();

	/** Returns whether any of them went to the task's own agent just now. */
	const sendInstructions = async (
		scope: TaskStateHookScope,
		hooks: readonly RuntimeTaskStateHook[],
		transition: TaskStateTransition,
		phase: RuntimeTaskStateHookPhase,
	): Promise<boolean> => {
		let sentToTaskAgent = false;
		if (!deps.deliverInstruction) {
			return sentToTaskAgent;
		}
		for (const hook of hooks) {
			const key = `${scope.workspaceId}:${transition.taskId}:${hook.id}`;
			if (sentInstructionKeys.has(key)) {
				continue;
			}
			sentInstructionKeys.add(key);
			const target = hook.target ?? "task_agent";
			const result = await deps
				.deliverInstruction(scope, {
					target,
					taskId: transition.taskId,
					text: buildInstructionMessage(target, transition, phase, hook.instruction ?? ""),
				})
				.catch((error: unknown) => ({
					delivered: false,
					reason: error instanceof Error ? error.message : String(error),
				}));
			if (!result.delivered) {
				// Not sent, so the next time the task reaches this state may try again.
				sentInstructionKeys.delete(key);
				warn(
					`Instruction hook for ${describeTaskState(transition.to)} was not sent for "${transition.title}": ${result.reason ?? "unknown reason"}`,
				);
			} else if (target === "task_agent") {
				sentToTaskAgent = true;
			}
		}
		return sentToTaskAgent;
	};

	const buildContext = async (
		scope: TaskStateHookScope,
		transition: TaskStateTransition,
	): Promise<TaskStateHookRunContext> => {
		const worktreePath = deps.resolveWorktreePath
			? await deps.resolveWorktreePath(scope, transition).catch(() => null)
			: null;
		return { projectPath: scope.workspacePath, worktreePath };
	};

	const runAfterHooksForTransition = async (
		scope: TaskStateHookScope,
		hooks: readonly RuntimeTaskStateHook[],
		transition: TaskStateTransition,
	): Promise<void> => {
		// Restoring a card from Done into Review is not gated, so there is no verdict to wait for.
		const isGated =
			BLOCKING_BEFORE_HOOK_STATES.includes(transition.to) &&
			!(transition.to === "review" && transition.from !== "in_progress");
		const beforeHooks = isGated
			? [
					...selectTaskStateHooks(hooks, transition.to, "before"),
					...selectBeforeInstructionHooks(hooks, transition.to),
				]
			: [];
		if (beforeHooks.length > 0) {
			const longestBeforeHookMs = Math.max(...beforeHooks.map((hook) => hook.timeoutSeconds)) * 1000;
			const approved = await takeDecision(
				decisionKey(scope, transition.taskId, transition.to),
				longestBeforeHookMs + (deps.decisionGraceMs ?? DECISION_GRACE_MS),
			);
			if (!approved) {
				return;
			}
		}
		await sendInstructions(scope, selectAfterInstructionHooks(hooks, transition.to), transition, "after");
		const result = await runTaskStateHooks({
			hooks,
			phase: "after",
			transition,
			context: await buildContext(scope, transition),
			stopOnFailure: false,
			runCommand: deps.runCommand,
		});
		for (const failure of result.failures) {
			warn(`After-${describeTaskState(transition.to)} hook failed for "${transition.title}": ${failure.message}`);
		}
	};

	// Two open boards may ask about the same move at once; its hooks run only once.
	const runningChecks = new Map<string, ReturnType<TaskStateHookService["runBeforeHooks"]>>();

	const service: TaskStateHookService = {
		runBeforeHooks: async (scope, transition) => {
			const decision = BLOCKING_BEFORE_HOOK_STATES.includes(transition.to)
				? getDecision(decisionKey(scope, transition.taskId, transition.to), { fresh: true })
				: null;
			try {
				const hooks = decision ? await deps.loadHooks(scope) : [];
				const instructionHooks = selectBeforeInstructionHooks(hooks, transition.to);
				const sentToTaskAgent = await sendInstructions(scope, instructionHooks, transition, "before");
				if (sentToTaskAgent) {
					// The agent works on it first; the commands run when the move is asked for again.
					decision?.resolve(false);
					const next =
						transition.to === "done"
							? "Move it to Done again once the agent finishes."
							: "It moves to Review once the agent finishes.";
					return {
						blocked: true,
						waitingForAgent: true,
						message: `Sent the before-${describeTaskState(transition.to)} instruction to the agent of "${transition.title}". ${next}`,
					};
				}
				if (selectTaskStateHooks(hooks, transition.to, "before").length === 0) {
					decision?.resolve(true);
					return { blocked: false };
				}
				const result = await runTaskStateHooks({
					hooks,
					phase: "before",
					transition,
					context: await buildContext(scope, transition),
					stopOnFailure: true,
					runCommand: deps.runCommand,
				});
				const failure = result.failures[0];
				decision?.resolve(!failure);
				if (!failure) {
					return { blocked: false };
				}
				return {
					blocked: true,
					message: `Before-${describeTaskState(transition.to)} hook stopped "${transition.title}": ${failure.message}`,
				};
			} catch (error) {
				decision?.resolve(false);
				throw error;
			}
		},
		getKickoffInstructions: async (scope) => {
			const hooks = await deps.loadHooks(scope);
			return hooks
				.filter(
					(hook) =>
						hook.enabled &&
						hook.type === "instruction" &&
						(hook.target ?? "task_agent") === "task_agent" &&
						hook.state === "in_progress",
				)
				.map((hook) => hook.instruction?.trim() ?? "")
				.filter(Boolean)
				.join("\n\n");
		},
		observeBoard: (scope, board) => {
			const previousRun = queueByWorkspaceId.get(scope.workspaceId) ?? Promise.resolve();
			const run = previousRun.then(async () => {
				const previous = lastBoardByWorkspaceId.get(scope.workspaceId);
				lastBoardByWorkspaceId.set(scope.workspaceId, board);
				if (!previous) {
					return;
				}
				const transitions = diffBoardTransitions(previous, board);
				if (transitions.length === 0) {
					return;
				}
				const hooks = await deps.loadHooks(scope).catch((error: unknown) => {
					warn(`Could not load task state hooks: ${error instanceof Error ? error.message : String(error)}`);
					return [] as RuntimeTaskStateHook[];
				});
				if (!hooks.some((hook) => hook.enabled && hook.phase === "after")) {
					return;
				}
				// Not awaited: a slow hook must not hold up the diff of the next saved board.
				for (const transition of transitions) {
					void runAfterHooksForTransition(scope, hooks, transition).catch((error: unknown) => {
						warn(`Task state hooks failed: ${error instanceof Error ? error.message : String(error)}`);
					});
				}
			});
			queueByWorkspaceId.set(scope.workspaceId, run);
			return run;
		},
	};
	return {
		...service,
		runBeforeHooks: (scope, transition) => {
			const key = decisionKey(scope, transition.taskId, transition.to);
			const running =
				runningChecks.get(key) ??
				service.runBeforeHooks(scope, transition).finally(() => runningChecks.delete(key));
			runningChecks.set(key, running);
			return running;
		},
	};
}

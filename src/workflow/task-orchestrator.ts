// Keeps a project's started cards moving. On every tick it looks at each card in In Progress or
// Review, and when one is blocked it pushes the card's agent, restarts it, or hands it to the Kanban
// Agent, up to the limits in task-orchestrator-policy. It never answers a permission prompt and
// never commits, merges or moves a card to Done.
import type {
	RuntimeOrchestratorActionKind,
	RuntimeOrchestratorConfigureRequest,
	RuntimeOrchestratorState,
	RuntimeTaskSessionSummary,
} from "../core/api-contract";
import { getTaskBlock, type TaskBlock } from "../core/task-block";
import {
	type OrchestratorStore,
	type OrchestratorTaskRecord,
	readOrchestratorStore,
	toRuntimeOrchestratorState,
	updateOrchestratorStore,
} from "../state/orchestrator-store";
import { createOrchestratorTaskRecord, decideNextStep } from "./task-orchestrator-policy";
import type { TaskStateHookScope } from "./task-state-hooks";

export interface OrchestratorCandidate {
	taskId: string;
	title: string;
	columnId: "in_progress" | "review";
	cardUpdatedAt: number;
	commitsItself: boolean;
	startsInPlanMode: boolean;
	summary: RuntimeTaskSessionSummary | null;
	isAwaitingApproval: boolean;
	isOutOfCredit: boolean;
}

export interface OrchestratorActionResult {
	ok: boolean;
	error?: string;
}

export interface TaskOrchestratorPort {
	listWorkspaces: () => TaskStateHookScope[];
	getWorkspaceDirectoryPath: (workspaceId: string) => string;
	/** The project's cards in In Progress and Review. */
	listCandidates: (scope: TaskStateHookScope) => Promise<OrchestratorCandidate[]>;
	push: (
		scope: TaskStateHookScope,
		candidate: OrchestratorCandidate,
		block: TaskBlock,
	) => Promise<OrchestratorActionResult>;
	restart: (scope: TaskStateHookScope, candidate: OrchestratorCandidate) => Promise<OrchestratorActionResult>;
	askKanbanAgent: (
		scope: TaskStateHookScope,
		candidate: OrchestratorCandidate,
		block: TaskBlock,
		tried: RuntimeOrchestratorActionKind[],
	) => Promise<OrchestratorActionResult>;
	/** Shows a change to the open pages. */
	notifyChanged: (scope: TaskStateHookScope) => void;
	log: (message: string) => void;
}

export type OrchestratorTaskEvent = "resumed_by_user" | "resumed_by_automation" | "stopped_by_user";

export interface TaskOrchestrator {
	tick: () => Promise<void>;
	isEnabled: (scope: TaskStateHookScope) => Promise<boolean>;
	getState: (scope: TaskStateHookScope) => Promise<RuntimeOrchestratorState>;
	configure: (
		scope: TaskStateHookScope,
		input: RuntimeOrchestratorConfigureRequest,
	) => Promise<RuntimeOrchestratorState>;
	/**
	 * A task was started, messaged or stopped. The user starting or messaging it gives it its attempts
	 * back; automation doing so only ends a stop. A task the user stopped is left alone.
	 */
	noteTaskEvent: (scope: TaskStateHookScope, taskId: string, event: OrchestratorTaskEvent) => Promise<void>;
}

interface PendingAction {
	kind: RuntimeOrchestratorActionKind;
	at: number;
	candidate: OrchestratorCandidate;
	block: TaskBlock;
	tried: RuntimeOrchestratorActionKind[];
}

export function createTaskOrchestrator(port: TaskOrchestratorPort, now: () => number = Date.now): TaskOrchestrator {
	const directory = (scope: TaskStateHookScope) => port.getWorkspaceDirectoryPath(scope.workspaceId);

	/** Saves the next step of every card before any is carried out, so none can run twice. */
	const planSteps = async (
		scope: TaskStateHookScope,
		candidates: OrchestratorCandidate[],
	): Promise<PendingAction[]> => {
		const result = await updateOrchestratorStore(directory(scope), (store) => {
			if (!store.enabled) {
				return { state: store, value: { pending: [], changed: false }, save: false };
			}
			const at = now();
			const pending: PendingAction[] = [];
			const tasks: Record<string, OrchestratorTaskRecord> = {};
			// Cards that left In Progress and Review are dropped, with their attempts.
			let changed = Object.keys(store.tasks).some((id) => !candidates.some(({ taskId }) => taskId === id));
			for (const candidate of candidates) {
				const { taskId } = candidate;
				const previous = store.tasks[taskId];
				const block = getTaskBlock({ ...candidate, now: at });
				if (!previous && !block) {
					continue;
				}
				const { record, action } = decideNextStep(previous ?? createOrchestratorTaskRecord(at), block, at);
				tasks[taskId] = record;
				changed ||= JSON.stringify(record) !== JSON.stringify(previous);
				if (action && block) {
					const tried = record.actions.slice(0, -1).map(({ kind }) => kind);
					pending.push({ kind: action, at, candidate, block, tried });
				}
			}
			return { state: { ...store, tasks }, value: { pending, changed }, save: changed };
		});
		if (result.changed) {
			port.notifyChanged(scope);
		}
		return result.pending;
	};

	const carryOut = async (scope: TaskStateHookScope, step: PendingAction): Promise<void> => {
		const { candidate, block, kind } = step;
		port.log(`${kind} for task ${candidate.taskId}: ${block.reason}`);
		let outcome: OrchestratorActionResult;
		try {
			if (kind === "push") {
				outcome = await port.push(scope, candidate, block);
			} else if (kind === "restart") {
				outcome = await port.restart(scope, candidate);
			} else {
				outcome = await port.askKanbanAgent(scope, candidate, block, step.tried);
			}
		} catch (error) {
			outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (!outcome.ok) {
			port.log(`${kind} for task ${candidate.taskId} did not go through: ${outcome.error ?? "unknown error"}`);
		}
		await updateOrchestratorStore(directory(scope), (store) => {
			const record = store.tasks[candidate.taskId];
			if (!record) {
				return { state: store, value: undefined, save: false };
			}
			const actions = record.actions.map((action) =>
				action.kind === kind && action.at === step.at ? { ...action, ...outcome } : action,
			);
			return {
				state: { ...store, tasks: { ...store.tasks, [candidate.taskId]: { ...record, actions } } },
				value: undefined,
			};
		});
		port.notifyChanged(scope);
	};

	const tickWorkspace = async (scope: TaskStateHookScope): Promise<void> => {
		if (!(await readOrchestratorStore(directory(scope))).enabled) {
			return;
		}
		const steps = await planSteps(scope, await port.listCandidates(scope));
		await Promise.all(steps.map(async (step) => await carryOut(scope, step)));
	};

	/** Saves a change made for the user, and shows it. */
	const change = async (
		scope: TaskStateHookScope,
		update: (store: OrchestratorStore) => OrchestratorStore,
	): Promise<OrchestratorStore> => {
		const { next, changed } = await updateOrchestratorStore(directory(scope), (store) => {
			const next = update(store);
			return { state: next, value: { next, changed: next !== store }, save: next !== store };
		});
		if (changed) {
			port.notifyChanged(scope);
		}
		return next;
	};

	const withoutTask = (store: OrchestratorStore, taskId: string): OrchestratorStore => {
		if (!store.tasks[taskId]) {
			return store;
		}
		const tasks = { ...store.tasks };
		delete tasks[taskId];
		return { ...store, tasks };
	};

	return {
		tick: async () => {
			await Promise.all(
				port.listWorkspaces().map(async (scope) => {
					try {
						await tickWorkspace(scope);
					} catch (error) {
						// One project's problem must not stop the others from being looked after.
						port.log(`Could not check project ${scope.workspaceId}: ${String(error)}`);
					}
				}),
			);
		},
		isEnabled: async (scope) => (await readOrchestratorStore(directory(scope))).enabled,
		getState: async (scope) => toRuntimeOrchestratorState(await readOrchestratorStore(directory(scope))),
		configure: async (scope, input) => {
			const store = await change(scope, (current) => {
				const { enabled, retryTaskId } = input;
				const switched = enabled === undefined || enabled === current.enabled ? current : { enabled, tasks: {} };
				return retryTaskId ? withoutTask(switched, retryTaskId) : switched;
			});
			return toRuntimeOrchestratorState(store);
		},
		noteTaskEvent: async (scope, taskId, event) => {
			await change(scope, (store) => {
				if (!store.enabled) {
					return store;
				}
				if (event === "resumed_by_automation") {
					return store.tasks[taskId]?.stoppedByUser ? withoutTask(store, taskId) : store;
				}
				return event === "resumed_by_user"
					? withoutTask(store, taskId)
					: {
							...store,
							tasks: {
								...store.tasks,
								[taskId]: { ...createOrchestratorTaskRecord(now()), stoppedByUser: true },
							},
						};
			});
		},
	};
}

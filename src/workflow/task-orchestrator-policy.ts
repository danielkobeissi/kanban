// Decides the orchestrator's next step for one card. Each card has a fixed number of automatic
// attempts for its whole life, so no chain of failures can keep it going forever: once they are
// used, the card waits for the user.
import type { RuntimeOrchestratorActionKind, RuntimeTaskBlockReason } from "../core/api-contract";
import type { TaskBlock } from "../core/task-block";
import type { OrchestratorTaskRecord } from "../state/orchestrator-store";

const MINUTE_MS = 60_000;

/** Automatic attempts a card gets until the user steps in. */
export const ORCHESTRATOR_ACTION_LIMITS: Record<RuntimeOrchestratorActionKind, number> = {
	push: 2,
	restart: 1,
	kanban_agent: 1,
};

/** How long an action that went through may take to change something before the next one. */
export const ORCHESTRATOR_ACTION_WAIT_MS: Record<RuntimeOrchestratorActionKind, number> = {
	push: 5 * MINUTE_MS,
	restart: 5 * MINUTE_MS,
	kanban_agent: 15 * MINUTE_MS,
};

/** Time left to the agent, the user or the board page before the first action. */
export const ORCHESTRATOR_SETTLE_MS: Record<RuntimeTaskBlockReason, number> = {
	approval: 30_000,
	credit_limit: 0,
	needs_user: 0,
	no_agent: MINUTE_MS,
	silent: 0,
	error: MINUTE_MS,
	checks_failed: MINUTE_MS,
	// The reviewer may be looking at the change, and its approval can still finish the card.
	gave_up: 10 * MINUTE_MS,
	not_landed: 0,
};

/** Reasons only the user can clear have no actions. */
const ACTIONS_BY_REASON: Record<RuntimeTaskBlockReason, readonly RuntimeOrchestratorActionKind[]> = {
	approval: [],
	credit_limit: [],
	needs_user: [],
	no_agent: ["restart", "push", "kanban_agent"],
	silent: ["restart", "push", "kanban_agent"],
	error: ["push", "restart", "kanban_agent"],
	checks_failed: ["push", "restart", "kanban_agent"],
	gave_up: ["push", "restart", "kanban_agent"],
	not_landed: ["kanban_agent"],
};

export function createOrchestratorTaskRecord(now: number): OrchestratorTaskRecord {
	return {
		status: "clear",
		reason: null,
		description: null,
		since: now,
		actions: [],
		blockKey: null,
		lastActionKey: null,
		stoppedByUser: false,
	};
}

function countActions(record: OrchestratorTaskRecord, kind: RuntimeOrchestratorActionKind): number {
	return record.actions.filter((action) => action.kind === kind).length;
}

export interface OrchestratorDecision {
	record: OrchestratorTaskRecord;
	/** Already counted in `record`, so a crash while it runs cannot repeat it. */
	action: RuntimeOrchestratorActionKind | null;
}

export function decideNextStep(
	previous: OrchestratorTaskRecord,
	block: TaskBlock | null,
	now: number,
): OrchestratorDecision {
	if (!block || previous.stoppedByUser) {
		const isClear = previous.status === "clear";
		return {
			record: isClear
				? previous
				: { ...previous, status: "clear", reason: null, description: null, blockKey: null, since: now },
			action: null,
		};
	}
	const isSameBlock = previous.blockKey === block.key;
	const record: OrchestratorTaskRecord = {
		...previous,
		status: isSameBlock ? previous.status : "waiting",
		reason: block.reason,
		description: block.description,
		blockKey: block.key,
		since: isSameBlock ? previous.since : now,
	};
	if (now - record.since < ORCHESTRATOR_SETTLE_MS[block.reason]) {
		return { record, action: null };
	}
	const last = record.actions.at(-1);
	if (
		last &&
		last.ok !== false &&
		record.lastActionKey === block.key &&
		now - last.at < ORCHESTRATOR_ACTION_WAIT_MS[last.kind]
	) {
		return { record, action: null };
	}
	const kind = ACTIONS_BY_REASON[block.reason].find(
		(candidate) => countActions(record, candidate) < ORCHESTRATOR_ACTION_LIMITS[candidate],
	);
	if (!kind) {
		return { record: { ...record, status: "needs_user" }, action: null };
	}
	return {
		record: {
			...record,
			status: "acting",
			lastActionKey: block.key,
			actions: [...record.actions, { kind, at: now, ok: null }],
		},
		action: kind,
	};
}

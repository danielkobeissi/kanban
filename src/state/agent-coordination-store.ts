// Files that let a project's agents work together: handoffs between linked cards (handoffs.json) and
// messages one agent sent another that are waiting to be delivered (agent-inbox.json). Each file has
// its own lock, so the board save can record handoffs while it holds the project lock.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import type { RuntimeBoardData, RuntimeTaskSessionSummary } from "../core/api-contract";
import { lockedFileSystem } from "../fs/locked-file-system";
import {
	applyTaskHandoffs,
	collectTaskHandoffs,
	EMPTY_TASK_HANDOFF_STATE,
	type TaskHandoffState,
	truncateHandoffText,
} from "../workflow/task-handoffs";

const HANDOFFS_FILENAME = "handoffs.json";
const INBOX_FILENAME = "agent-inbox.json";
/** Held messages kept per card; the oldest are dropped past this. */
export const MAX_HELD_MESSAGES_PER_TASK = 20;

const taskHandoffStateSchema = z.object({
	notes: z.record(z.string(), z.object({ text: z.string(), updatedAt: z.number() })).default({}),
	inbox: z
		.record(
			z.string(),
			z.array(
				z.object({
					fromTaskId: z.string(),
					fromTitle: z.string(),
					text: z.string(),
					source: z.enum(["note", "final_message", "none"]),
					createdAt: z.number(),
				}),
			),
		)
		.default({}),
});

export const agentInboxPolicySchema = z.enum(["accept", "hold", "refuse"]);
export type AgentInboxPolicy = z.infer<typeof agentInboxPolicySchema>;

export const agentMessageSenderSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("kanban_agent") }),
	z.object({ kind: z.literal("task"), taskId: z.string(), title: z.string() }),
]);

export const heldAgentMessageSchema = z.object({
	id: z.string(),
	sender: agentMessageSenderSchema,
	text: z.string(),
	reason: z.enum(["policy", "awaiting_approval", "not_running"]),
	createdAt: z.number(),
});
export type HeldAgentMessage = z.infer<typeof heldAgentMessageSchema>;

const agentInboxStateSchema = z.object({
	policies: z.record(z.string(), agentInboxPolicySchema).default({}),
	held: z.record(z.string(), z.array(heldAgentMessageSchema)).default({}),
});
export type AgentInboxState = z.infer<typeof agentInboxStateSchema>;

const EMPTY_AGENT_INBOX_STATE: AgentInboxState = { policies: {}, held: {} };

export async function readStateFile<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
	let raw: string;
	try {
		raw = await readFile(path, "utf8");
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
			return fallback;
		}
		throw error;
	}
	try {
		const parsed = schema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : fallback;
	} catch {
		// A damaged file is not worth stopping a board save for; it is rewritten on the next change.
		return fallback;
	}
}

/** Reads, changes and writes one file under that file's own lock. */
export async function updateStateFile<T, R>(
	path: string,
	schema: z.ZodType<T>,
	fallback: T,
	update: (state: T) => { state: T; value: R; save?: boolean },
): Promise<R> {
	return await lockedFileSystem.withLock({ path, type: "file" }, async () => {
		const current = await readStateFile(path, schema, fallback);
		const result = update(current);
		if (result.save !== false) {
			await lockedFileSystem.writeJsonFileAtomic(path, result.state, { lock: null });
		}
		return result.value;
	});
}

function handoffsPath(workspaceDirectoryPath: string): string {
	return join(workspaceDirectoryPath, HANDOFFS_FILENAME);
}

function inboxPath(workspaceDirectoryPath: string): string {
	return join(workspaceDirectoryPath, INBOX_FILENAME);
}

function collectBoardTaskIds(board: RuntimeBoardData): Set<string> {
	return new Set(board.columns.flatMap((column) => column.cards.map((card) => card.id)));
}

export async function readTaskHandoffState(workspaceDirectoryPath: string): Promise<TaskHandoffState> {
	return await readStateFile(handoffsPath(workspaceDirectoryPath), taskHandoffStateSchema, EMPTY_TASK_HANDOFF_STATE);
}

/** Saves the note a card leaves for the cards that wait on it, replacing an earlier one. */
export async function saveTaskHandoffNote(
	workspaceDirectoryPath: string,
	taskId: string,
	text: string,
	now: number = Date.now(),
): Promise<string> {
	const note = truncateHandoffText(text);
	await updateStateFile(
		handoffsPath(workspaceDirectoryPath),
		taskHandoffStateSchema,
		EMPTY_TASK_HANDOFF_STATE,
		(state) => ({
			state: { ...state, notes: { ...state.notes, [taskId]: { text: note, updatedAt: now } } },
			value: undefined,
		}),
	);
	return note;
}

/**
 * Called by every board save, while it holds the project lock: records a handoff for each card that
 * waited on a card that has just moved to Done.
 */
export async function recordTaskHandoffs(input: {
	workspaceDirectoryPath: string;
	previousBoard: RuntimeBoardData;
	nextBoard: RuntimeBoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
}): Promise<void> {
	if (input.previousBoard.dependencies.length === 0) {
		return;
	}
	const path = handoffsPath(input.workspaceDirectoryPath);
	try {
		await updateStateFile(path, taskHandoffStateSchema, EMPTY_TASK_HANDOFF_STATE, (state) => {
			const handoffs = collectTaskHandoffs({
				previousBoard: input.previousBoard,
				nextBoard: input.nextBoard,
				sessions: input.sessions,
				notes: state.notes,
			});
			return {
				state: applyTaskHandoffs(state, handoffs, collectBoardTaskIds(input.nextBoard)),
				value: undefined,
				save: handoffs.length > 0,
			};
		});
	} catch {
		// A lost handoff must never stop the board from being saved.
	}
}

export async function readAgentInboxState(workspaceDirectoryPath: string): Promise<AgentInboxState> {
	return await readStateFile(inboxPath(workspaceDirectoryPath), agentInboxStateSchema, EMPTY_AGENT_INBOX_STATE);
}

export async function updateAgentInboxState<R>(
	workspaceDirectoryPath: string,
	update: (state: AgentInboxState) => { state: AgentInboxState; value: R; save?: boolean },
): Promise<R> {
	return await updateStateFile(
		inboxPath(workspaceDirectoryPath),
		agentInboxStateSchema,
		EMPTY_AGENT_INBOX_STATE,
		update,
	);
}

export function getAgentInboxPolicy(state: AgentInboxState, taskId: string): AgentInboxPolicy {
	return state.policies[taskId] ?? "accept";
}

/** Adds a held message, keeping only the newest ones. */
export function addHeldAgentMessage(
	state: AgentInboxState,
	taskId: string,
	message: HeldAgentMessage,
): AgentInboxState {
	const held = [...(state.held[taskId] ?? []), message].slice(-MAX_HELD_MESSAGES_PER_TASK);
	return { ...state, held: { ...state.held, [taskId]: held } };
}

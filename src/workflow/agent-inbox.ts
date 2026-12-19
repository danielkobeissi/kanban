// Messages between a project's agents: the Kanban Agent steering a card, a card asking another card or
// reporting back to the Kanban Agent. Modeled on Claude Code's rules for messages between sessions:
// - a message is labeled as coming from another agent, so it never reads as the user;
// - it is never typed into an agent that is asking for permission, so it cannot answer that prompt,
//   and it starts with a bracket, so a terminal agent never runs it as a slash or shell command;
// - each recipient accepts, holds or refuses messages;
// - senders are throttled, and two agents that keep answering each other are stopped.
import { randomUUID } from "node:crypto";

import type { RuntimeBoardData } from "../core/api-contract";
import { isHomeAgentSessionId } from "../core/home-agent-session";
import { getTaskColumnId } from "../core/task-board-mutations";
import {
	type AgentInboxPolicy,
	type AgentInboxState,
	addHeldAgentMessage,
	getAgentInboxPolicy,
	type HeldAgentMessage,
	readAgentInboxState,
	updateAgentInboxState,
} from "../state/agent-coordination-store";
import {
	type AgentMessageSender,
	buildAgentMessageEnvelope,
	MAX_AGENT_MESSAGE_LENGTH,
	sanitizeAgentMessageText,
} from "./agent-message-envelope";
import { AgentMessageThrottle } from "./agent-message-throttle";
import type { DeliverInstruction, DeliverInstructionResult, TaskStateHookScope } from "./task-state-hooks";

/** The recipient id that stands for the project's Kanban Agent (the board's chat). */
export const KANBAN_AGENT_RECIPIENT_ID = "kanban-agent";
/** Held messages older than this are dropped rather than delivered late. */
export const HELD_AGENT_MESSAGE_EXPIRY_MS = 24 * 60 * 60_000;

export type AgentMessageStatus = "delivered" | "held" | "refused";

export interface SendAgentMessageInput {
	toTaskId: string;
	/** The sending card, or null (or a Kanban Agent session id) for the Kanban Agent. */
	fromTaskId: string | null;
	text: string;
}

export interface SendAgentMessageResult {
	status: AgentMessageStatus;
	reason?: string;
}

export interface ConfigureAgentInboxInput {
	taskId: string;
	policy?: AgentInboxPolicy;
	/** Deliver the held messages now, whatever the policy. */
	release?: boolean;
	/** Drop the held messages. */
	discard?: boolean;
}

export interface ConfigureAgentInboxResult {
	policy: AgentInboxPolicy;
	held: HeldAgentMessage[];
	delivered: number;
	discarded: number;
}

export interface AgentInboxDependencies {
	deliver: DeliverInstruction;
	loadBoard: (scope: TaskStateHookScope) => Promise<RuntimeBoardData>;
	getWorkspaceDirectoryPath: (workspaceId: string) => string;
	throttle?: AgentMessageThrottle;
	now?: () => number;
	createId?: () => string;
}

export interface AgentInbox {
	send: (scope: TaskStateHookScope, input: SendAgentMessageInput) => Promise<SendAgentMessageResult>;
	configure: (scope: TaskStateHookScope, input: ConfigureAgentInboxInput) => Promise<ConfigureAgentInboxResult>;
	/** Tries again to deliver messages held because their recipient was busy or not running. */
	flush: (scope: TaskStateHookScope) => Promise<number>;
}

function findCardTitle(board: RuntimeBoardData, taskId: string): string | null {
	for (const column of board.columns) {
		const card = column.cards.find((candidate) => candidate.id === taskId);
		if (card) {
			return card.title ?? taskId;
		}
	}
	return null;
}

function isKanbanAgentId(taskId: string | null): boolean {
	return !taskId || taskId === KANBAN_AGENT_RECIPIENT_ID || isHomeAgentSessionId(taskId);
}

function senderKey(sender: AgentMessageSender): string {
	return sender.kind === "kanban_agent" ? KANBAN_AGENT_RECIPIENT_ID : sender.taskId;
}

function heldReasonFor(result: DeliverInstructionResult): HeldAgentMessage["reason"] | null {
	if (result.delivered) {
		return null;
	}
	if (result.code === "awaiting_approval") {
		return "awaiting_approval";
	}
	if (result.code === "not_running") {
		return "not_running";
	}
	return null;
}

function describeHeldReason(reason: HeldAgentMessage["reason"]): string {
	switch (reason) {
		case "awaiting_approval":
			return "The recipient is waiting for the user to approve something, so the message is held and will be delivered once it is not.";
		case "not_running":
			return "The recipient's agent is not running, so the message is held and will be delivered once it runs.";
		default:
			return "The recipient holds messages from other agents until the user releases them.";
	}
}

export function createAgentInbox(deps: AgentInboxDependencies): AgentInbox {
	const throttle = deps.throttle ?? new AgentMessageThrottle();
	const now = deps.now ?? Date.now;
	const createId = deps.createId ?? (() => randomUUID().replaceAll("-", "").slice(0, 8));
	// One delivery at a time per project, so held and new messages keep their order.
	const queues = new Map<string, Promise<unknown>>();

	const serialize = <T>(workspaceId: string, operation: () => Promise<T>): Promise<T> => {
		const previous = queues.get(workspaceId) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(operation);
		queues.set(workspaceId, next);
		return next;
	};

	const deliverTo = async (scope: TaskStateHookScope, recipientId: string, message: HeldAgentMessage) =>
		await deps.deliver(scope, {
			target: recipientId === KANBAN_AGENT_RECIPIENT_ID ? "kanban_agent" : "task_agent",
			// The Kanban Agent has several chats: a card's message goes to the chat that card belongs to.
			taskId:
				recipientId === KANBAN_AGENT_RECIPIENT_ID && message.sender.kind === "task"
					? message.sender.taskId
					: recipientId,
			text: buildAgentMessageEnvelope(message.sender, message.text),
			onlyIfRunning: true,
		});

	const directory = (scope: TaskStateHookScope) => deps.getWorkspaceDirectoryPath(scope.workspaceId);

	/**
	 * Delivers a recipient's held messages in order, stopping at the first one that cannot go. Cards can
	 * belong to different Kanban Agent chats, so there one closed chat only stops that card's messages.
	 */
	const deliverHeld = async (
		scope: TaskStateHookScope,
		recipientId: string,
		state: AgentInboxState,
		options: { release: boolean },
	): Promise<{ deliveredIds: Set<string>; reasons: Map<string, HeldAgentMessage["reason"]> }> => {
		const deliveredIds = new Set<string>();
		const reasons = new Map<string, HeldAgentMessage["reason"]>();
		const policy = getAgentInboxPolicy(state, recipientId);
		if (policy === "refuse" || (policy === "hold" && !options.release)) {
			return { deliveredIds, reasons };
		}
		const stoppedSenders = new Set<string>();
		for (const message of state.held[recipientId] ?? []) {
			if (stoppedSenders.has(senderKey(message.sender))) {
				continue;
			}
			const result = await deliverTo(scope, recipientId, message);
			if (result.delivered) {
				deliveredIds.add(message.id);
				continue;
			}
			const reason = heldReasonFor(result);
			if (reason) {
				reasons.set(message.id, reason);
			}
			if (recipientId !== KANBAN_AGENT_RECIPIENT_ID) {
				break;
			}
			stoppedSenders.add(senderKey(message.sender));
		}
		return { deliveredIds, reasons };
	};

	const saveDeliveryOutcome = async (
		scope: TaskStateHookScope,
		recipientId: string,
		outcome: { deliveredIds: Set<string>; reasons: Map<string, HeldAgentMessage["reason"]> },
	) => {
		const expiredBefore = now() - HELD_AGENT_MESSAGE_EXPIRY_MS;
		await updateAgentInboxState(directory(scope), (state) => {
			const remaining = (state.held[recipientId] ?? [])
				.filter((message) => !outcome.deliveredIds.has(message.id) && message.createdAt > expiredBefore)
				.map((message) => {
					const reason = outcome.reasons.get(message.id);
					return reason ? { ...message, reason } : message;
				});
			const held = { ...state.held };
			if (remaining.length > 0) {
				held[recipientId] = remaining;
			} else {
				delete held[recipientId];
			}
			return { state: { ...state, held }, value: undefined };
		});
	};

	const send = async (scope: TaskStateHookScope, input: SendAgentMessageInput): Promise<SendAgentMessageResult> => {
		const text = sanitizeAgentMessageText(input.text).trim();
		if (!text) {
			return { status: "refused", reason: "The message is empty." };
		}
		if (text.length > MAX_AGENT_MESSAGE_LENGTH) {
			return {
				status: "refused",
				reason: `The message is longer than ${MAX_AGENT_MESSAGE_LENGTH} characters. Send a shorter one.`,
			};
		}
		const board = await deps.loadBoard(scope);
		let sender: AgentMessageSender = { kind: "kanban_agent" };
		if (!isKanbanAgentId(input.fromTaskId) && input.fromTaskId) {
			const title = findCardTitle(board, input.fromTaskId);
			if (!title) {
				return { status: "refused", reason: `The sending task "${input.fromTaskId}" is not on this board.` };
			}
			sender = { kind: "task", taskId: input.fromTaskId, title };
		}
		const recipientId = isKanbanAgentId(input.toTaskId) ? KANBAN_AGENT_RECIPIENT_ID : input.toTaskId;
		if (recipientId === senderKey(sender)) {
			return { status: "refused", reason: "An agent cannot send a message to itself." };
		}
		if (recipientId !== KANBAN_AGENT_RECIPIENT_ID) {
			const column = getTaskColumnId(board, recipientId);
			if (!column) {
				return { status: "refused", reason: `Task "${recipientId}" is not on this board.` };
			}
			if (column === "trash") {
				return { status: "refused", reason: `Task "${recipientId}" is done; its agent no longer runs.` };
			}
		}
		const verdict = throttle.check(senderKey(sender), recipientId, now());
		if (!verdict.allowed) {
			return { status: "refused", reason: verdict.reason };
		}

		return await serialize(scope.workspaceId, async () => {
			const state = await readAgentInboxState(directory(scope));
			const policy = getAgentInboxPolicy(state, recipientId);
			if (policy === "refuse") {
				return { status: "refused", reason: "This agent does not accept messages from other agents." };
			}
			throttle.record(senderKey(sender), recipientId, now());
			const message: HeldAgentMessage = { id: createId(), sender, text, reason: "policy", createdAt: now() };
			const hold = async (reason: HeldAgentMessage["reason"]): Promise<SendAgentMessageResult> => {
				await updateAgentInboxState(directory(scope), (latest) => ({
					state: addHeldAgentMessage(latest, recipientId, { ...message, reason }),
					value: undefined,
				}));
				return { status: "held", reason: describeHeldReason(reason) };
			};
			// Earlier held messages go first, so a new one waits behind them.
			if (policy === "hold" || (state.held[recipientId]?.length ?? 0) > 0) {
				return await hold(
					policy === "hold" ? "policy" : (state.held[recipientId]?.at(-1)?.reason ?? "not_running"),
				);
			}
			const result = await deliverTo(scope, recipientId, message);
			if (result.delivered) {
				return { status: "delivered" };
			}
			const reason = heldReasonFor(result);
			if (reason) {
				return await hold(reason);
			}
			return { status: "refused", reason: result.reason ?? "The recipient did not accept the message." };
		});
	};

	const configure = async (
		scope: TaskStateHookScope,
		input: ConfigureAgentInboxInput,
	): Promise<ConfigureAgentInboxResult> =>
		await serialize(scope.workspaceId, async () => {
			const recipientId = isKanbanAgentId(input.taskId) ? KANBAN_AGENT_RECIPIENT_ID : input.taskId;
			const discarded = await updateAgentInboxState(directory(scope), (state) => {
				const policies = { ...state.policies };
				if (input.policy === "accept") {
					delete policies[recipientId];
				} else if (input.policy) {
					policies[recipientId] = input.policy;
				}
				const held = { ...state.held };
				const dropped = input.discard ? (held[recipientId]?.length ?? 0) : 0;
				if (input.discard) {
					delete held[recipientId];
				}
				return { state: { policies, held }, value: dropped };
			});
			let delivered = 0;
			if (!input.discard) {
				const state = await readAgentInboxState(directory(scope));
				const outcome = await deliverHeld(scope, recipientId, state, { release: input.release === true });
				delivered = outcome.deliveredIds.size;
				if (delivered > 0 || outcome.reasons.size > 0) {
					await saveDeliveryOutcome(scope, recipientId, outcome);
				}
			}
			const finalState = await readAgentInboxState(directory(scope));
			return {
				policy: getAgentInboxPolicy(finalState, recipientId),
				held: finalState.held[recipientId] ?? [],
				delivered,
				discarded,
			};
		});

	const flush = async (scope: TaskStateHookScope): Promise<number> =>
		await serialize(scope.workspaceId, async () => {
			const state = await readAgentInboxState(directory(scope));
			let delivered = 0;
			const expiredBefore = now() - HELD_AGENT_MESSAGE_EXPIRY_MS;
			for (const [recipientId, messages] of Object.entries(state.held)) {
				const outcome = await deliverHeld(scope, recipientId, state, { release: false });
				delivered += outcome.deliveredIds.size;
				const hasExpired = messages.some((message) => message.createdAt <= expiredBefore);
				const reasonChanged = messages.some((message) => {
					const reason = outcome.reasons.get(message.id);
					return reason !== undefined && reason !== message.reason;
				});
				if (outcome.deliveredIds.size > 0 || hasExpired || reasonChanged) {
					await saveDeliveryOutcome(scope, recipientId, outcome);
				}
			}
			return delivered;
		});

	return { send, configure, flush };
}

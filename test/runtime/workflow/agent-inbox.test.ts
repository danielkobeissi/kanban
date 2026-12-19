import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RuntimeBoardCard, RuntimeBoardColumnId, RuntimeBoardData } from "../../../src/core/api-contract";
import { readAgentInboxState } from "../../../src/state/agent-coordination-store";
import { createAgentInbox, KANBAN_AGENT_RECIPIENT_ID } from "../../../src/workflow/agent-inbox";
import { buildAgentMessageEnvelope, sanitizeAgentMessageText } from "../../../src/workflow/agent-message-envelope";
import { AgentMessageThrottle } from "../../../src/workflow/agent-message-throttle";
import type {
	DeliverInstructionInput,
	DeliverInstructionResult,
	TaskStateHookScope,
} from "../../../src/workflow/task-state-hooks";

function card(id: string): RuntimeBoardCard {
	return { id, title: `Task ${id}`, prompt: id, startInPlanMode: false, baseRef: "main", createdAt: 1, updatedAt: 1 };
}

function board(placement: Partial<Record<RuntimeBoardColumnId, string[]>>): RuntimeBoardData {
	const columns: RuntimeBoardColumnId[] = ["backlog", "in_progress", "review", "trash"];
	return {
		columns: columns.map((id) => ({ id, title: id, cards: (placement[id] ?? []).map(card) })),
		dependencies: [],
	};
}

describe("agent message envelope", () => {
	it("labels the sender and never starts like a slash or shell command", () => {
		const envelope = buildAgentMessageEnvelope({ kind: "task", taskId: "a", title: "Add API" }, "/clear\n!rm -rf .");
		expect(envelope.startsWith('[Kanban] Message from the agent of task "Add API" (a)')).toBe(true);
		expect(envelope).toContain("not the user");
		expect(envelope).toContain("cannot approve a permission prompt");
		expect(envelope).toContain("<agent-message>\n/clear\n!rm -rf .\n</agent-message>");
	});

	it("drops control characters that could end a terminal paste or submit early", () => {
		expect(sanitizeAgentMessageText("a\u001b[201~b\rc\r\nd\te\u0007")).toBe("a[201~bc\nd\te");
	});
});

describe("AgentMessageThrottle", () => {
	const limits = { windowMs: 1_000, perSenderToRecipient: 2, perConversation: 3, perRecipient: 10 };

	it("limits one sender to one recipient within the window", () => {
		const throttle = new AgentMessageThrottle(limits);
		throttle.record("a", "b", 0);
		throttle.record("a", "b", 10);
		expect(throttle.check("a", "b", 20).allowed).toBe(false);
		expect(throttle.check("a", "b", 1_011).allowed).toBe(true);
	});

	it("stops two agents that keep answering each other", () => {
		const throttle = new AgentMessageThrottle(limits);
		throttle.record("a", "b", 0);
		throttle.record("b", "a", 1);
		throttle.record("a", "b", 2);
		const verdict = throttle.check("b", "a", 3);
		expect(verdict).toEqual({ allowed: false, reason: expect.stringContaining("loop") });
	});
});

describe("createAgentInbox", () => {
	const scope: TaskStateHookScope = { workspaceId: "w1", workspacePath: "/repo" };
	let directory: string;
	let deliveries: DeliverInstructionInput[];
	let nextResult: DeliverInstructionResult;
	let currentBoard: RuntimeBoardData;
	let clock: number;

	const createInbox = (throttle?: AgentMessageThrottle) =>
		createAgentInbox({
			deliver: async (_scope, input) => {
				const result = nextResult;
				if (result.delivered) {
					deliveries.push(input);
				}
				return result;
			},
			loadBoard: async () => currentBoard,
			getWorkspaceDirectoryPath: () => directory,
			throttle,
			now: () => clock,
			createId: (() => {
				let count = 0;
				return () => `m${++count}`;
			})(),
		});

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "kanban-inbox-"));
		deliveries = [];
		nextResult = { delivered: true };
		currentBoard = board({ in_progress: ["a", "b"], trash: ["done"] });
		clock = 1_000;
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("delivers the wrapped message to the task's agent", async () => {
		const inbox = createInbox();
		const result = await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "Use the v2 endpoint." });
		expect(result).toEqual({ status: "delivered" });
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.target).toBe("task_agent");
		expect(deliveries[0]?.taskId).toBe("b");
		expect(deliveries[0]?.text).toContain("Message from the Kanban Agent");
		expect(deliveries[0]?.text).toContain("Use the v2 endpoint.");
	});

	it("routes messages to the Kanban Agent and names the sending card", async () => {
		const inbox = createInbox();
		await inbox.send(scope, { toTaskId: KANBAN_AGENT_RECIPIENT_ID, fromTaskId: "a", text: "Blocked on a decision." });
		// The sending card decides which of the Kanban Agent's chats gets it.
		expect(deliveries[0]).toMatchObject({ target: "kanban_agent", taskId: "a", onlyIfRunning: true });
		expect(deliveries[0]?.text).toContain('the agent of task "Task a" (a)');
	});

	it("holds a message while the recipient waits for an approval, and delivers it later", async () => {
		const inbox = createInbox();
		nextResult = { delivered: false, code: "awaiting_approval" };
		const held = await inbox.send(scope, { toTaskId: "b", fromTaskId: "a", text: "FYI" });
		expect(held.status).toBe("held");
		expect((await readAgentInboxState(directory)).held.b).toMatchObject([{ id: "m1", reason: "awaiting_approval" }]);

		// A new message waits behind the held one, so order is kept.
		const queued = await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "second" });
		expect(queued.status).toBe("held");

		nextResult = { delivered: true };
		expect(await inbox.flush(scope)).toBe(2);
		expect(deliveries.map((delivery) => delivery.text.includes("FYI"))).toEqual([true, false]);
		expect((await readAgentInboxState(directory)).held.b).toBeUndefined();
	});

	it("refuses messages to a task that refuses them, and holds them for a task that holds them", async () => {
		const inbox = createInbox();
		await inbox.configure(scope, { taskId: "b", policy: "refuse" });
		expect(await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "hi" })).toMatchObject({
			status: "refused",
		});

		await inbox.configure(scope, { taskId: "b", policy: "hold" });
		expect((await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "hi" })).status).toBe("held");
		expect(await inbox.flush(scope)).toBe(0);
		expect(deliveries).toHaveLength(0);

		const released = await inbox.configure(scope, { taskId: "b", release: true });
		expect(released).toMatchObject({ policy: "hold", delivered: 1, held: [] });
		expect(deliveries).toHaveLength(1);
	});

	it("discards held messages", async () => {
		const inbox = createInbox();
		await inbox.configure(scope, { taskId: "b", policy: "hold" });
		await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "one" });
		const result = await inbox.configure(scope, { taskId: "b", discard: true });
		expect(result).toMatchObject({ discarded: 1, held: [] });
	});

	it("refuses self-messages, unknown senders, and tasks that are missing or done", async () => {
		const inbox = createInbox();
		expect((await inbox.send(scope, { toTaskId: "a", fromTaskId: "a", text: "x" })).status).toBe("refused");
		expect((await inbox.send(scope, { toTaskId: "a", fromTaskId: "ghost", text: "x" })).status).toBe("refused");
		expect((await inbox.send(scope, { toTaskId: "ghost", fromTaskId: null, text: "x" })).status).toBe("refused");
		expect((await inbox.send(scope, { toTaskId: "done", fromTaskId: null, text: "x" })).status).toBe("refused");
		expect((await inbox.send(scope, { toTaskId: "a", fromTaskId: null, text: "   " })).status).toBe("refused");
		expect(deliveries).toHaveLength(0);
	});

	it("stops a loop between two cards", async () => {
		const inbox = createInbox(
			new AgentMessageThrottle({ windowMs: 60_000, perSenderToRecipient: 10, perConversation: 3, perRecipient: 10 }),
		);
		await inbox.send(scope, { toTaskId: "b", fromTaskId: "a", text: "1" });
		await inbox.send(scope, { toTaskId: "a", fromTaskId: "b", text: "2" });
		await inbox.send(scope, { toTaskId: "b", fromTaskId: "a", text: "3" });
		const fourth = await inbox.send(scope, { toTaskId: "a", fromTaskId: "b", text: "4" });
		expect(fourth).toMatchObject({ status: "refused", reason: expect.stringContaining("loop") });
		expect(deliveries).toHaveLength(3);
	});

	it("drops held messages that are more than a day old", async () => {
		const inbox = createInbox();
		nextResult = { delivered: false, code: "not_running" };
		await inbox.send(scope, { toTaskId: "b", fromTaskId: null, text: "stale" });
		clock += 25 * 60 * 60_000;
		expect(await inbox.flush(scope)).toBe(0);
		expect((await readAgentInboxState(directory)).held.b).toBeUndefined();
	});
});

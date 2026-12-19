import { describe, expect, it, vi } from "vitest";

import { createDefaultSummary } from "../../../src/cline-sdk/cline-session-state";
import type { RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import { createAgentInstructionDelivery, isAwaitingApproval } from "../../../src/workflow/agent-instruction-delivery";

const scope = { workspaceId: "workspace-1", workspacePath: "/repo" };

function summary(overrides: Partial<RuntimeTaskSessionSummary>): RuntimeTaskSessionSummary {
	return { ...createDefaultSummary("t1"), agentId: "claude", state: "awaiting_review", pid: 1, ...overrides };
}

function createDelivery(terminalSummaries: RuntimeTaskSessionSummary[]) {
	const writes: string[] = [];
	const terminalManager = {
		listSummaries: () => terminalSummaries,
		getSummary: (taskId: string) => terminalSummaries.find((entry) => entry.taskId === taskId) ?? null,
		writeInput: vi.fn((_taskId: string, data: Buffer) => {
			writes.push(data.toString("utf8"));
			return terminalSummaries[0] ?? null;
		}),
	};
	const deliver = createAgentInstructionDelivery({
		getTerminalManager: async () => terminalManager as never,
		getClineService: async () => ({ listSummaries: () => [], sendTaskSessionInput: vi.fn() }) as never,
		getTaskChatId: async () => null,
		submitDelayMs: 0,
	});
	return { deliver, writes, terminalManager };
}

describe("createAgentInstructionDelivery", () => {
	it("pastes the instruction into the task's terminal agent and submits it", async () => {
		const { deliver, writes } = createDelivery([summary({})]);

		const result = await deliver(scope, { target: "task_agent", taskId: "t1", text: "line one\nline two" });

		expect(result.delivered).toBe(true);
		expect(writes).toEqual(["\u001b[200~line one\nline two\u001b[201~", "\r"]);
	});

	it("types nothing while the agent is asking for an approval", async () => {
		const { deliver, writes } = createDelivery([
			summary({
				latestHookActivity: {
					activityText: "Waiting for approval",
					toolName: null,
					toolInputSummary: null,
					finalMessage: null,
					hookEventName: "PermissionRequest",
					notificationType: null,
					source: "claude",
				},
			}),
		]);

		const result = await deliver(scope, { target: "task_agent", taskId: "t1", text: "go" });

		expect(result).toMatchObject({ delivered: false, reason: expect.stringContaining("approval") });
		expect(writes).toEqual([]);
	});

	it("treats a permission notification as pending only while it is the latest hook event", () => {
		const activity = {
			activityText: null,
			toolName: null,
			toolInputSummary: null,
			finalMessage: null,
			notificationType: "permission_prompt",
			source: "claude",
		};
		expect(isAwaitingApproval(summary({ latestHookActivity: { ...activity, hookEventName: "Notification" } }))).toBe(
			true,
		);
		// After the prompt is answered the hook keeps the old notification type; it must not block delivery.
		expect(
			isAwaitingApproval(
				summary({ state: "running", latestHookActivity: { ...activity, hookEventName: "PostToolUse" } }),
			),
		).toBe(false);
	});

	it("finds this project's Kanban Agent, and reports when it is not running", async () => {
		const home = summary({ taskId: "__home_agent__:workspace-1:claude" });
		const running = createDelivery([summary({}), home]);
		await running.deliver(scope, { target: "kanban_agent", taskId: "t1", text: "go" });
		expect(running.terminalManager.writeInput.mock.calls[0]?.[0]).toBe(home.taskId);

		const stopped = createDelivery([summary({ taskId: "__home_agent__:other:claude" })]);
		const result = await stopped.deliver(scope, { target: "kanban_agent", taskId: "t1", text: "go" });
		expect(result).toMatchObject({ delivered: false, reason: "the Kanban Agent of the task's chat is not running" });
	});
});

describe("Kanban Agent instructions for a task whose chat was deleted", () => {
	it("sends them to no other chat and opens none", async () => {
		const sendTaskSessionInput = vi.fn();
		const resumeKanbanAgent = vi.fn(async () => true);
		const deliver = createAgentInstructionDelivery({
			getTerminalManager: async () => ({ listSummaries: () => [], writeInput: vi.fn() }) as never,
			getClineService: async () =>
				({
					listSummaries: () => [summary({ taskId: "__home_agent__:workspace-1:cline", pid: null })],
					sendTaskSessionInput,
				}) as never,
			getTaskChatId: async () => undefined,
			resumeKanbanAgent,
		});

		const result = await deliver(scope, { target: "kanban_agent", taskId: "t1", text: "merge it" });

		expect(result).toEqual({ delivered: false, reason: "the task's chat was deleted" });
		expect(sendTaskSessionInput).not.toHaveBeenCalled();
		expect(resumeKanbanAgent).not.toHaveBeenCalled();
	});
});

describe("Kanban Agent instructions with several chats", () => {
	const ownerId = "__home_agent__:workspace-1:chat-owner:cline";
	const otherId = "__home_agent__:workspace-1:chat-other:cline";
	const input = { target: "kanban_agent" as const, taskId: "t1", text: "merge it" };

	function createClineDelivery(options: {
		sessions: RuntimeTaskSessionSummary[];
		taskChatId?: string | null;
		accepts?: () => boolean;
		canResume?: boolean;
	}) {
		const sent: string[] = [];
		const resumed: Array<string | null> = [];
		const sessions = [...options.sessions];
		const deliver = createAgentInstructionDelivery({
			getTerminalManager: async () => ({ listSummaries: () => [], writeInput: vi.fn() }) as never,
			getClineService: async () =>
				({
					listSummaries: () => sessions,
					sendTaskSessionInput: async (taskId: string) => {
						if (options.accepts && !options.accepts()) {
							return null;
						}
						sent.push(taskId);
						return sessions[0] ?? summary({ taskId });
					},
				}) as never,
			getTaskChatId: async () => (options.taskChatId === undefined ? "chat-owner" : options.taskChatId),
			resumeKanbanAgent: async (_scope, chatId) => {
				if (options.canResume === false) {
					return false;
				}
				resumed.push(chatId);
				sessions.push(summary({ taskId: ownerId, state: "running", pid: null }));
				return true;
			},
			submitDelayMs: 0,
			startingRetryDelayMs: 0,
		});
		return { deliver, sent, resumed };
	}

	it("sends to the chat the task belongs to, not to the chat used last", async () => {
		const { deliver, sent } = createClineDelivery({
			sessions: [
				summary({ taskId: otherId, updatedAt: 200, pid: null }),
				summary({ taskId: ownerId, updatedAt: 100, pid: null }),
			],
		});

		expect((await deliver(scope, input)).delivered).toBe(true);
		expect(sent).toEqual([ownerId]);
	});

	it("resumes the task's chat when only another chat is running", async () => {
		const { deliver, sent, resumed } = createClineDelivery({
			sessions: [summary({ taskId: otherId, pid: null })],
		});

		expect((await deliver(scope, input)).delivered).toBe(true);
		expect(sent).toEqual([]);
		expect(resumed).toEqual(["chat-owner"]);
	});

	it("reports the instruction as not sent rather than giving it to another chat", async () => {
		const { deliver, sent } = createClineDelivery({
			sessions: [summary({ taskId: otherId, pid: null })],
			canResume: false,
		});

		expect(await deliver(scope, input)).toMatchObject({
			delivered: false,
			reason: expect.stringContaining("not running"),
		});
		expect(sent).toEqual([]);
	});

	it("gives a task without a chat to the shared session, never to a newer chat", async () => {
		const sharedId = "__home_agent__:workspace-1:cline";
		const { deliver, sent } = createClineDelivery({
			sessions: [
				summary({ taskId: otherId, updatedAt: 200, pid: null }),
				summary({ taskId: sharedId, updatedAt: 100, pid: null }),
			],
			taskChatId: null,
		});

		await deliver(scope, input);
		expect(sent).toEqual([sharedId]);
	});

	it("does not resume a chat for a message that should only reach a running one", async () => {
		const { deliver, resumed } = createClineDelivery({ sessions: [] });

		expect(await deliver(scope, { ...input, onlyIfRunning: true })).toMatchObject({ code: "not_running" });
		expect(resumed).toEqual([]);
	});

	it("does not restart a chat the user stopped", async () => {
		const { deliver, sent, resumed } = createClineDelivery({
			sessions: [summary({ taskId: ownerId, state: "interrupted", pid: null })],
		});

		expect((await deliver(scope, input)).delivered).toBe(false);
		expect([...sent, ...resumed]).toEqual([]);
	});

	it("resumes the chat once when two tasks finish together, and sends the second to it", async () => {
		let attempts = 0;
		const { deliver, sent, resumed } = createClineDelivery({
			sessions: [],
			// The resumed session refuses input until it has started.
			accepts: () => ++attempts > 2,
		});

		const results = await Promise.all([deliver(scope, input), deliver(scope, { ...input, taskId: "t2" })]);

		expect(results.map((result) => result.delivered)).toEqual([true, true]);
		expect(resumed).toEqual(["chat-owner"]);
		expect(sent).toEqual([ownerId]);
	});
});

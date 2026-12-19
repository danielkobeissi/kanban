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

	it("only reaches the named Kanban Agent chat, never another one", async () => {
		const other = summary({ taskId: "__home_agent__:workspace-1:chat-b:claude" });
		const own = summary({ taskId: "__home_agent__:workspace-1:chat-a:claude" });
		const input = { target: "kanban_agent" as const, taskId: "t1", text: "go" };

		const closed = createDelivery([other]);
		expect(await closed.deliver(scope, { ...input, chatId: "chat-a" })).toMatchObject({ code: "not_running" });
		expect(await closed.deliver(scope, { ...input, chatId: null })).toMatchObject({ code: "not_running" });
		expect(closed.writes).toEqual([]);

		const open = createDelivery([other, own]);
		expect((await open.deliver(scope, { ...input, chatId: "chat-a" })).delivered).toBe(true);
		expect(open.terminalManager.writeInput).toHaveBeenCalledWith(own.taskId, expect.anything());
		expect(open.terminalManager.writeInput).not.toHaveBeenCalledWith(other.taskId, expect.anything());
	});

	it("finds this project's Kanban Agent, and reports when it is not running", async () => {
		const home = summary({ taskId: "__home_agent__:workspace-1:claude" });
		const running = createDelivery([summary({}), home]);
		await running.deliver(scope, { target: "kanban_agent", taskId: "t1", text: "go" });
		expect(running.terminalManager.writeInput.mock.calls[0]?.[0]).toBe(home.taskId);

		const stopped = createDelivery([summary({ taskId: "__home_agent__:other:claude" })]);
		const result = await stopped.deliver(scope, { target: "kanban_agent", taskId: "t1", text: "go" });
		expect(result).toMatchObject({ delivered: false, reason: "the Kanban Agent is not running" });
	});
});

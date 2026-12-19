import { describe, expect, it, vi } from "vitest";

import { type CreateRuntimeApiDependencies, createRuntimeApi } from "../../../src/trpc/runtime-api";
import type { TaskOrchestrator } from "../../../src/workflow/task-orchestrator";

const scope = { workspaceId: "w", workspacePath: "/repo" };

function setup() {
	const noteTaskEvent = vi.fn<TaskOrchestrator["noteTaskEvent"]>(async () => {});
	const summary = { taskId: "t", state: "running" };
	const cline = {
		stopTaskSession: async () => summary,
		cancelTaskTurn: async () => summary,
		abortTaskSession: async () => summary,
		canContinueTaskSession: () => true,
		sendTaskSessionInput: async () => summary,
		listMessages: () => [],
	};
	const api = createRuntimeApi({
		getActiveWorkspaceId: () => null,
		getScopedClineTaskSessionService: async () => cline,
		orchestrator: { noteTaskEvent },
	} as unknown as CreateRuntimeApiDependencies);
	return { api, noteTaskEvent };
}

describe("runtime API and the orchestrator", () => {
	it("reports every way the user can stop a task", async () => {
		const { api, noteTaskEvent } = setup();
		await api.stopTaskSession(scope, { taskId: "t" });
		await api.cancelTaskChatTurn(scope, { taskId: "t" });
		await api.abortTaskChatTurn(scope, { taskId: "t" });
		expect(noteTaskEvent.mock.calls.map((call) => call[2])).toEqual(Array(3).fill("stopped_by_user"));
	});

	it("tells the user's messages from automation's", async () => {
		const { api, noteTaskEvent } = setup();
		await api.sendTaskChatMessage(scope, { taskId: "t", text: "go on" });
		await api.sendTaskChatMessage(scope, { taskId: "t", text: "fix it", automated: true });
		await api.sendTaskSessionInput(scope, { taskId: "t", text: "y" });
		expect(noteTaskEvent.mock.calls.map((call) => call[2])).toEqual([
			"resumed_by_user",
			"resumed_by_automation",
			"resumed_by_user",
		]);
	});

	it("does not treat the Kanban Agent's own chat as a task", async () => {
		const { api, noteTaskEvent } = setup();
		await api.cancelTaskChatTurn(scope, { taskId: "__home_agent__:w:cline" });
		expect(noteTaskEvent).not.toHaveBeenCalled();
	});
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeKanbanChat } from "../../../src/core/api-contract";
import { EARLIER_TASKS_CHAT_ID } from "../../../src/core/task-board-mutations";
import type * as WorkspaceState from "../../../src/state/workspace-state";

const stateMocks = vi.hoisted(() => ({
	deleteKanbanChat: vi.fn(),
	loadKanbanChats: vi.fn(),
}));

vi.mock("../../../src/state/workspace-state.js", async (importOriginal) => ({
	...(await importOriginal<typeof WorkspaceState>()),
	...stateMocks,
}));

import { createWorkspaceApi } from "../../../src/trpc/workspace-api";

const SCOPE = { workspaceId: "project", workspacePath: "/tmp/project" };

function createChat(id: string, sessionChatId: string | null): RuntimeKanbanChat {
	return {
		id,
		title: id,
		createdAt: 1,
		isActive: false,
		hasMessages: false,
		sessionChatId,
		hasConversation: true,
		groupId: null,
		tasks: [],
	};
}

describe("createWorkspaceApi deleteKanbanChat", () => {
	const deleteTaskSession = vi.fn();
	const stopTaskSession = vi.fn();
	const broadcastTaskChatCleared = vi.fn();

	function createApi() {
		return createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => ({ stopTaskSession }) as never),
			getScopedClineTaskSessionService: vi.fn(async () => ({ deleteTaskSession }) as never),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			broadcastTaskChatCleared,
			buildWorkspaceStateSnapshot: vi.fn(),
		});
	}

	beforeEach(() => {
		vi.resetAllMocks();
		stateMocks.loadKanbanChats.mockResolvedValue({
			chats: [createChat("chat-1", "chat-1"), createChat("chat-0", null), createChat(EARLIER_TASKS_CHAT_ID, null)],
			groups: [],
		});
	});

	it("ends the chat's agents and deletes their conversation before the chat", async () => {
		deleteTaskSession.mockImplementation(async () => {
			expect(stateMocks.deleteKanbanChat).not.toHaveBeenCalled();
		});

		await createApi().deleteKanbanChat(SCOPE, { chatId: "chat-1" });

		expect(deleteTaskSession.mock.calls).toEqual([["__home_agent__:project:chat-1:cline"]]);
		expect(stopTaskSession).toHaveBeenCalledWith("__home_agent__:project:chat-1:claude");
		expect(stateMocks.deleteKanbanChat).toHaveBeenCalledWith("/tmp/project", "chat-1");
		expect(broadcastTaskChatCleared).toHaveBeenCalledWith("project", "__home_agent__:project:chat-1:cline");
	});

	it("deletes the shared session with the chat that keeps it", async () => {
		await createApi().deleteKanbanChat(SCOPE, { chatId: "chat-0" });
		expect(deleteTaskSession.mock.calls).toEqual([["__home_agent__:project:cline"]]);
	});

	it("leaves the shared session alone for Earlier tasks and unknown chats", async () => {
		await createApi().deleteKanbanChat(SCOPE, { chatId: EARLIER_TASKS_CHAT_ID });
		await createApi().deleteKanbanChat(SCOPE, { chatId: "made-up" });

		expect(deleteTaskSession).not.toHaveBeenCalled();
		expect(stopTaskSession).not.toHaveBeenCalled();
		expect(stateMocks.deleteKanbanChat).not.toHaveBeenCalled();
	});

	it("keeps the chat listed when its conversation could not be deleted", async () => {
		deleteTaskSession.mockRejectedValue(new Error("file in use"));

		await expect(createApi().deleteKanbanChat(SCOPE, { chatId: "chat-1" })).rejects.toThrow("file in use");
		expect(stateMocks.deleteKanbanChat).not.toHaveBeenCalled();
	});
});

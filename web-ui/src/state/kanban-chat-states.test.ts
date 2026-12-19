import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";
import { describe, expect, it } from "vitest";

import type { RuntimeKanbanChat, RuntimeTaskSessionSummary } from "@/runtime/types";
import { getKanbanChatStates } from "@/state/kanban-chat-states";

function chat(id: string, sessionChatId: string | null): RuntimeKanbanChat {
	return {
		id,
		title: id,
		createdAt: 1,
		isActive: false,
		hasMessages: false,
		sessionChatId,
		hasConversation: false,
		groupId: null,
		tasks: [],
	};
}

function summaries(taskId: string): Record<string, RuntimeTaskSessionSummary> {
	return { [taskId]: { taskId, state: "awaiting_review" } as RuntimeTaskSessionSummary };
}

describe("getKanbanChatStates", () => {
	const chats = [chat(EARLIER_TASKS_CHAT_ID, null), chat("shared", null), chat("chat-2", "chat-2")];

	it("gives the shared session's state to its chat, not to Earlier tasks", () => {
		expect(getKanbanChatStates(chats, summaries("__home_agent__:w1:cline"), "w1")).toEqual({ shared: "waiting" });
	});

	it("gives a chat's own session to that chat", () => {
		expect(getKanbanChatStates(chats, summaries("__home_agent__:w1:chat-2:cline"), "w1")).toEqual({
			"chat-2": "waiting",
		});
	});
});

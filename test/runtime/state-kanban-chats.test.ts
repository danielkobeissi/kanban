import { describe, expect, it } from "vitest";

import type { RuntimeBoardCard, RuntimeBoardData } from "../../src/core/api-contract";
import {
	assignTasksToChat,
	EARLIER_TASKS_CHAT_ID,
	EMPTY_KANBAN_CHATS,
	listKanbanChats,
	startNextChat,
} from "../../src/state/kanban-chats";

function card(id: string, chatId?: string): RuntimeBoardCard {
	return {
		id,
		title: `Task ${id}`,
		prompt: id,
		startInPlanMode: false,
		baseRef: "main",
		createdAt: 1,
		updatedAt: 1,
		chatId,
	};
}

function board(...cards: RuntimeBoardCard[]): RuntimeBoardData {
	return { columns: [{ id: "backlog", title: "Backlog", cards }], dependencies: [] };
}

describe("kanban chats", () => {
	it("puts a new task in the current chat and leaves older tasks unlinked", () => {
		const first = assignTasksToChat(board(card("old")), board(card("old"), card("a")), EMPTY_KANBAN_CHATS, 10);
		const chatId = first.file.activeChatId ?? "";

		expect(first.file.chats).toHaveLength(1);
		expect(first.board.columns[0]?.cards.map((entry) => entry.chatId)).toEqual([undefined, chatId]);

		// The web board saves cards without the field; the task stays in its chat.
		const second = assignTasksToChat(first.board, board(card("old"), card("a")), first.file, 20);
		expect(second.board.columns[0]?.cards[1]?.chatId).toBe(chatId);
		expect(second.file).toBe(first.file);
	});

	it("names the chat being left and lists each chat with its tasks", () => {
		const first = assignTasksToChat(board(card("old")), board(card("old"), card("a")), EMPTY_KANBAN_CHATS, 10);
		const next = startNextChat(first.board, first.file, "Add dark mode\nplease", 20);
		// Nothing was created in the new chat yet, so asking again adds nothing.
		expect(startNextChat(first.board, next, "ignored", 30)).toBe(next);

		const chats = listKanbanChats(first.board, next);

		expect(chats.map((chat) => [chat.title, chat.isActive, chat.tasks.map((task) => task.id)])).toEqual([
			[null, true, []],
			["Add dark mode", false, ["a"]],
			["Earlier tasks", false, ["old"]],
		]);
		expect(chats[2]?.id).toBe(EARLIER_TASKS_CHAT_ID);
	});
});

import { describe, expect, it } from "vitest";
import type { RuntimeBoardCard, RuntimeBoardData } from "../../src/core/api-contract";
import { EARLIER_TASKS_CHAT_ID } from "../../src/core/task-board-mutations";
import { assignTasksToChat, EMPTY_KANBAN_CHATS, listKanbanChats, startNextChat } from "../../src/state/kanban-chats";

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

	it("keeps a new task in the chat it was created from", () => {
		const first = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const chatId = first.file.activeChatId ?? "";
		const next = startNextChat(first.board, first.file, [], 20).file;

		const saved = assignTasksToChat(
			first.board,
			board(card("a"), card("b", chatId), card("c", EARLIER_TASKS_CHAT_ID), card("d", "made-up")),
			next,
			30,
		);

		expect(saved.board.columns[0]?.cards.map((entry) => entry.chatId)).toEqual([
			chatId,
			chatId,
			EARLIER_TASKS_CHAT_ID,
			next.activeChatId,
		]);
	});

	it("names the chat being left and lists each chat with its tasks", () => {
		const first = assignTasksToChat(board(card("old")), board(card("old"), card("a")), EMPTY_KANBAN_CHATS, 10);
		const messages = [{ role: "user" as const, content: "Add dark mode\nplease", createdAt: 5 }];
		const { file: next, transcriptChatId } = startNextChat(first.board, first.file, messages, 20);
		expect(transcriptChatId).toBe(first.file.activeChatId);
		// Nothing was created or said in the new chat yet, so asking again adds nothing.
		expect(startNextChat(first.board, next, [], 30).file).toBe(next);

		const chats = listKanbanChats(first.board, next);

		expect(chats.map((chat) => [chat.title, chat.isActive, chat.tasks.map((task) => task.id)])).toEqual([
			[null, true, []],
			["Add dark mode", false, ["a"]],
			["Earlier tasks", false, ["old"]],
		]);
		expect(chats[2]?.id).toBe(EARLIER_TASKS_CHAT_ID);
		expect(chats[1]?.hasMessages).toBe(true);
	});

	it("keeps a conversation that never created a task", () => {
		const messages = [{ role: "user" as const, content: "What is on the board?", createdAt: 5 }];

		const { file, transcriptChatId } = startNextChat(board(), EMPTY_KANBAN_CHATS, messages, 20);

		expect(transcriptChatId).not.toBeNull();
		expect(file.activeChatId).not.toBe(transcriptChatId);
		expect(listKanbanChats(board(), file)[1]).toMatchObject({
			id: transcriptChatId,
			title: "What is on the board?",
			hasMessages: true,
			tasks: [],
		});
	});
});

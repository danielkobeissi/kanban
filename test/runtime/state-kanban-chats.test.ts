import { describe, expect, it } from "vitest";
import type { RuntimeBoardCard, RuntimeBoardData } from "../../src/core/api-contract";
import { formatQuotedReply } from "../../src/core/quoted-reply";
import { EARLIER_TASKS_CHAT_ID } from "../../src/core/task-board-mutations";
import {
	activateChat,
	adoptSharedSession,
	assignTasksToChat,
	EMPTY_KANBAN_CHATS,
	findTaskSessionChatId,
	listKanbanChats,
	noteChatMessage,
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

	it("keeps the old shared session for the chat that was current, once", () => {
		const first = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const adopted = adoptSharedSession(first.file);
		const next = startNextChat(first.board, adopted, [], 20).file;

		expect(adoptSharedSession(next)).toBe(next);
		expect(listKanbanChats(first.board, next).map((chat) => chat.sessionChatId)).toEqual([next.activeChatId, null]);
	});

	it("still lists the shared session's chat after leaving it, though nothing was recorded in it", () => {
		const start = adoptSharedSession(startNextChat(board(), EMPTY_KANBAN_CHATS, [], 10, true).file);
		const next = startNextChat(board(), start, [], 20, false).file;
		const other = {
			...next,
			activeChatId: "other",
			chats: [...start.chats, { id: "other", title: "x", createdAt: 30 }],
		};

		const shared = listKanbanChats(board(), other).find((chat) => chat.sessionChatId === null);
		expect(shared?.id).toBe(start.activeChatId);
		expect(shared?.title).toBe("Earlier conversation");
	});

	it("lists a chat whose agent is in use, and switches back to it", () => {
		const first = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const second = startNextChat(first.board, first.file, [], 20).file;
		const secondId = second.activeChatId ?? "";
		const used = noteChatMessage(second, secondId, "Build the login page\nwith tests");
		const third = startNextChat(first.board, used, [], 30).file;

		expect(third.activeChatId).not.toBe(secondId);
		expect(listKanbanChats(first.board, third).map((chat) => chat.title)).toContain("Build the login page");
		expect(activateChat(third, secondId).activeChatId).toBe(secondId);
		expect(activateChat(third, "made-up")).toBe(third);
	});

	it("does not reuse the current chat when its terminal agent may have a conversation", () => {
		const first = startNextChat(board(), { activeChatId: null, chats: [] }, [], 10, true).file;
		const second = startNextChat(board(), first, [], 20, true).file;
		expect(second.activeChatId).not.toBe(first.activeChatId);
		expect(listKanbanChats(board(), second)).toHaveLength(2);
	});

	it("titles a chat after the reply, never after the quote", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const quote = { role: "assistant" as const, text: "quoted" };

		expect(noteChatMessage(file, file.activeChatId, formatQuotedReply("my reply", quote)).chats[0]?.title).toBe(
			"my reply",
		);
		expect(noteChatMessage(file, file.activeChatId, formatQuotedReply("", quote)).chats[0]?.title).toBeNull();
	});

	it("finds the session of the chat a task belongs to, whichever chat is current", () => {
		const file = {
			activeChatId: "b",
			chats: [
				{ id: "shared", title: null, createdAt: 1, sharedSession: true },
				{ id: "a", title: null, createdAt: 2 },
				{ id: "b", title: null, createdAt: 3 },
			],
		};
		const tasks = board(card("in-a", "a"), card("in-shared", "shared"), card("old"), card("gone", "deleted"));

		expect(findTaskSessionChatId(tasks, file, "in-a")).toBe("a");
		// Null names the shared session, which also holds the conversation from before chats existed.
		expect(findTaskSessionChatId(tasks, file, "in-shared")).toBeNull();
		expect(findTaskSessionChatId(tasks, file, "old")).toBeNull();
		expect(findTaskSessionChatId(tasks, file, "gone")).toBeNull();
	});
});

import { describe, expect, it } from "vitest";
import type { RuntimeBoardCard, RuntimeBoardData } from "../../src/core/api-contract";
import { formatQuotedReply } from "../../src/core/quoted-reply";
import {
	EARLIER_TASKS_CHAT_ID,
	KANBAN_CHAT_GROUP_NAME_MAX_LENGTH,
	KANBAN_CHAT_TITLE_MAX_LENGTH,
} from "../../src/core/task-board-mutations";
import {
	activateChat,
	adoptSharedSession,
	assignTasksToChat,
	createChatGroup,
	deleteChat,
	deleteChatGroup,
	EMPTY_KANBAN_CHATS,
	findTaskSessionChatId,
	kanbanChatsFileSchema,
	listKanbanChatGroups,
	listKanbanChats,
	moveChatToGroup,
	noteChatMessage,
	renameChat,
	startNextChat,
	updateChatGroup,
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
		// Its instructions must not enter another chat, and there is no chat of its own left.
		expect(findTaskSessionChatId(tasks, file, "gone")).toBeUndefined();
	});

	it("leaves tasks from before chats without a session once the chat that kept it is deleted", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const tasks = board(card("old"), card("earlier", EARLIER_TASKS_CHAT_ID));
		expect(findTaskSessionChatId(tasks, file, "earlier")).toBeNull();

		const deleted = deleteChat(adoptSharedSession(file), file.activeChatId ?? "", 20);

		expect(findTaskSessionChatId(tasks, deleted, "old")).toBeUndefined();
		expect(findTaskSessionChatId(tasks, deleted, "earlier")).toBeUndefined();
	});

	it("keeps the name the user gave a chat, whatever is said in it later", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const chatId = file.activeChatId ?? "";

		const renamed = renameChat(file, chatId, "  Login \n work  ");
		expect(renamed.chats[0]?.title).toBe("Login work");

		const used = noteChatMessage(renamed, chatId, "Build the login page");
		const messages = [{ role: "user" as const, content: "Build the login page", createdAt: 5 }];
		expect(startNextChat(board(), used, messages, 20).file.chats[0]?.title).toBe("Login work");
	});

	it("cuts a long name, and changes nothing for a blank name or an unknown chat", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const chatId = file.activeChatId ?? "";

		expect(renameChat(file, chatId, "x".repeat(200)).chats[0]?.title).toHaveLength(KANBAN_CHAT_TITLE_MAX_LENGTH);
		expect(renameChat(file, chatId, "   ")).toBe(file);
		expect(renameChat(file, EARLIER_TASKS_CHAT_ID, "Old")).toBe(file);
	});

	it("keeps a named chat in the list, though nothing was said in it yet", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const named = renameChat(file, file.activeChatId ?? "", "Ideas");

		const next = startNextChat(board(), named, [], 20).file;

		expect(listKanbanChats(board(), next).map((chat) => chat.title)).toEqual([null, "Ideas"]);
	});

	it("deletes a past chat and keeps its tasks, under Earlier tasks", () => {
		const first = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const next = startNextChat(first.board, first.file, [], 20).file;

		const deleted = deleteChat(next, first.file.activeChatId ?? "", 30);

		expect(deleted.activeChatId).toBe(next.activeChatId);
		expect(listKanbanChats(first.board, deleted).map((chat) => [chat.id, chat.tasks.map((task) => task.id)])).toEqual(
			[
				[next.activeChatId, []],
				[EARLIER_TASKS_CHAT_ID, ["a"]],
			],
		);
	});

	it("opens a new, empty chat when the current one is deleted", () => {
		const first = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		const second = noteChatMessage(startNextChat(first.board, first.file, [], 20).file, null, "x");

		const deleted = deleteChat(second, second.activeChatId ?? "", 30);

		expect(deleted.chats.map((chat) => chat.id)).toEqual([first.file.activeChatId, deleted.activeChatId]);
		expect(deleted.activeChatId).not.toBe(second.activeChatId);
		expect(deleted.chats.at(-1)?.title).toBeNull();
	});

	it("does not give the old shared session to the chat that replaces its own", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);

		const deleted = deleteChat(file, file.activeChatId ?? "", 20);

		expect(adoptSharedSession(deleted).chats.some((chat) => chat.sharedSession)).toBe(false);
	});

	it("deletes nothing for an unknown chat or the Earlier tasks entry", () => {
		const { file } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
		expect(deleteChat(file, "made-up")).toBe(file);
		expect(deleteChat(file, EARLIER_TASKS_CHAT_ID)).toBe(file);
	});
});

describe("chat groups", () => {
	const { file: oneChat } = assignTasksToChat(board(), board(card("a")), EMPTY_KANBAN_CHATS, 10);
	const chatId = oneChat.activeChatId ?? "";

	function groupIdOf(file: typeof oneChat): string | null | undefined {
		return listKanbanChats(board(), file).find((chat) => chat.id === chatId)?.groupId;
	}

	it("creates a group, with the chat it was made for in it", () => {
		const empty = createChatGroup(oneChat, { name: "  Release\n work ", color: "green" }, 20);
		expect(listKanbanChatGroups(empty)).toEqual([{ id: expect.any(String), name: "Release work", color: "green" }]);
		expect(groupIdOf(empty)).toBeNull();

		const filled = createChatGroup(empty, { name: "Ideas", color: null, chatId }, 30);
		expect(listKanbanChatGroups(filled).map((group) => group.name)).toEqual(["Release work", "Ideas"]);
		expect(groupIdOf(filled)).toBe(listKanbanChatGroups(filled)[1]?.id);
	});

	it("cuts a long name and creates nothing for a blank one", () => {
		const long = createChatGroup(oneChat, { name: "x".repeat(200), color: null });
		expect(listKanbanChatGroups(long)[0]?.name).toHaveLength(KANBAN_CHAT_GROUP_NAME_MAX_LENGTH);
		expect(createChatGroup(oneChat, { name: "  ", color: null })).toBe(oneChat);
	});

	it("moves a chat between groups and out of them", () => {
		let file = createChatGroup(oneChat, { name: "One", color: null, chatId }, 20);
		file = createChatGroup(file, { name: "Two", color: null }, 30);
		const second = listKanbanChatGroups(file)[1]?.id ?? "";

		const moved = moveChatToGroup(file, chatId, second);
		expect(groupIdOf(moved)).toBe(second);
		expect(groupIdOf(moveChatToGroup(moved, chatId, null))).toBeNull();

		expect(moveChatToGroup(moved, chatId, second)).toBe(moved);
		expect(moveChatToGroup(moved, chatId, "made-up")).toBe(moved);
		expect(moveChatToGroup(moved, EARLIER_TASKS_CHAT_ID, second)).toBe(moved);
	});

	it("renames and recolors a group, keeping its chats", () => {
		const file = createChatGroup(oneChat, { name: "One", color: "red", chatId }, 20);
		const groupId = listKanbanChatGroups(file)[0]?.id ?? "";

		const updated = updateChatGroup(file, groupId, { name: "First", color: null });
		expect(listKanbanChatGroups(updated)).toEqual([{ id: groupId, name: "First", color: null }]);
		expect(groupIdOf(updated)).toBe(groupId);

		expect(updateChatGroup(file, groupId, { name: " ", color: null })).toBe(file);
		expect(updateChatGroup(file, "made-up", { name: "First", color: null })).toBe(file);
	});

	it("keeps the chats of a deleted group, ungrouped", () => {
		const file = createChatGroup(oneChat, { name: "One", color: null, chatId }, 20);
		const deleted = deleteChatGroup(file, listKanbanChatGroups(file)[0]?.id ?? "");

		expect(listKanbanChatGroups(deleted)).toEqual([]);
		expect(deleted.chats.map((chat) => chat.id)).toEqual([chatId]);
		expect(groupIdOf(deleted)).toBeNull();
		expect(deleteChatGroup(file, "made-up")).toBe(file);
	});

	it("keeps an unused chat that was put in a group when a new one starts", () => {
		const grouped = createChatGroup(oneChat, { name: "One", color: null, chatId }, 20);

		const next = startNextChat(board(), grouped, [], 30).file;

		expect(next.activeChatId).not.toBe(chatId);
		expect(listKanbanChats(board(), next).map((chat) => chat.id)).toEqual([next.activeChatId, chatId]);
		expect(next.chats.at(-1)?.groupId).toBeUndefined();
	});

	it("reads files from before groups existed, and groups with a color it does not know", () => {
		expect(listKanbanChatGroups(kanbanChatsFileSchema.parse(oneChat))).toEqual([]);

		const file = { ...oneChat, groups: [{ id: "g", name: "One", color: "teal" }] };
		expect(listKanbanChatGroups(kanbanChatsFileSchema.parse(file))).toEqual([{ id: "g", name: "One", color: null }]);
	});
});

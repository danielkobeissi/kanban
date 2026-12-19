// The Kanban Agent conversations of one project, and which one each task belongs to. A task joins the
// chat that is current when it is first saved, whether the agent, the CLI or the board created it.
import { z } from "zod";
import {
	type RuntimeBoardData,
	type RuntimeKanbanChat,
	type RuntimeKanbanChatGroup,
	type RuntimeKanbanChatGroupColor,
	type RuntimeKanbanChatMessage,
	runtimeKanbanChatGroupColorSchema,
} from "../core/api-contract";
import { parseQuotedReply } from "../core/quoted-reply";
import {
	EARLIER_TASKS_CHAT_ID,
	KANBAN_CHAT_GROUP_NAME_MAX_LENGTH,
	KANBAN_CHAT_TITLE_MAX_LENGTH,
} from "../core/task-board-mutations";

export const kanbanChatsFileSchema = z.object({
	activeChatId: z.string().nullable(),
	chats: z.array(
		z.object({
			id: z.string(),
			title: z.string().nullable(),
			createdAt: z.number(),
			/** Its conversation was saved when it was left. */
			hasMessages: z.boolean().optional(),
			/** The agent has been talked to in this chat. */
			hasConversation: z.boolean().optional(),
			/** It keeps the session every chat used before each had its own. */
			sharedSession: z.boolean().optional(),
			groupId: z.string().optional(),
		}),
	),
	groups: z
		.array(
			z.object({
				id: z.string(),
				name: z.string(),
				// An unknown color must not make the whole file, and so every chat, unreadable.
				color: runtimeKanbanChatGroupColorSchema.nullable().catch(null),
			}),
		)
		.optional(),
	sessionsPerChat: z.boolean().optional(),
});
export type KanbanChatsFile = z.infer<typeof kanbanChatsFileSchema>;

export const EMPTY_KANBAN_CHATS: KanbanChatsFile = { activeChatId: null, chats: [] };

function createId(prefix: "chat" | "group", now: number): string {
	return `${prefix}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A name the user typed, on one line. Empty when it is blank. */
function toName(value: string, maxLength: number): string {
	return value.replace(/\s+/g, " ").trim().slice(0, maxLength).trim();
}

function toTitle(value: string | null | undefined): string | null {
	const firstLine = value ? (parseQuotedReply(value).text.trim().split("\n")[0]?.trim() ?? "") : "";
	return firstLine ? firstLine.slice(0, KANBAN_CHAT_TITLE_MAX_LENGTH) : null;
}

/** Makes sure there is a current chat for the board and new tasks to belong to. */
export function ensureActiveChat(file: KanbanChatsFile, now: number = Date.now()): KanbanChatsFile {
	if (file.activeChatId) {
		return file;
	}
	const id = createId("chat", now);
	return { ...file, activeChatId: id, chats: [...file.chats, { id, title: null, createdAt: now }] };
}

/** Once, gives the current chat the single session used before, so its conversation is kept. */
export function adoptSharedSession(file: KanbanChatsFile): KanbanChatsFile {
	if (file.sessionsPerChat || !file.activeChatId) {
		return file;
	}
	return {
		...file,
		sessionsPerChat: true,
		chats: file.chats.map((chat) => (chat.id === file.activeChatId ? { ...chat, sharedSession: true } : chat)),
	};
}

/** Switches to another chat. The one left keeps its session. Unknown ids change nothing. */
export function activateChat(file: KanbanChatsFile, chatId: string): KanbanChatsFile {
	if (file.activeChatId === chatId || !file.chats.some((chat) => chat.id === chatId)) {
		return file;
	}
	return { ...file, activeChatId: chatId };
}

/** Gives a chat the name the user chose, which later messages do not replace. Blank names change nothing. */
export function renameChat(file: KanbanChatsFile, chatId: string, name: string): KanbanChatsFile {
	const title = toName(name, KANBAN_CHAT_TITLE_MAX_LENGTH);
	const target = file.chats.find((chat) => chat.id === chatId);
	if (!target || !title || target.title === title) {
		return file;
	}
	return { ...file, chats: file.chats.map((chat) => (chat === target ? { ...chat, title } : chat)) };
}

/**
 * Forgets a chat. Its tasks stay on the board, listed under "Earlier tasks". Deleting the current
 * chat opens a new, empty one.
 */
export function deleteChat(file: KanbanChatsFile, chatId: string, now: number = Date.now()): KanbanChatsFile {
	if (!file.chats.some((chat) => chat.id === chatId)) {
		return file;
	}
	return ensureActiveChat(
		{
			...file,
			// The chat that replaces this one must not adopt its conversation.
			sessionsPerChat: true,
			activeChatId: file.activeChatId === chatId ? null : file.activeChatId,
			chats: file.chats.filter((chat) => chat.id !== chatId),
		},
		now,
	);
}

export function listKanbanChatGroups(file: KanbanChatsFile): RuntimeKanbanChatGroup[] {
	return file.groups ?? [];
}

/** Puts a chat in a group, or with null in none. Unknown chats and groups change nothing. */
export function moveChatToGroup(file: KanbanChatsFile, chatId: string, groupId: string | null): KanbanChatsFile {
	const target = file.chats.find((chat) => chat.id === chatId);
	const isKnownGroup = groupId === null || listKanbanChatGroups(file).some((group) => group.id === groupId);
	if (!target || !isKnownGroup || (target.groupId ?? null) === groupId) {
		return file;
	}
	return {
		...file,
		chats: file.chats.map((chat) => (chat === target ? { ...chat, groupId: groupId ?? undefined } : chat)),
	};
}

/** Adds a group, with `chatId` in it when given. Blank names change nothing. */
export function createChatGroup(
	file: KanbanChatsFile,
	input: { name: string; color: RuntimeKanbanChatGroupColor | null; chatId?: string },
	now: number = Date.now(),
): KanbanChatsFile {
	const name = toName(input.name, KANBAN_CHAT_GROUP_NAME_MAX_LENGTH);
	if (!name) {
		return file;
	}
	const group = { id: createId("group", now), name, color: input.color };
	const next = { ...file, groups: [...listKanbanChatGroups(file), group] };
	return input.chatId ? moveChatToGroup(next, input.chatId, group.id) : next;
}

/** Renames and recolors a group. Blank names and unknown groups change nothing. */
export function updateChatGroup(
	file: KanbanChatsFile,
	groupId: string,
	input: { name: string; color: RuntimeKanbanChatGroupColor | null },
): KanbanChatsFile {
	const name = toName(input.name, KANBAN_CHAT_GROUP_NAME_MAX_LENGTH);
	const groups = listKanbanChatGroups(file);
	const target = groups.find((group) => group.id === groupId);
	if (!target || !name || (target.name === name && target.color === input.color)) {
		return file;
	}
	return {
		...file,
		groups: groups.map((group) => (group === target ? { ...group, name, color: input.color } : group)),
	};
}

/** Deletes only the group: its chats stay, in no group. */
export function deleteChatGroup(file: KanbanChatsFile, groupId: string): KanbanChatsFile {
	const groups = listKanbanChatGroups(file);
	if (!groups.some((group) => group.id === groupId)) {
		return file;
	}
	return {
		...file,
		groups: groups.filter((group) => group.id !== groupId),
		chats: file.chats.map((chat) => (chat.groupId === groupId ? { ...chat, groupId: undefined } : chat)),
	};
}

/** Records that a chat's agent was talked to, titling it after the first message. Null: the shared session. */
export function noteChatMessage(file: KanbanChatsFile, chatId: string | null, text: string): KanbanChatsFile {
	const target = file.chats.find((chat) => (chatId ? chat.id === chatId : chat.sharedSession));
	const title = target?.title ?? toTitle(text);
	if (!target || (target.hasConversation && target.title === title)) {
		return file;
	}
	return {
		...file,
		chats: file.chats.map((chat) => (chat === target ? { ...chat, title, hasConversation: true } : chat)),
	};
}

/**
 * Gives every new card of `next` a chat: the one it names (the chat viewed on the board), else the
 * active one. A card already on the board keeps its chat, even when the saved copy lacks it.
 */
export function assignTasksToChat(
	previous: RuntimeBoardData,
	next: RuntimeBoardData,
	file: KanbanChatsFile,
	now: number = Date.now(),
): { board: RuntimeBoardData; file: KanbanChatsFile } {
	const previousCards = new Map(previous.columns.flatMap((column) => column.cards).map((card) => [card.id, card]));
	let chats = file;
	const columns = next.columns.map((column) => ({
		...column,
		cards: column.cards.map((card) => {
			const existing = previousCards.get(card.id);
			if (existing) {
				return { ...card, chatId: existing.chatId };
			}
			const named = card.chatId;
			if (named && (named === EARLIER_TASKS_CHAT_ID || chats.chats.some((chat) => chat.id === named))) {
				return card;
			}
			chats = ensureActiveChat(chats, now);
			return { ...card, chatId: chats.activeChatId ?? undefined };
		}),
	}));
	return { board: { ...next, columns }, file: chats };
}

/**
 * The chat in the session id of the agent a task belongs to. Null is the shared session, which holds
 * the conversation from before chats had their own, so tasks from before chats belong to it. Undefined
 * when that chat was deleted.
 */
export function findTaskSessionChatId(
	board: RuntimeBoardData,
	file: KanbanChatsFile,
	taskId: string,
): string | null | undefined {
	const card = board.columns.flatMap((column) => column.cards).find((candidate) => candidate.id === taskId);
	if (card?.chatId && card.chatId !== EARLIER_TASKS_CHAT_ID) {
		const chat = file.chats.find((candidate) => candidate.id === card.chatId);
		return chat?.sharedSession ? null : chat?.id;
	}
	const isSharedSessionDeleted = file.sessionsPerChat === true && !file.chats.some((chat) => chat.sharedSession);
	return isSharedSessionDeleted ? undefined : null;
}

export interface NextChat {
	file: KanbanChatsFile;
	/** The chat to save the conversation being left under; null when there is nothing to save. */
	transcriptChatId: string | null;
}

/**
 * Makes a new chat the current one, naming the one being left after its first message. A current
 * chat with no tasks, conversation, name or group is reused, so "New chat" twice leaves no empty entries.
 * `leftHasConversation`: the caller knows the agent was used, though no messages can be read.
 */
export function startNextChat(
	board: RuntimeBoardData,
	file: KanbanChatsFile,
	messages: readonly RuntimeKanbanChatMessage[],
	now: number = Date.now(),
	leftHasConversation = false,
): NextChat {
	const hasTasks = board.columns.some((column) => column.cards.some((card) => card.chatId === file.activeChatId));
	const hasMessages = messages.length > 0;
	const active = file.chats.find((chat) => chat.id === file.activeChatId);
	const isUsed =
		hasTasks || hasMessages || leftHasConversation || active?.hasConversation || active?.title || active?.groupId;
	if (file.activeChatId && !isUsed) {
		return { file, transcriptChatId: null };
	}
	// A conversation that never created a task has no chat record yet.
	const leftId = file.activeChatId ?? (hasMessages ? createId("chat", now - 1) : null);
	const chats =
		leftId && !file.activeChatId
			? [...file.chats, { id: leftId, title: null, createdAt: messages[0]?.createdAt ?? now }]
			: file.chats;
	const title = toTitle(messages.find((message) => message.role === "user")?.content);
	const id = createId("chat", now);
	return {
		file: {
			...file,
			activeChatId: id,
			chats: [
				...chats.map((chat) =>
					chat.id === leftId
						? {
								...chat,
								title: chat.title ?? title,
								...(hasMessages ? { hasMessages: true } : {}),
								...(leftHasConversation ? { hasConversation: true } : {}),
							}
						: chat,
				),
				{ id, title: null, createdAt: now },
			],
		},
		transcriptChatId: hasMessages ? leftId : null,
	};
}

/** Newest first, with the tasks made before chats existed last. */
export function listKanbanChats(board: RuntimeBoardData, file: KanbanChatsFile): RuntimeKanbanChat[] {
	const cards = board.columns
		.flatMap((column) => column.cards.map((card) => ({ card, columnId: column.id })))
		.sort((left, right) => left.card.createdAt - right.card.createdAt);
	const knownIds = new Set(file.chats.map((chat) => chat.id));
	const groupIds = new Set(listKanbanChatGroups(file).map((group) => group.id));
	const toTasks = (matches: (chatId: string | undefined) => boolean) =>
		cards
			.filter(({ card }) => matches(card.chatId))
			.map(({ card, columnId }) => ({
				id: card.id,
				title: toTitle(card.title ?? card.prompt) ?? card.id,
				columnId,
			}));

	const chats = [...file.chats].reverse().map((chat) => {
		const tasks = toTasks((chatId) => chatId === chat.id);
		return {
			id: chat.id,
			title: chat.title ?? tasks[0]?.title ?? (chat.sharedSession ? "Earlier conversation" : null),
			createdAt: chat.createdAt,
			isActive: chat.id === file.activeChatId,
			hasMessages: chat.hasMessages === true,
			sessionChatId: chat.sharedSession ? null : chat.id,
			hasConversation: chat.hasConversation === true,
			groupId: chat.groupId && groupIds.has(chat.groupId) ? chat.groupId : null,
			tasks,
		};
	});
	const earlier = toTasks((chatId) => !chatId || !knownIds.has(chatId));
	if (earlier.length > 0) {
		chats.push({
			id: EARLIER_TASKS_CHAT_ID,
			title: "Earlier tasks",
			createdAt: 0,
			isActive: false,
			hasMessages: false,
			sessionChatId: null,
			hasConversation: false,
			groupId: null,
			tasks: earlier,
		});
	}
	// The shared session holds the conversation from before chats had their own, which nothing records,
	// so its chat is always listed.
	const sharedChatId = file.chats.find((chat) => chat.sharedSession)?.id;
	return chats.filter(
		(chat) =>
			chat.id === sharedChatId ||
			chat.title ||
			chat.isActive ||
			chat.hasMessages ||
			chat.hasConversation ||
			chat.groupId ||
			chat.tasks.length > 0,
	);
}

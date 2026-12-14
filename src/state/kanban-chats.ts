// The Kanban Agent conversations of one project, and which one each task belongs to. A task joins the
// chat that is current when it is first saved, whether the agent, the CLI or the board created it.
import { z } from "zod";

import type { RuntimeBoardData, RuntimeKanbanChat } from "../core/api-contract";

export const kanbanChatsFileSchema = z.object({
	activeChatId: z.string().nullable(),
	chats: z.array(z.object({ id: z.string(), title: z.string().nullable(), createdAt: z.number() })),
});
export type KanbanChatsFile = z.infer<typeof kanbanChatsFileSchema>;

export const EMPTY_KANBAN_CHATS: KanbanChatsFile = { activeChatId: null, chats: [] };

/** Tasks made before chats existed. */
export const EARLIER_TASKS_CHAT_ID = "earlier";

const MAX_CHAT_TITLE_LENGTH = 80;

function createChatId(now: number): string {
	return `chat-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toTitle(value: string | null | undefined): string | null {
	const firstLine = value?.trim().split("\n")[0]?.trim() ?? "";
	return firstLine ? firstLine.slice(0, MAX_CHAT_TITLE_LENGTH) : null;
}

/**
 * Gives every new card of `next` the active chat, creating one if there is none. A card that was
 * already on the board keeps the chat it had, even when the saved copy no longer carries it.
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
			if (!chats.activeChatId) {
				const id = createChatId(now);
				chats = { activeChatId: id, chats: [...chats.chats, { id, title: null, createdAt: now }] };
			}
			return { ...card, chatId: chats.activeChatId ?? undefined };
		}),
	}));
	return { board: { ...next, columns }, file: chats };
}

/**
 * Makes a new chat the current one, naming the one being left. A current chat without tasks is
 * reused, so pressing "New chat" twice leaves no empty entries.
 */
export function startNextChat(
	board: RuntimeBoardData,
	file: KanbanChatsFile,
	previousTitle: string | null,
	now: number = Date.now(),
): KanbanChatsFile {
	const hasTasks = board.columns.some((column) => column.cards.some((card) => card.chatId === file.activeChatId));
	if (file.activeChatId && !hasTasks) {
		return file;
	}
	const id = createChatId(now);
	const named = file.chats.map((chat) =>
		chat.id === file.activeChatId ? { ...chat, title: chat.title ?? toTitle(previousTitle) } : chat,
	);
	return { activeChatId: id, chats: [...named, { id, title: null, createdAt: now }] };
}

/** Newest first, with the tasks made before chats existed last. */
export function listKanbanChats(board: RuntimeBoardData, file: KanbanChatsFile): RuntimeKanbanChat[] {
	const cards = board.columns
		.flatMap((column) => column.cards.map((card) => ({ card, columnId: column.id })))
		.sort((left, right) => left.card.createdAt - right.card.createdAt);
	const knownIds = new Set(file.chats.map((chat) => chat.id));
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
			title: chat.title ?? tasks[0]?.title ?? null,
			createdAt: chat.createdAt,
			isActive: chat.id === file.activeChatId,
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
			tasks: earlier,
		});
	}
	return chats.filter((chat) => chat.isActive || chat.tasks.length > 0);
}

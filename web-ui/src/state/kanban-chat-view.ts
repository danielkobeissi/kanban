// The board as one Kanban Agent chat sees it. Only the view is narrowed: tasks of other chats stay on
// the real board, so they keep running, linking and saving as before.
import type { DropResult } from "@hello-pangea/dnd";
import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";

import type { BoardCard, BoardData } from "@/types";

export function isCardInChat(card: BoardCard, chatId: string, knownChatIds: ReadonlySet<string>): boolean {
	if (chatId === EARLIER_TASKS_CHAT_ID) {
		return !card.chatId || card.chatId === EARLIER_TASKS_CHAT_ID || !knownChatIds.has(card.chatId);
	}
	return card.chatId === chatId;
}

/** The name an untitled chat takes from its first task, as the runtime names it on the next load. */
export function getTitleFromFirstTask(board: BoardData, chatId: string): string | null {
	const [firstCard] = board.columns
		.flatMap((column) => column.cards)
		.filter((card) => card.chatId === chatId)
		.sort((left, right) => left.createdAt - right.createdAt);
	return firstCard?.title.trim().split("\n")[0]?.trim() || null;
}

export function filterBoard(board: BoardData, taskIds: ReadonlySet<string> | null): BoardData {
	if (!taskIds) {
		return board;
	}
	return {
		columns: board.columns.map((column) => ({
			...column,
			cards: column.cards.filter((card) => taskIds.has(card.id)),
		})),
		dependencies: board.dependencies.filter(
			(dependency) => taskIds.has(dependency.fromTaskId) && taskIds.has(dependency.toTaskId),
		),
	};
}

/** Turns a drag on the narrowed board, whose positions skip hidden cards, into one on the real board. */
export function toBoardDropResult(
	board: BoardData,
	taskIds: ReadonlySet<string> | null,
	result: DropResult,
): DropResult {
	const { source, destination } = result;
	if (!taskIds || !destination) {
		return result;
	}
	const cardsOf = (columnId: string) => board.columns.find((column) => column.id === columnId)?.cards ?? [];
	const sourceIndex = cardsOf(source.droppableId).findIndex((card) => card.id === result.draggableId);
	const others = cardsOf(destination.droppableId).filter((card) => card.id !== result.draggableId);
	const shown = others.filter((card) => taskIds.has(card.id));
	// Land before the card shown at that position, else after the last shown one.
	const next = shown[destination.index];
	const last = shown.at(-1);
	const destinationIndex = next ? others.indexOf(next) : last ? others.indexOf(last) + 1 : others.length;
	return {
		...result,
		source: { ...source, index: sourceIndex < 0 ? source.index : sourceIndex },
		destination: { ...destination, index: destinationIndex },
	};
}

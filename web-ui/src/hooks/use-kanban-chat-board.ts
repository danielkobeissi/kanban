import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";
import { useCallback, useEffect, useMemo, useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeKanbanChat } from "@/runtime/types";
import { useTrpcQuery } from "@/runtime/use-trpc-query";
import { filterBoard, isCardInChat } from "@/state/kanban-chat-view";
import type { BoardData } from "@/types";

export interface KanbanChatBoard {
	chats: RuntimeKanbanChat[];
	viewedChat: RuntimeKanbanChat | null;
	/** The chat the agent panel talks in. */
	activeChat: RuntimeKanbanChat | null;
	isViewingPastChat: boolean;
	/** The tasks the board shows; null shows all of them, while the chats are unknown. */
	visibleTaskIds: ReadonlySet<string> | null;
	visibleBoard: BoardData;
	/** The chat a task created from the board joins. */
	newTaskChatId: string | undefined;
	hiddenTaskCount: number;
	hiddenActiveTaskCount: number;
	/** Null follows the current chat. */
	selectChat: (chatId: string | null) => void;
	refreshChats: () => void;
}

/** Which Kanban Agent chat the board shows. */
export function useKanbanChatBoard({
	workspaceId,
	board,
	chatClearedVersion,
}: {
	workspaceId: string | null;
	board: BoardData;
	/** Changes when an agent chat is cleared, which starts a new chat. */
	chatClearedVersion: number;
}): KanbanChatBoard {
	const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
	const queryFn = useCallback(async () => {
		const response = await getRuntimeTrpcClient(workspaceId ?? "").workspace.getKanbanChats.query();
		return { workspaceId, chats: response.chats };
	}, [workspaceId]);
	const { data, refetch } = useTrpcQuery({ enabled: workspaceId !== null, queryFn, retainDataOnError: true });
	const refreshChats = useCallback(() => void refetch(), [refetch]);

	useEffect(() => {
		setSelectedChatId(null);
	}, [workspaceId]);

	useEffect(() => {
		if (chatClearedVersion > 0) {
			setSelectedChatId(null);
			refreshChats();
		}
	}, [chatClearedVersion, refreshChats]);

	const chats = data && data.workspaceId === workspaceId ? data.chats : null;
	const activeChat = chats?.find((chat) => chat.isActive) ?? null;
	const viewedChat = chats?.find((chat) => chat.id === selectedChatId) ?? activeChat;
	const viewedChatId = viewedChat?.id ?? null;
	const knownChatIds = useMemo(
		() => new Set((chats ?? []).map((chat) => chat.id).filter((id) => id !== EARLIER_TASKS_CHAT_ID)),
		[chats],
	);

	// Picking a chat switches the agent to it. "Earlier tasks" has no agent, only a board.
	const selectChat = useCallback(
		(chatId: string | null) => {
			if (!chatId || chatId === EARLIER_TASKS_CHAT_ID || !workspaceId) {
				setSelectedChatId(chatId);
				return;
			}
			setSelectedChatId(null);
			void getRuntimeTrpcClient(workspaceId)
				.workspace.activateKanbanChat.mutate({ chatId })
				.then(refreshChats)
				.catch((error: unknown) => {
					const message = error instanceof Error ? error.message : String(error);
					showAppToast({ intent: "danger", message: `Could not open the chat: ${message}` });
				});
		},
		[refreshChats, workspaceId],
	);

	const visibleTaskIds = useMemo(() => {
		if (!viewedChatId) {
			return null;
		}
		const cards = board.columns.flatMap((column) => column.cards);
		return new Set(cards.filter((card) => isCardInChat(card, viewedChatId, knownChatIds)).map((card) => card.id));
	}, [board, knownChatIds, viewedChatId]);
	const visibleBoard = useMemo(() => filterBoard(board, visibleTaskIds), [board, visibleTaskIds]);

	const hiddenColumns = board.columns.map((column) => ({
		id: column.id,
		count: visibleTaskIds ? column.cards.filter((card) => !visibleTaskIds.has(card.id)).length : 0,
	}));

	return {
		chats: chats ?? [],
		viewedChat,
		isViewingPastChat: viewedChat !== null && !viewedChat.isActive,
		visibleTaskIds,
		visibleBoard,
		newTaskChatId: viewedChatId ?? undefined,
		hiddenTaskCount: hiddenColumns.reduce((total, column) => total + column.count, 0),
		hiddenActiveTaskCount: hiddenColumns
			.filter((column) => column.id === "in_progress" || column.id === "review")
			.reduce((total, column) => total + column.count, 0),
		activeChat,
		selectChat,
		refreshChats,
	};
}

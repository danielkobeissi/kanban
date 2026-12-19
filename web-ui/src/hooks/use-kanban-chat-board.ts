import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeKanbanChat, RuntimeKanbanChatGroup, RuntimeKanbanChatGroupColor } from "@/runtime/types";
import { useTrpcQuery } from "@/runtime/use-trpc-query";
import { filterBoard, getTitleFromFirstTask, isCardInChat } from "@/state/kanban-chat-view";
import type { BoardData } from "@/types";

export interface KanbanChatBoard {
	chats: RuntimeKanbanChat[];
	groups: RuntimeKanbanChatGroup[];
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
	/** False when it failed, after telling the user. */
	renameChat: (chatId: string, title: string) => Promise<boolean>;
	/** Deleting the current chat opens a new one. False when it failed, after telling the user. */
	deleteChat: (chatId: string) => Promise<boolean>;
	/** Null takes the chat out of its group. False when it failed, after telling the user. */
	moveChat: (chatId: string, groupId: string | null) => Promise<boolean>;
	/** Puts `chatId`, when given, in the new group. False when it failed, after telling the user. */
	createGroup: (name: string, color: RuntimeKanbanChatGroupColor | null, chatId?: string) => Promise<boolean>;
	/** False when it failed, after telling the user. */
	updateGroup: (groupId: string, name: string, color: RuntimeKanbanChatGroupColor | null) => Promise<boolean>;
	/** Keeps the group's chats. False when it failed, after telling the user. */
	deleteGroup: (groupId: string) => Promise<boolean>;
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
	// The chat being switched to: shown as the current one while the runtime saves the choice.
	const [activatingChatId, setActivatingChatId] = useState<string | null>(null);
	const activationIdRef = useRef(0);
	const activationQueueRef = useRef<Promise<void>>(Promise.resolve());
	const queryFn = useCallback(async () => {
		const response = await getRuntimeTrpcClient(workspaceId ?? "").workspace.getKanbanChats.query();
		return { workspaceId, chats: response.chats, groups: response.groups };
	}, [workspaceId]);
	const { data, refetch } = useTrpcQuery({ enabled: workspaceId !== null, queryFn, retainDataOnError: true });
	const refreshChats = useCallback(() => void refetch(), [refetch]);

	const endActivation = useCallback(() => {
		activationIdRef.current += 1;
		setActivatingChatId(null);
	}, []);

	const workspaceIdRef = useRef(workspaceId);
	useEffect(() => {
		workspaceIdRef.current = workspaceId;
		setSelectedChatId(null);
		endActivation();
	}, [endActivation, workspaceId]);

	useEffect(() => {
		if (chatClearedVersion > 0) {
			setSelectedChatId(null);
			endActivation();
			refreshChats();
		}
	}, [chatClearedVersion, endActivation, refreshChats]);

	const history = data && data.workspaceId === workspaceId ? data : null;
	const savedChats = history?.chats ?? null;
	const chats = useMemo(() => {
		const isActivating = savedChats?.some((chat) => chat.id === activatingChatId);
		return savedChats?.map((chat) => ({
			...chat,
			title: chat.title ?? getTitleFromFirstTask(board, chat.id),
			isActive: isActivating ? chat.id === activatingChatId : chat.isActive,
		}));
	}, [activatingChatId, board, savedChats]);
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
			const activationId = activationIdRef.current + 1;
			activationIdRef.current = activationId;
			setSelectedChatId(null);
			setActivatingChatId(chatId);
			// One at a time, so that the chat picked last is the one the runtime ends on.
			activationQueueRef.current = activationQueueRef.current.then(async () => {
				if (activationIdRef.current !== activationId) {
					return;
				}
				try {
					await getRuntimeTrpcClient(workspaceId).workspace.activateKanbanChat.mutate({ chatId });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					showAppToast({ intent: "danger", message: `Could not open the chat: ${message}` });
				}
				if (activationIdRef.current !== activationId) {
					return;
				}
				await refetch();
				if (activationIdRef.current === activationId) {
					setActivatingChatId(null);
				}
			});
		},
		[refetch, workspaceId],
	);

	const saveChange = useCallback(
		async (action: string, request: (projectId: string) => Promise<unknown>) => {
			if (!workspaceId) {
				return false;
			}
			try {
				await request(workspaceId);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				showAppToast({ intent: "danger", message: `Could not ${action}: ${message}` });
				return false;
			}
			// Another project may have been opened meanwhile; its chats are not the ones to reload.
			if (workspaceIdRef.current === workspaceId) {
				await refetch();
			}
			return true;
		},
		[refetch, workspaceId],
	);
	const renameChat = useCallback(
		async (chatId: string, title: string) =>
			await saveChange(
				"rename the chat",
				async (projectId) =>
					await getRuntimeTrpcClient(projectId).workspace.renameKanbanChat.mutate({ chatId, title }),
			),
		[saveChange],
	);
	const deleteChat = useCallback(
		async (chatId: string) =>
			await saveChange(
				"delete the chat",
				async (projectId) => await getRuntimeTrpcClient(projectId).workspace.deleteKanbanChat.mutate({ chatId }),
			),
		[saveChange],
	);

	const moveChat = useCallback(
		async (chatId: string, groupId: string | null) =>
			await saveChange(
				"move the chat",
				async (projectId) =>
					await getRuntimeTrpcClient(projectId).workspace.moveKanbanChat.mutate({ chatId, groupId }),
			),
		[saveChange],
	);
	const createGroup = useCallback(
		async (name: string, color: RuntimeKanbanChatGroupColor | null, chatId?: string) =>
			await saveChange(
				"create the group",
				async (projectId) =>
					await getRuntimeTrpcClient(projectId).workspace.createKanbanChatGroup.mutate({ name, color, chatId }),
			),
		[saveChange],
	);
	const updateGroup = useCallback(
		async (groupId: string, name: string, color: RuntimeKanbanChatGroupColor | null) =>
			await saveChange(
				"save the group",
				async (projectId) =>
					await getRuntimeTrpcClient(projectId).workspace.updateKanbanChatGroup.mutate({ groupId, name, color }),
			),
		[saveChange],
	);
	const deleteGroup = useCallback(
		async (groupId: string) =>
			await saveChange(
				"delete the group",
				async (projectId) =>
					await getRuntimeTrpcClient(projectId).workspace.deleteKanbanChatGroup.mutate({ groupId }),
			),
		[saveChange],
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
		groups: history?.groups ?? [],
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
		renameChat,
		deleteChat,
		moveChat,
		createGroup,
		updateGroup,
		deleteGroup,
	};
}

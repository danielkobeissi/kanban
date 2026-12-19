import { History, MessageSquarePlus } from "lucide-react";
import { useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { KanbanChatHistoryDialog } from "@/components/kanban-chats/kanban-chat-history-dialog";
import { Button } from "@/components/ui/button";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { KanbanChatStates } from "@/state/kanban-chat-states";

export function KanbanChatToolbar({
	workspaceId,
	onNewChat,
	chatBoard,
	chatStates,
}: {
	workspaceId: string;
	/** Clears the agent's conversation and starts a new chat. Null while there is no agent session. */
	onNewChat: (() => Promise<void>) | null;
	chatBoard: KanbanChatBoard;
	chatStates: KanbanChatStates;
}): React.ReactElement {
	const runningElsewhere = Object.entries(chatStates).filter(
		([chatId, state]) => state === "running" && chatId !== chatBoard.activeChat?.id,
	).length;
	// The agent's chat, also while the board shows another one's tasks. Unknown until the chats are loaded.
	const title = chatBoard.activeChat ? (chatBoard.activeChat.title ?? "New chat") : null;
	const [isHistoryOpen, setHistoryOpen] = useState(false);
	const [isStarting, setStarting] = useState(false);

	const handleNewChat = async () => {
		if (!onNewChat) {
			return;
		}
		setStarting(true);
		try {
			await onNewChat();
			chatBoard.selectChat(null);
			chatBoard.refreshChats();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			showAppToast({ intent: "danger", message: `Could not start a new chat: ${message}` });
		} finally {
			setStarting(false);
		}
	};

	return (
		<div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
			{title ? (
				<h2 className="min-w-0 grow basis-56 truncate px-1 text-[13px] font-medium text-text-primary" title={title}>
					{title}
				</h2>
			) : null}
			<Button variant="ghost" size="sm" icon={<History size={14} />} onClick={() => setHistoryOpen(true)}>
				{runningElsewhere > 0 ? `History (${runningElsewhere})` : "History"}
			</Button>
			<Button
				variant="ghost"
				size="sm"
				icon={<MessageSquarePlus size={14} />}
				disabled={!onNewChat || isStarting}
				onClick={() => void handleNewChat()}
			>
				New chat
			</Button>
			<KanbanChatHistoryDialog
				open={isHistoryOpen}
				onOpenChange={setHistoryOpen}
				workspaceId={workspaceId}
				chatBoard={chatBoard}
				chatStates={chatStates}
			/>
		</div>
	);
}

import { History, MessageSquarePlus } from "lucide-react";
import { useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { KanbanChatHistoryDialog } from "@/components/kanban-chats/kanban-chat-history-dialog";
import { Button } from "@/components/ui/button";

export function KanbanChatToolbar({
	workspaceId,
	onNewChat,
	onOpenTask,
}: {
	workspaceId: string;
	/** Clears the agent's conversation and starts a new chat. Null while there is no agent session. */
	onNewChat: (() => Promise<void>) | null;
	onOpenTask: (taskId: string) => void;
}): React.ReactElement {
	const [isHistoryOpen, setHistoryOpen] = useState(false);
	const [isStarting, setStarting] = useState(false);

	const handleNewChat = async () => {
		if (!onNewChat) {
			return;
		}
		setStarting(true);
		try {
			await onNewChat();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			showAppToast({ intent: "danger", message: `Could not start a new chat: ${message}` });
		} finally {
			setStarting(false);
		}
	};

	return (
		<div className="flex shrink-0 items-center justify-end gap-1">
			<Button variant="ghost" size="sm" icon={<History size={14} />} onClick={() => setHistoryOpen(true)}>
				History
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
				onOpenTask={onOpenTask}
			/>
		</div>
	);
}

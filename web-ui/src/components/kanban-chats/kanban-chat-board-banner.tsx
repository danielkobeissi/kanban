import { Button } from "@/components/ui/button";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";

/** Says which chat's tasks the board shows, and that the others are only hidden. */
export function KanbanChatBoardBanner({ chatBoard }: { chatBoard: KanbanChatBoard }): React.ReactElement | null {
	const { viewedChat, isViewingPastChat, hiddenTaskCount, hiddenActiveTaskCount, selectChat } = chatBoard;
	if (!isViewingPastChat && hiddenTaskCount === 0) {
		return null;
	}
	return (
		<div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-1 px-3 py-1 text-xs text-text-secondary">
			<span className="min-w-0 truncate text-text-primary">
				{isViewingPastChat ? (viewedChat?.title ?? "Past chat") : "Current chat"}
			</span>
			{hiddenTaskCount > 0 ? (
				<span className="shrink-0">
					{hiddenTaskCount} {hiddenTaskCount === 1 ? "task" : "tasks"} from other chats hidden
				</span>
			) : null}
			{hiddenActiveTaskCount > 0 ? (
				<span className="shrink-0 text-status-orange">{hiddenActiveTaskCount} in progress or in review</span>
			) : null}
			{isViewingPastChat ? (
				<Button variant="ghost" size="sm" className="ml-auto" onClick={() => selectChat(null)}>
					Back to current chat
				</Button>
			) : null}
		</div>
	);
}

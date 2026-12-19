import { Button } from "@/components/ui/button";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogBody,
	AlertDialogCancel,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/dialog";
import type { RuntimeKanbanChat } from "@/runtime/types";

export function KanbanChatDeleteDialog({
	chat,
	isAgentRunning,
	onCancel,
	onConfirm,
}: {
	/** The chat to confirm deleting; null closes the dialog. */
	chat: RuntimeKanbanChat | null;
	isAgentRunning: boolean;
	onCancel: () => void;
	onConfirm: (chat: RuntimeKanbanChat) => void;
}): React.ReactElement {
	const taskCount = chat?.tasks.length ?? 0;

	return (
		<AlertDialog
			open={chat !== null}
			onOpenChange={(isOpen) => {
				if (!isOpen) onCancel();
			}}
		>
			<AlertDialogHeader>
				<AlertDialogTitle>Delete this chat?</AlertDialogTitle>
			</AlertDialogHeader>
			<AlertDialogBody>
				<AlertDialogDescription className="break-words">
					"{chat?.title ?? "New chat"}" and its conversation will be permanently deleted.
				</AlertDialogDescription>
				{isAgentRunning ? (
					<p className="text-status-orange">Its agent is still working and will be stopped.</p>
				) : null}
				{taskCount > 0 ? (
					<p>
						{taskCount === 1 ? "Its 1 task stays" : `Its ${taskCount} tasks stay`} on the board, under "Earlier
						tasks" in the history.
					</p>
				) : null}
				{chat?.isActive ? <p>A new, empty chat opens in its place.</p> : null}
			</AlertDialogBody>
			<AlertDialogFooter>
				<AlertDialogCancel asChild>
					<Button variant="default">Cancel</Button>
				</AlertDialogCancel>
				<AlertDialogAction asChild>
					<Button
						variant="danger"
						onClick={() => {
							if (chat) onConfirm(chat);
						}}
					>
						Delete chat
					</Button>
				</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialog>
	);
}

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
import type { RuntimeKanbanChatGroup } from "@/runtime/types";

function describeKeptChats(chatCount: number): string {
	if (chatCount === 0) {
		return "It has no chats.";
	}
	return `Its ${chatCount === 1 ? "1 chat is" : `${chatCount} chats are`} kept, outside any group.`;
}

export function KanbanChatGroupDeleteDialog({
	group,
	chatCount,
	onCancel,
	onConfirm,
}: {
	/** The group to confirm deleting; null closes the dialog. */
	group: RuntimeKanbanChatGroup | null;
	chatCount: number;
	onCancel: () => void;
	onConfirm: (group: RuntimeKanbanChatGroup) => void;
}): React.ReactElement {
	return (
		<AlertDialog
			open={group !== null}
			onOpenChange={(isOpen) => {
				if (!isOpen) onCancel();
			}}
		>
			<AlertDialogHeader>
				<AlertDialogTitle>Delete this group?</AlertDialogTitle>
			</AlertDialogHeader>
			<AlertDialogBody>
				<AlertDialogDescription className="break-words">
					"{group?.name}" will be deleted. {describeKeptChats(chatCount)}
				</AlertDialogDescription>
			</AlertDialogBody>
			<AlertDialogFooter>
				<AlertDialogCancel asChild>
					<Button variant="default">Cancel</Button>
				</AlertDialogCancel>
				<AlertDialogAction asChild>
					<Button
						variant="danger"
						onClick={() => {
							if (group) onConfirm(group);
						}}
					>
						Delete group
					</Button>
				</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialog>
	);
}

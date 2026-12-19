import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";
import { BookOpen, Pencil, Trash2 } from "lucide-react";

import { KanbanChatGroupMenu } from "@/components/kanban-chats/kanban-chat-group-menu";
import { KanbanChatStateLabel } from "@/components/kanban-chats/kanban-chat-state-label";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Spinner } from "@/components/ui/spinner";
import type { RuntimeKanbanChat, RuntimeKanbanChatGroup } from "@/runtime/types";
import type { KanbanChatStates } from "@/state/kanban-chat-states";

function describeChat(chat: RuntimeKanbanChat): string {
	const when = chat.isActive
		? "Current chat"
		: chat.createdAt > 0
			? new Date(chat.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
			: "";
	const tasks = `${chat.tasks.length} ${chat.tasks.length === 1 ? "task" : "tasks"}`;
	// Picking it only filters the board, so say so: the agent stays on its chat.
	const scope = chat.id === EARLIER_TASKS_CHAT_ID ? "Board only, the agent stays on the current chat" : "";
	return [when, tasks, scope].filter(Boolean).join(" · ");
}

export function KanbanChatRow({
	chat,
	state,
	groups,
	isViewed,
	isDeleting,
	canDelete,
	onSelect,
	onRead,
	onRename,
	onDelete,
	onMove,
	onCreateGroup,
}: {
	chat: RuntimeKanbanChat;
	state: KanbanChatStates[string] | undefined;
	groups: RuntimeKanbanChatGroup[];
	isViewed: boolean;
	isDeleting: boolean;
	canDelete: boolean;
	onSelect: () => void;
	onRead: () => void;
	onRename: () => void;
	onDelete: () => void;
	onMove: (groupId: string | null) => void;
	/** Makes a new group with this chat in it. */
	onCreateGroup: () => void;
}): React.ReactElement {
	const name = chat.title ?? "New chat";

	return (
		<li className="flex items-center gap-1">
			<button
				type="button"
				className={cn(
					"min-w-0 flex-1 rounded-md px-2 py-1.5 text-left cursor-pointer hover:bg-surface-3",
					isViewed && "bg-surface-2",
				)}
				aria-pressed={isViewed}
				onClick={onSelect}
			>
				<span className="flex items-center gap-2 text-[13px] text-text-primary">
					<span className="min-w-0 truncate">{name}</span>
					<KanbanChatStateLabel state={state} />
				</span>
				<span className="block text-xs text-text-tertiary">{describeChat(chat)}</span>
			</button>
			{chat.hasMessages ? (
				<Button variant="ghost" size="sm" icon={<BookOpen size={14} />} onClick={onRead}>
					Read
				</Button>
			) : null}
			{chat.id === EARLIER_TASKS_CHAT_ID ? null : (
				<>
					<KanbanChatGroupMenu
						chatName={name}
						groups={groups}
						groupId={chat.groupId}
						onMove={onMove}
						onCreateGroup={onCreateGroup}
					/>
					<Button
						variant="ghost"
						size="sm"
						icon={<Pencil size={14} />}
						aria-label={`Rename "${name}"`}
						title="Rename"
						onClick={onRename}
					/>
					<Button
						variant="ghost"
						size="sm"
						icon={isDeleting ? <Spinner size={14} /> : <Trash2 size={14} />}
						aria-label={`Delete "${name}"`}
						title="Delete"
						disabled={!canDelete}
						onClick={onDelete}
					/>
				</>
			)}
		</li>
	);
}

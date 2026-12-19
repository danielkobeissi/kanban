import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronRight, Pencil, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { getKanbanChatGroupColorClassName } from "@/components/kanban-chats/kanban-chat-group-colors";
import { KanbanChatStateLabel } from "@/components/kanban-chats/kanban-chat-state-label";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import type { RuntimeKanbanChat, RuntimeKanbanChatGroup } from "@/runtime/types";
import type { KanbanChatStates } from "@/state/kanban-chat-states";

export function KanbanChatGroupSection({
	group,
	chats,
	chatStates,
	isCollapsed,
	onCollapsedChange,
	onEdit,
	onDelete,
	children,
}: {
	group: RuntimeKanbanChatGroup;
	chats: RuntimeKanbanChat[];
	chatStates: KanbanChatStates;
	isCollapsed: boolean;
	onCollapsedChange: (isCollapsed: boolean) => void;
	onEdit: () => void;
	onDelete: () => void;
	/** The rows of its chats. */
	children: ReactNode;
}): React.ReactElement {
	// A chat that needs the user comes first: it is the one not to miss in a collapsed group.
	const states = chats.map((chat) => chatStates[chat.id]);
	const hiddenState = (["waiting", "running"] as const).find((state) => states.includes(state));

	return (
		<Collapsible.Root
			open={!isCollapsed}
			onOpenChange={(isOpen) => onCollapsedChange(!isOpen)}
			className="flex flex-col gap-1"
		>
			<div className="flex items-center gap-1">
				<Collapsible.Trigger className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-text-primary cursor-pointer hover:bg-surface-3">
					<ChevronRight
						size={14}
						className={cn("shrink-0 text-text-tertiary transition-transform", !isCollapsed && "rotate-90")}
					/>
					<span className={cn("size-2 shrink-0 rounded-full", getKanbanChatGroupColorClassName(group.color))} />
					<span className="min-w-0 truncate">{group.name}</span>
					<span className="shrink-0 text-xs font-normal text-text-tertiary">{chats.length}</span>
					{isCollapsed ? <KanbanChatStateLabel state={hiddenState} /> : null}
				</Collapsible.Trigger>
				<Button
					variant="ghost"
					size="sm"
					icon={<Pencil size={14} />}
					aria-label={`Edit group "${group.name}"`}
					title="Edit group"
					onClick={onEdit}
				/>
				<Button
					variant="ghost"
					size="sm"
					icon={<Trash2 size={14} />}
					aria-label={`Delete group "${group.name}"`}
					title="Delete group"
					onClick={onDelete}
				/>
			</div>
			<Collapsible.Content>
				{chats.length === 0 ? (
					<p className="py-1 pl-8 pr-2 text-xs text-text-tertiary">No chats in this group yet.</p>
				) : (
					<ul className="ml-3.5 flex flex-col gap-1 border-l border-border pl-1.5">{children}</ul>
				)}
			</Collapsible.Content>
		</Collapsible.Root>
	);
}

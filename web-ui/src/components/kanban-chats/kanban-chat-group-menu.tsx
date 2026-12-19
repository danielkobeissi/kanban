import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, FolderInput, FolderMinus, FolderPlus } from "lucide-react";
import { useRef } from "react";

import { getKanbanChatGroupColorClassName } from "@/components/kanban-chats/kanban-chat-group-colors";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import type { RuntimeKanbanChatGroup } from "@/runtime/types";

const ITEM_CLASS_NAME =
	"flex items-center gap-2 rounded-sm px-2 py-1 text-[12px] text-text-primary cursor-pointer outline-none data-[highlighted]:bg-surface-3";

/** Moves a chat to a group, out of its group, or to a new one. */
export function KanbanChatGroupMenu({
	chatName,
	groups,
	groupId,
	onMove,
	onCreateGroup,
}: {
	chatName: string;
	groups: RuntimeKanbanChatGroup[];
	groupId: string | null;
	onMove: (groupId: string | null) => void;
	onCreateGroup: () => void;
}): React.ReactElement {
	const isCreatingRef = useRef(false);

	return (
		<DropdownMenu.Root>
			<DropdownMenu.Trigger asChild>
				<Button
					variant="ghost"
					size="sm"
					icon={<FolderInput size={14} />}
					aria-label={`Move "${chatName}" to a group`}
					title="Move to group"
				/>
			</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					side="bottom"
					align="end"
					sideOffset={4}
					collisionPadding={8}
					className="z-50 max-h-(--radix-dropdown-menu-content-available-height) w-56 overflow-y-auto rounded-md border border-border-bright bg-surface-1 p-1 shadow-lg"
					onCloseAutoFocus={(event) => {
						// Only now, as the open menu would take the focus back from the new group's name field.
						if (isCreatingRef.current) {
							isCreatingRef.current = false;
							event.preventDefault();
							onCreateGroup();
						}
					}}
				>
					{groups.map((group) => (
						<DropdownMenu.CheckboxItem
							key={group.id}
							checked={group.id === groupId}
							className={ITEM_CLASS_NAME}
							onSelect={() => {
								if (group.id !== groupId) onMove(group.id);
							}}
						>
							<span
								className={cn("size-2 shrink-0 rounded-full", getKanbanChatGroupColorClassName(group.color))}
							/>
							<span className="min-w-0 flex-1 truncate">{group.name}</span>
							<DropdownMenu.ItemIndicator>
								<Check size={14} className="text-text-secondary" />
							</DropdownMenu.ItemIndicator>
						</DropdownMenu.CheckboxItem>
					))}
					{groups.length > 0 ? <DropdownMenu.Separator className="my-1 h-px bg-border" /> : null}
					{groupId ? (
						<DropdownMenu.Item className={ITEM_CLASS_NAME} onSelect={() => onMove(null)}>
							<FolderMinus size={14} className="text-text-secondary" />
							Remove from group
						</DropdownMenu.Item>
					) : null}
					<DropdownMenu.Item
						className={ITEM_CLASS_NAME}
						onSelect={() => {
							isCreatingRef.current = true;
						}}
					>
						<FolderPlus size={14} className="text-text-secondary" />
						New group…
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}

import { FolderPlus, MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";

import { KanbanChatDeleteDialog } from "@/components/kanban-chats/kanban-chat-delete-dialog";
import { KanbanChatGroupDeleteDialog } from "@/components/kanban-chats/kanban-chat-group-delete-dialog";
import { KanbanChatGroupForm } from "@/components/kanban-chats/kanban-chat-group-form";
import { KanbanChatGroupSection } from "@/components/kanban-chats/kanban-chat-group-section";
import { KanbanChatRenameForm } from "@/components/kanban-chats/kanban-chat-rename-form";
import { KanbanChatRow } from "@/components/kanban-chats/kanban-chat-row";
import { KanbanChatTranscript } from "@/components/kanban-chats/kanban-chat-transcript";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogHeader } from "@/components/ui/dialog";
import { useCollapsedChatGroups } from "@/hooks/use-collapsed-chat-groups";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat, RuntimeKanbanChatGroup } from "@/runtime/types";
import type { KanbanChatStates } from "@/state/kanban-chat-states";

/** The one thing being named in the history. A new group may be made for a chat. */
type Editing =
	| { kind: "chat"; chatId: string }
	| { kind: "group"; groupId: string }
	| { kind: "new-group"; chat: RuntimeKanbanChat | null };

export function KanbanChatHistoryDialog({
	open,
	onOpenChange,
	workspaceId,
	chatBoard,
	chatStates,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId: string;
	chatBoard: KanbanChatBoard;
	chatStates: KanbanChatStates;
}): React.ReactElement {
	const [readingChat, setReadingChat] = useState<RuntimeKanbanChat | null>(null);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [chatToDelete, setChatToDelete] = useState<RuntimeKanbanChat | null>(null);
	const [deletingChatId, setDeletingChatId] = useState<string | null>(null);
	const [groupToDelete, setGroupToDelete] = useState<RuntimeKanbanChatGroup | null>(null);
	const { collapsedGroupIds, setGroupCollapsed } = useCollapsedChatGroups();
	const { chats, groups, viewedChat, refreshChats } = chatBoard;

	useEffect(() => {
		if (open) {
			setReadingChat(null);
			setEditing(null);
			setChatToDelete(null);
			setGroupToDelete(null);
			refreshChats();
		}
	}, [open, refreshChats]);

	const stopEditing = () => setEditing(null);
	/** Closes the form once its name is saved. */
	const finishEditing = async (save: Promise<boolean>) => {
		const isSaved = await save;
		if (isSaved) {
			stopEditing();
		}
		return isSaved;
	};

	const handleDelete = async (chat: RuntimeKanbanChat) => {
		setDeletingChatId(chat.id);
		await chatBoard.deleteChat(chat.id);
		setDeletingChatId(null);
	};

	const handleDeleteGroup = async (group: RuntimeKanbanChatGroup) => {
		if (await chatBoard.deleteGroup(group.id)) {
			setGroupCollapsed(group.id, false);
		}
	};

	const renderChat = (chat: RuntimeKanbanChat) =>
		editing?.kind === "chat" && editing.chatId === chat.id ? (
			<li key={chat.id} className="flex items-center">
				<KanbanChatRenameForm
					initialName={chat.title ?? ""}
					onSave={(name) => finishEditing(chatBoard.renameChat(chat.id, name))}
					onCancel={stopEditing}
				/>
			</li>
		) : (
			<KanbanChatRow
				key={chat.id}
				chat={chat}
				state={chatStates[chat.id]}
				groups={groups}
				isViewed={chat.id === viewedChat?.id}
				isDeleting={deletingChatId === chat.id}
				canDelete={deletingChatId === null}
				onSelect={() => {
					chatBoard.selectChat(chat.isActive ? null : chat.id);
					onOpenChange(false);
				}}
				onRead={() => setReadingChat(chat)}
				onRename={() => setEditing({ kind: "chat", chatId: chat.id })}
				onDelete={() => setChatToDelete(chat)}
				onMove={(groupId) => void chatBoard.moveChat(chat.id, groupId)}
				onCreateGroup={() => setEditing({ kind: "new-group", chat })}
			/>
		);

	const renderGroup = (group: RuntimeKanbanChatGroup) => {
		if (editing?.kind === "group" && editing.groupId === group.id) {
			return (
				<KanbanChatGroupForm
					key={group.id}
					initialName={group.name}
					initialColor={group.color}
					submitLabel="Save"
					onSave={(name, color) => finishEditing(chatBoard.updateGroup(group.id, name, color))}
					onCancel={stopEditing}
				/>
			);
		}
		const groupChats = chats.filter((chat) => chat.groupId === group.id);
		return (
			<KanbanChatGroupSection
				key={group.id}
				group={group}
				chats={groupChats}
				chatStates={chatStates}
				isCollapsed={collapsedGroupIds.includes(group.id)}
				onCollapsedChange={(isCollapsed) => setGroupCollapsed(group.id, isCollapsed)}
				onEdit={() => setEditing({ kind: "group", groupId: group.id })}
				onDelete={() => setGroupToDelete(group)}
			>
				{groupChats.map(renderChat)}
			</KanbanChatGroupSection>
		);
	};

	const ungroupedChats = chats.filter((chat) => chat.groupId === null);

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			onEscapeKeyDown={(event) => {
				// Escape leaves the name being edited first, then the history.
				if (editing) {
					event.preventDefault();
					stopEditing();
				}
			}}
		>
			<DialogHeader title="Chat history" icon={<MessagesSquare size={16} />}>
				{readingChat || chats.length === 0 ? null : (
					<Button
						variant="ghost"
						size="sm"
						icon={<FolderPlus size={14} />}
						className="ml-auto mr-1"
						onClick={() => setEditing({ kind: "new-group", chat: null })}
					>
						New group
					</Button>
				)}
			</DialogHeader>
			<DialogBody className="p-2">
				{readingChat ? (
					<KanbanChatTranscript workspaceId={workspaceId} chat={readingChat} onBack={() => setReadingChat(null)} />
				) : chats.length === 0 ? (
					<div className="px-3 py-6 text-center text-[13px] text-text-secondary">No chats yet.</div>
				) : (
					<div className="flex flex-col gap-2">
						{editing?.kind === "new-group" ? (
							<KanbanChatGroupForm
								key={editing.chat?.id ?? "empty"}
								hint={editing.chat ? `New group for "${editing.chat.title ?? "New chat"}"` : undefined}
								submitLabel="Create group"
								onSave={(name, color) => finishEditing(chatBoard.createGroup(name, color, editing.chat?.id))}
								onCancel={stopEditing}
							/>
						) : null}
						{groups.map(renderGroup)}
						{ungroupedChats.length > 0 ? (
							<section aria-label={groups.length > 0 ? "Ungrouped" : "Chats"}>
								{groups.length > 0 ? (
									<h3 className="px-2 py-1.5 text-xs font-medium text-text-secondary">Ungrouped</h3>
								) : null}
								<ul className="flex flex-col gap-1">{ungroupedChats.map(renderChat)}</ul>
							</section>
						) : null}
					</div>
				)}
			</DialogBody>
			<KanbanChatDeleteDialog
				chat={chatToDelete}
				isAgentRunning={chatToDelete !== null && chatStates[chatToDelete.id] === "running"}
				onCancel={() => setChatToDelete(null)}
				onConfirm={(chat) => void handleDelete(chat)}
			/>
			<KanbanChatGroupDeleteDialog
				group={groupToDelete}
				chatCount={chats.filter((chat) => chat.groupId === groupToDelete?.id).length}
				onCancel={() => setGroupToDelete(null)}
				onConfirm={(group) => void handleDeleteGroup(group)}
			/>
		</Dialog>
	);
}

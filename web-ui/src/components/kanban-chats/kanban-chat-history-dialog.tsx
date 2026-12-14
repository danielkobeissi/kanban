import { EARLIER_TASKS_CHAT_ID } from "@runtime-task-state";
import { BookOpen, MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";

import { KanbanChatTranscript } from "@/components/kanban-chats/kanban-chat-transcript";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogBody, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat } from "@/runtime/types";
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
	const { chats, viewedChat, selectChat, refreshChats } = chatBoard;

	useEffect(() => {
		if (open) {
			setReadingChat(null);
			refreshChats();
		}
	}, [open, refreshChats]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogHeader title="Chat history" icon={<MessagesSquare size={16} />} />
			<DialogBody className="p-2">
				{readingChat ? (
					<KanbanChatTranscript workspaceId={workspaceId} chat={readingChat} onBack={() => setReadingChat(null)} />
				) : chats.length === 0 ? (
					<div className="px-3 py-6 text-center text-[13px] text-text-secondary">No chats yet.</div>
				) : (
					<ul className="flex flex-col gap-1">
						{chats.map((chat) => (
							<li key={chat.id} className="flex items-center gap-1">
								<button
									type="button"
									className={cn(
										"min-w-0 flex-1 rounded-md px-2 py-1.5 text-left cursor-pointer hover:bg-surface-3",
										chat.id === viewedChat?.id && "bg-surface-2",
									)}
									aria-pressed={chat.id === viewedChat?.id}
									onClick={() => {
										selectChat(chat.isActive ? null : chat.id);
										onOpenChange(false);
									}}
								>
									<span className="flex items-center gap-2 text-[13px] text-text-primary">
										<span className="min-w-0 truncate">{chat.title ?? "New chat"}</span>
										{chatStates[chat.id] === "running" ? (
											<span className="flex shrink-0 items-center gap-1 text-xs text-status-blue">
												<Spinner size={12} /> Working
											</span>
										) : chatStates[chat.id] === "waiting" ? (
											<span className="shrink-0 text-xs text-status-orange">Waiting for you</span>
										) : null}
									</span>
									<span className="block text-xs text-text-tertiary">{describeChat(chat)}</span>
								</button>
								{chat.hasMessages ? (
									<Button
										variant="ghost"
										size="sm"
										icon={<BookOpen size={14} />}
										onClick={() => setReadingChat(chat)}
									>
										Read
									</Button>
								) : null}
							</li>
						))}
					</ul>
				)}
			</DialogBody>
		</Dialog>
	);
}

import { BookOpen, ChevronDown, ChevronRight, MessagesSquare } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { KanbanChatTranscript } from "@/components/kanban-chats/kanban-chat-transcript";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogBody, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeBoardColumnId, RuntimeKanbanChat } from "@/runtime/types";
import { useTrpcQuery } from "@/runtime/use-trpc-query";

const COLUMN_LABELS: Record<RuntimeBoardColumnId, string> = {
	backlog: "Backlog",
	in_progress: "In Progress",
	review: "Review",
	trash: "Done",
};

function formatChatDate(createdAt: number): string {
	return createdAt > 0
		? new Date(createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
		: "";
}

export function KanbanChatHistoryDialog({
	open,
	onOpenChange,
	workspaceId,
	onOpenTask,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId: string;
	onOpenTask: (taskId: string) => void;
}): React.ReactElement {
	// null follows the default: the newest chat that has tasks.
	const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
	const [readingChat, setReadingChat] = useState<RuntimeKanbanChat | null>(null);
	const queryFn = useCallback(
		async () => await getRuntimeTrpcClient(workspaceId).workspace.getKanbanChats.query(),
		[workspaceId],
	);
	const { data, isLoading, isError, refetch } = useTrpcQuery({ enabled: open, queryFn });

	useEffect(() => {
		if (open) {
			setSelectedChatId(null);
			setReadingChat(null);
			void refetch();
		}
	}, [open, refetch]);

	const chats: RuntimeKanbanChat[] = data?.chats ?? [];
	const expandedChatId = selectedChatId ?? chats.find((chat) => chat.tasks.length > 0)?.id ?? null;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogHeader title="Chat history" icon={<MessagesSquare size={16} />} />
			<DialogBody className="p-2">
				{readingChat ? (
					<KanbanChatTranscript workspaceId={workspaceId} chat={readingChat} onBack={() => setReadingChat(null)} />
				) : chats.length === 0 ? (
					<div className="flex justify-center px-3 py-6 text-[13px] text-text-secondary">
						{isLoading ? (
							<Spinner size={18} />
						) : isError ? (
							"Could not load the chats."
						) : (
							"No chats with tasks yet."
						)}
					</div>
				) : (
					<ul className="flex flex-col gap-1">
						{chats.map((chat) => {
							const isExpanded = chat.id === expandedChatId;
							return (
								<li key={chat.id}>
									<button
										type="button"
										className={cn(
											"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left cursor-pointer hover:bg-surface-3",
											isExpanded && "bg-surface-2",
										)}
										aria-expanded={isExpanded}
										onClick={() => setSelectedChatId(isExpanded ? "" : chat.id)}
									>
										{isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
										<span className="min-w-0 flex-1">
											<span className="block truncate text-[13px] text-text-primary">
												{chat.title ?? "New chat"}
											</span>
											<span className="block text-xs text-text-tertiary">
												{[
													chat.isActive ? "Current chat" : formatChatDate(chat.createdAt),
													`${chat.tasks.length} ${chat.tasks.length === 1 ? "task" : "tasks"}`,
												]
													.filter(Boolean)
													.join(" · ")}
											</span>
										</span>
									</button>
									{isExpanded ? (
										<ul className="ml-6 flex flex-col">
											{chat.hasMessages ? (
												<li>
													<Button
														variant="ghost"
														size="sm"
														icon={<BookOpen size={14} />}
														onClick={() => setReadingChat(chat)}
													>
														Read conversation
													</Button>
												</li>
											) : null}
											{chat.tasks.map((task) => (
												<li key={task.id}>
													<button
														type="button"
														className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left cursor-pointer hover:bg-surface-3"
														onClick={() => {
															onOpenChange(false);
															onOpenTask(task.id);
														}}
													>
														<span className="min-w-0 flex-1 truncate text-[13px] text-text-primary">
															{task.title}
														</span>
														<span className="shrink-0 text-xs text-text-secondary">
															{COLUMN_LABELS[task.columnId]}
														</span>
													</button>
												</li>
											))}
										</ul>
									) : null}
								</li>
							);
						})}
					</ul>
				)}
			</DialogBody>
		</Dialog>
	);
}

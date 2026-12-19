import { parseQuotedReply } from "@runtime-quoted-reply";
import { ArrowLeft } from "lucide-react";
import { useCallback } from "react";

import { ChatMessageQuote } from "@/components/detail-panels/chat-message-quote";
import { ClineMarkdownContent } from "@/components/detail-panels/cline-markdown-content";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeKanbanChat } from "@/runtime/types";
import { useTrpcQuery } from "@/runtime/use-trpc-query";

function UserMessageContent({ content }: { content: string }): React.ReactElement {
	const { text, quote } = parseQuotedReply(content);
	return (
		<>
			{quote ? <ChatMessageQuote quote={quote} className={text ? "mb-2" : undefined} /> : null}
			{text}
		</>
	);
}

/** A past conversation, read-only. */
export function KanbanChatTranscript({
	workspaceId,
	chat,
	onBack,
}: {
	workspaceId: string;
	chat: RuntimeKanbanChat;
	onBack: () => void;
}): React.ReactElement {
	const queryFn = useCallback(
		async () => await getRuntimeTrpcClient(workspaceId).workspace.getKanbanChatMessages.query({ chatId: chat.id }),
		[chat.id, workspaceId],
	);
	const { data, isError } = useTrpcQuery({ enabled: true, queryFn });

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<Button variant="ghost" size="sm" icon={<ArrowLeft size={14} />} onClick={onBack}>
					Back
				</Button>
				<span className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-primary">{chat.title}</span>
			</div>
			{data ? (
				data.messages.map((message, index) => (
					<div
						key={`${message.createdAt}-${index}`}
						className={
							message.role === "user"
								? "ml-8 whitespace-pre-wrap rounded-md bg-surface-3 px-3 py-2 text-[13px] text-text-primary"
								: "px-1 text-[13px] text-text-primary"
						}
					>
						{message.role === "user" ? (
							<UserMessageContent content={message.content} />
						) : (
							<ClineMarkdownContent content={message.content} />
						)}
					</div>
				))
			) : (
				<div className="flex justify-center py-6 text-[13px] text-text-secondary">
					{isError ? "Could not load the conversation." : <Spinner size={18} />}
				</div>
			)}
		</div>
	);
}

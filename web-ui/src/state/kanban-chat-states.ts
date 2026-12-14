import { parseHomeAgentSessionId } from "@runtime-home-agent-session";

import type { RuntimeKanbanChat, RuntimeTaskSessionSummary } from "@/runtime/types";

/** What the agent of each chat is doing; chats that are idle are left out. */
export type KanbanChatStates = Record<string, "running" | "waiting">;

export function getKanbanChatStates(
	chats: readonly RuntimeKanbanChat[],
	summaries: Record<string, RuntimeTaskSessionSummary>,
	workspaceId: string | null,
): KanbanChatStates {
	const states: KanbanChatStates = {};
	for (const summary of Object.values(summaries)) {
		const session = parseHomeAgentSessionId(summary.taskId);
		if (!session || session.workspaceId !== workspaceId) {
			continue;
		}
		const chat = chats.find((candidate) => candidate.sessionChatId === session.chatId);
		if (!chat) {
			continue;
		}
		if (summary.state === "running") {
			states[chat.id] = "running";
		} else if (summary.state === "awaiting_review" && !states[chat.id]) {
			states[chat.id] = "waiting";
		}
	}
	return states;
}

// What History keeps of a Kanban Agent conversation: what the user and the agent said, without
// reasoning, tool output or status lines.
import type { RuntimeKanbanChatMessage } from "../core/api-contract";
import type { ClineTaskMessage } from "./cline-session-state";

export function toKanbanChatMessages(messages: readonly ClineTaskMessage[]): RuntimeKanbanChatMessage[] {
	return messages.flatMap((message) => {
		const { role, content, createdAt } = message;
		return (role === "user" || role === "assistant") && content.trim() ? [{ role, content, createdAt }] : [];
	});
}

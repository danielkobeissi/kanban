// Turns a card's chat into short lines the Kanban Agent can read to see what the card is doing.
import type { RuntimeTaskChatMessage } from "../core/api-contract";
import { sanitizeAgentMessageText } from "./agent-message-envelope";

export const DEFAULT_TASK_ACTIVITY_LIMIT = 40;
const MAX_ACTIVITY_LINE_LENGTH = 1_500;

const SHOWN_ROLES: ReadonlySet<RuntimeTaskChatMessage["role"]> = new Set(["user", "assistant", "tool", "system"]);

function shorten(text: string): string {
	const clean = sanitizeAgentMessageText(text).trim();
	return clean.length > MAX_ACTIVITY_LINE_LENGTH ? `${clean.slice(0, MAX_ACTIVITY_LINE_LENGTH).trimEnd()} […]` : clean;
}

export function formatChatActivityLines(messages: readonly RuntimeTaskChatMessage[], limit: number): string[] {
	return messages
		.filter((message) => SHOWN_ROLES.has(message.role) && message.content.trim().length > 0)
		.slice(-limit)
		.map((message) => {
			const label =
				message.role === "tool" && message.meta?.toolName ? `tool ${message.meta.toolName}` : message.role;
			return `${label}: ${shorten(message.content)}`;
		});
}

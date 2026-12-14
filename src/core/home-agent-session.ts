import type { RuntimeAgentId } from "./api-contract";

// The home sidebar agent panel is not backed by a real task card.
// We mint a synthetic home agent session id so the existing task-scoped
// runtime APIs can manage its chat and terminal lifecycle without creating
// a worktree-backed task. Home sidebar sessions should use a stable synthetic
// task id so refreshes and session reloads can reconnect to the same chat.
const HOME_AGENT_SESSION_NAMESPACE = "__home_agent__";

export const HOME_AGENT_SESSION_PREFIX = `${HOME_AGENT_SESSION_NAMESPACE}:`;

/**
 * Each Kanban Agent chat has its own session, so switching chats leaves the others running. Without
 * `chatId`, this is the one session of the chat that was current before chats had their own.
 * The agent id stays last.
 */
export function createHomeAgentSessionId(workspaceId: string, agentId: RuntimeAgentId, chatId?: string): string {
	const chatSegment = chatId ? `${chatId}:` : "";
	return `${HOME_AGENT_SESSION_PREFIX}${workspaceId}:${chatSegment}${agentId}`;
}

export function parseHomeAgentSessionId(
	sessionId: string,
): { workspaceId: string; chatId: string | null; agentId: string } | null {
	if (!isHomeAgentSessionId(sessionId)) {
		return null;
	}
	const parts = sessionId.slice(HOME_AGENT_SESSION_PREFIX.length).split(":");
	const workspaceId = parts.at(0);
	const agentId = parts.at(-1);
	if (parts.length < 2 || parts.length > 3 || !workspaceId || !agentId) {
		return null;
	}
	return { workspaceId, chatId: parts.length === 3 ? (parts[1] ?? null) : null, agentId };
}

export function isHomeAgentSessionId(sessionId: string): boolean {
	return sessionId.startsWith(HOME_AGENT_SESSION_PREFIX);
}

export function isHomeAgentSessionIdForWorkspace(sessionId: string, workspaceId: string): boolean {
	return sessionId.startsWith(`${HOME_AGENT_SESSION_PREFIX}${workspaceId}:`);
}

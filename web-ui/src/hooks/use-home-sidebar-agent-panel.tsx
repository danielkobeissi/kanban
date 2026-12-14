// Composes the sidebar agent surface for the current workspace.
// It decides whether the synthetic home session should render native Cline
// chat or a terminal panel and wires that surface to shared runtime actions.
import type { ReactElement } from "react";
import { useCallback, useMemo, useState } from "react";

import { AgentTerminalPanel } from "@/components/detail-panels/agent-terminal-panel";
import { ClineAgentChatPanel } from "@/components/detail-panels/cline-agent-chat-panel";
import { KanbanChatToolbar } from "@/components/kanban-chats/kanban-chat-toolbar";
import { Spinner } from "@/components/ui/spinner";
import { createIdleTaskSession } from "@/hooks/app-utils";
import { selectNewestTaskSessionSummary } from "@/hooks/home-sidebar-agent-panel-session-summary";
import { useClineChatRuntimeActions } from "@/hooks/use-cline-chat-runtime-actions";
import { useHomeAgentSession } from "@/hooks/use-home-agent-session";
import { useIsMobile } from "@/hooks/use-is-mobile";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import { selectLatestTaskChatMessageForTask } from "@/runtime/native-agent";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type {
	RuntimeConfigResponse,
	RuntimeGitRepositoryInfo,
	RuntimeStateStreamTaskChatMessage,
	RuntimeTaskChatMessage,
	RuntimeTaskSessionSummary,
} from "@/runtime/types";
import { getKanbanChatStates } from "@/state/kanban-chat-states";
import { useTerminalThemeColors } from "@/terminal/theme-colors";

interface UseHomeSidebarAgentPanelInput {
	currentProjectId: string | null;
	hasNoProjects: boolean;
	runtimeProjectConfig: RuntimeConfigResponse | null;
	clineSessionContextVersion: number;
	taskSessions: Record<string, RuntimeTaskSessionSummary>;
	workspaceGit: RuntimeGitRepositoryInfo | null;
	latestTaskChatMessage: RuntimeStateStreamTaskChatMessage | null;
	taskChatMessagesByTaskId: Record<string, RuntimeTaskChatMessage[]>;
	chatBoard: KanbanChatBoard;
}

export function useHomeSidebarAgentPanel({
	currentProjectId,
	hasNoProjects,
	runtimeProjectConfig,
	clineSessionContextVersion,
	taskSessions,
	workspaceGit,
	latestTaskChatMessage,
	taskChatMessagesByTaskId,
	chatBoard,
}: UseHomeSidebarAgentPanelInput): ReactElement | null {
	const isMobile = useIsMobile();
	const terminalThemeColors = useTerminalThemeColors();
	const [sessionSummaries, setSessionSummaries] = useState<Record<string, RuntimeTaskSessionSummary>>({});
	const upsertSessionSummary = useCallback((summary: RuntimeTaskSessionSummary) => {
		setSessionSummaries((currentSessions) => {
			const previousSummary = currentSessions[summary.taskId] ?? null;
			const newestSummary = selectNewestTaskSessionSummary(previousSummary, summary);
			if (newestSummary !== summary) {
				return currentSessions;
			}
			return {
				...currentSessions,
				[summary.taskId]: newestSummary,
			};
		});
	}, []);
	const effectiveSessionSummaries = useMemo(() => {
		const mergedSessionSummaries = { ...taskSessions };
		for (const [taskId, summary] of Object.entries(sessionSummaries)) {
			const newestSummary = selectNewestTaskSessionSummary(mergedSessionSummaries[taskId] ?? null, summary);
			if (newestSummary) {
				mergedSessionSummaries[taskId] = newestSummary;
			}
		}
		return mergedSessionSummaries;
	}, [sessionSummaries, taskSessions]);
	const { panelMode, taskId } = useHomeAgentSession({
		currentProjectId,
		chat: chatBoard.activeChat,
		runtimeProjectConfig,
		workspaceGit,
		clineSessionContextVersion,
		sessionSummaries: effectiveSessionSummaries,
		setSessionSummaries,
		upsertSessionSummary,
	});
	const { sendTaskChatMessage, loadTaskChatMessages, cancelTaskChatTurn } = useClineChatRuntimeActions({
		currentProjectId,
		onSessionSummary: upsertSessionSummary,
	});

	const selectedAgentLabel = useMemo(() => {
		if (!runtimeProjectConfig) {
			return "selected agent";
		}
		return (
			runtimeProjectConfig.agents.find((agent) => agent.id === runtimeProjectConfig.selectedAgentId)?.label ??
			"selected agent"
		);
	}, [runtimeProjectConfig]);

	const homeAgentPanelSummary = taskId ? (effectiveSessionSummaries[taskId] ?? null) : null;
	const homeTaskChatMessages = taskId ? (taskChatMessagesByTaskId[taskId] ?? null) : null;
	const latestHomeTaskChatMessage = selectLatestTaskChatMessageForTask(taskId, latestTaskChatMessage);

	const handleSendHomeClineChatMessage = useCallback(
		async (messageTaskId: string, text: string, options?: { mode?: "act" | "plan" }) => {
			const result = await sendTaskChatMessage(messageTaskId, text, options);
			if (result.ok) {
				// The chat's first message titles it in History.
				chatBoard.refreshChats();
			}
			return result;
		},
		[chatBoard.refreshChats, sendTaskChatMessage],
	);

	const handleLoadHomeClineChatMessages = useCallback(
		async (messageTaskId: string) => await loadTaskChatMessages(messageTaskId),
		[loadTaskChatMessages],
	);

	const handleCancelHomeClineChatTurn = useCallback(
		async (messageTaskId: string) => await cancelTaskChatTurn(messageTaskId),
		[cancelTaskChatTurn],
	);

	// A new chat gets its own session; the one left keeps running.
	const handleNewChat = useCallback(async () => {
		if (!currentProjectId) {
			return;
		}
		await getRuntimeTrpcClient(currentProjectId).workspace.startKanbanChat.mutate({
			keepCurrent: panelMode === "terminal",
		});
	}, [currentProjectId, panelMode]);
	const chatStates = useMemo(
		() => getKanbanChatStates(chatBoard.chats, effectiveSessionSummaries, currentProjectId),
		[chatBoard.chats, currentProjectId, effectiveSessionSummaries],
	);

	if (hasNoProjects || !currentProjectId) {
		return null;
	}

	if (!runtimeProjectConfig) {
		return (
			<div className="flex w-full items-center justify-center rounded-md border border-border bg-surface-2 px-3 py-6">
				<Spinner size={20} />
			</div>
		);
	}

	// The Kanban Agent's surface, with its chat history and "New chat" above it.
	const withChatToolbar = (panel: ReactElement) => (
		<div className="flex min-h-0 w-full flex-1 flex-col gap-1">
			<KanbanChatToolbar
				workspaceId={currentProjectId}
				onNewChat={handleNewChat}
				chatBoard={chatBoard}
				chatStates={chatStates}
			/>
			{panel}
		</div>
	);

	if (panelMode === "chat" && taskId) {
		return withChatToolbar(
			<ClineAgentChatPanel
				key={taskId}
				taskId={taskId}
				summary={homeAgentPanelSummary ?? createIdleTaskSession(taskId)}
				defaultMode="act"
				showComposerModeToggle={false}
				workspaceId={currentProjectId}
				runtimeConfig={runtimeProjectConfig}
				onSendMessage={handleSendHomeClineChatMessage}
				onCancelTurn={handleCancelHomeClineChatTurn}
				onLoadMessages={handleLoadHomeClineChatMessages}
				incomingMessage={latestHomeTaskChatMessage}
				incomingMessages={homeTaskChatMessages}
				composerPlaceholder="Ask Cline to add, edit, start, or link tasks"
			/>,
		);
	}

	if (panelMode === "terminal" && taskId) {
		return withChatToolbar(
			<AgentTerminalPanel
				key={taskId}
				taskId={taskId}
				workspaceId={currentProjectId}
				summary={homeAgentPanelSummary}
				onSummary={upsertSessionSummary}
				showSessionToolbar={false}
				autoFocus={!isMobile}
				panelBackgroundColor="var(--color-surface-1)"
				terminalBackgroundColor={terminalThemeColors.surfaceRaised}
				cursorColor={terminalThemeColors.textPrimary}
			/>,
		);
	}

	if (runtimeProjectConfig.selectedAgentId !== "cline") {
		return (
			<div className="flex w-full items-center justify-center rounded-md border border-border bg-surface-2 px-3 text-center text-sm text-text-secondary">
				No runnable {selectedAgentLabel} command is configured. Open Settings, install the CLI, and select it.
			</div>
		);
	}

	return (
		<div className="flex w-full items-center justify-center rounded-md border border-border bg-surface-2 px-3 text-center text-sm text-text-secondary">
			Select a Cline provider in Settings to start a home chat session.
		</div>
	);
}

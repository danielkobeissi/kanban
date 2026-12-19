// Watches in-progress tasks for agents that stopped or went quiet.
//
// - Works out which in-progress tasks are stale (rules in task-session-staleness).
// - Tells the Kanban Agent (home sidebar session) once per stall, so it can restart them.
// - Restarts a task on request: a fresh agent session in the same worktree.
//
// Only tasks seen healthy in this browser session are reported, so loading the board
// does not flood the Kanban Agent with tasks that were already stuck.
import { isHomeAgentSessionIdForWorkspace } from "@runtime-home-agent-session";
import {
	describeTaskSessionStaleReason,
	getInProgressTaskStaleReason,
	getTaskSessionLastActivityAt,
	type TaskSessionStaleReason,
} from "@runtime-task-session-staleness";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { sendTaskAgentPrompt, type TaskAgentPromptTransport } from "@/hooks/send-task-agent-prompt";
import { isNativeClineAgentSelected } from "@/runtime/native-agent";
import type { RuntimeAgentId, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardCard, BoardData } from "@/types";
import { useInterval } from "@/utils/react-use";

const STALE_CHECK_INTERVAL_MS = 30_000;

export const STALE_TASK_NOTIFICATION_PREFIX = "[Kanban] Task stopped or stuck";

interface StaleTaskNotice {
	taskId: string;
	title: string;
	reason: TaskSessionStaleReason;
}

export function buildStaleTaskNotification(notices: StaleTaskNotice[]): string {
	const lines = notices.map(
		(notice) => `- ${notice.taskId} "${notice.title}": ${describeTaskSessionStaleReason(notice.reason)}.`,
	);
	return [
		`${STALE_TASK_NOTIFICATION_PREFIX}:`,
		...lines,
		"Check with `task list`. If a task is still marked stale, restart it with `task restart --task-id <id>`.",
	].join("\n");
}

export function findHomeAgentSession(
	sessions: Record<string, RuntimeTaskSessionSummary>,
	workspaceId: string,
): RuntimeTaskSessionSummary | null {
	let newest: RuntimeTaskSessionSummary | null = null;
	for (const [taskId, summary] of Object.entries(sessions)) {
		if (!isHomeAgentSessionIdForWorkspace(taskId, workspaceId)) {
			continue;
		}
		if (!newest || summary.updatedAt > newest.updatedAt) {
			newest = summary;
		}
	}
	return newest;
}

function getStallKey(reason: TaskSessionStaleReason, summary: RuntimeTaskSessionSummary | undefined): string {
	return `${reason}:${summary ? getTaskSessionLastActivityAt(summary) : 0}`;
}

interface UseStaleTaskMonitorInput extends TaskAgentPromptTransport {
	currentProjectId: string | null;
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	selectedAgentId: RuntimeAgentId | null;
	startTaskSession: (task: BoardCard, options?: { restart?: boolean }) => Promise<{ ok: boolean; message?: string }>;
	/** False when another open window is the one that notifies the Kanban Agent. */
	isAutomationLeader?: boolean;
	/** The server's orchestrator looks after blocked tasks, so the Kanban Agent is not told twice. */
	isOrchestratorEnabled?: boolean;
}

export interface UseStaleTaskMonitorResult {
	staleReasonByTaskId: Record<string, TaskSessionStaleReason>;
	restartingTaskIds: ReadonlySet<string>;
	restartTask: (taskId: string) => void;
}

export function useStaleTaskMonitor({
	currentProjectId,
	board,
	sessions,
	selectedAgentId,
	startTaskSession,
	sendTaskSessionInput,
	sendTaskChatMessage,
	isAutomationLeader = true,
	isOrchestratorEnabled = false,
}: UseStaleTaskMonitorInput): UseStaleTaskMonitorResult {
	const [now, setNow] = useState(() => Date.now());
	const [restartingTaskIds, setRestartingTaskIds] = useState<ReadonlySet<string>>(() => new Set());
	const healthyTaskIdsRef = useRef(new Set<string>());
	const notifiedStallKeyByTaskIdRef = useRef(new Map<string, string>());

	useInterval(() => setNow(Date.now()), STALE_CHECK_INTERVAL_MS);

	useEffect(() => {
		healthyTaskIdsRef.current = new Set();
		notifiedStallKeyByTaskIdRef.current = new Map();
	}, [currentProjectId]);

	const inProgressCards = useMemo(
		() => board.columns.find((column) => column.id === "in_progress")?.cards ?? [],
		[board],
	);

	const staleReasonByTaskId = useMemo(() => {
		const reasons: Record<string, TaskSessionStaleReason> = {};
		for (const card of inProgressCards) {
			if (restartingTaskIds.has(card.id)) {
				continue;
			}
			const reason = getInProgressTaskStaleReason({
				summary: sessions[card.id],
				cardUpdatedAt: card.updatedAt,
				now,
			});
			if (reason) {
				reasons[card.id] = reason;
			}
		}
		return reasons;
	}, [inProgressCards, now, restartingTaskIds, sessions]);

	useEffect(() => {
		if (!currentProjectId || !isAutomationLeader || isOrchestratorEnabled) {
			return;
		}
		const notices: StaleTaskNotice[] = [];
		for (const card of inProgressCards) {
			const reason = staleReasonByTaskId[card.id];
			if (!reason) {
				if (sessions[card.id]) {
					healthyTaskIdsRef.current.add(card.id);
				}
				notifiedStallKeyByTaskIdRef.current.delete(card.id);
				continue;
			}
			if (!healthyTaskIdsRef.current.has(card.id)) {
				continue;
			}
			const stallKey = getStallKey(reason, sessions[card.id]);
			if (notifiedStallKeyByTaskIdRef.current.get(card.id) === stallKey) {
				continue;
			}
			notifiedStallKeyByTaskIdRef.current.set(card.id, stallKey);
			notices.push({ taskId: card.id, title: card.title, reason });
		}
		if (notices.length === 0) {
			return;
		}
		const homeAgentSession = findHomeAgentSession(sessions, currentProjectId);
		if (!homeAgentSession || homeAgentSession.state === "failed") {
			return;
		}
		void sendTaskAgentPrompt(
			{ sendTaskSessionInput, sendTaskChatMessage },
			{
				taskId: homeAgentSession.taskId,
				prompt: buildStaleTaskNotification(notices),
				useClineChat: isNativeClineAgentSelected(homeAgentSession.agentId ?? selectedAgentId),
			},
		).then((result) => {
			if (!result.ok) {
				console.warn(
					`[stale-task-monitor] Could not notify the Kanban Agent: ${result.message ?? "unknown error"}`,
				);
			}
		});
	}, [
		currentProjectId,
		inProgressCards,
		isAutomationLeader,
		isOrchestratorEnabled,
		selectedAgentId,
		sendTaskChatMessage,
		sendTaskSessionInput,
		sessions,
		staleReasonByTaskId,
	]);

	const restartTask = useCallback(
		(taskId: string) => {
			const card = inProgressCards.find((candidate) => candidate.id === taskId);
			if (!card || restartingTaskIds.has(taskId)) {
				return;
			}
			setRestartingTaskIds((current) => new Set(current).add(taskId));
			void startTaskSession(card, { restart: true })
				.then((result) => {
					if (!result.ok) {
						showAppToast({
							intent: "danger",
							message: `Could not restart "${card.title}": ${result.message ?? "unknown error"}`,
							timeout: 7000,
						});
						return;
					}
					showAppToast({ intent: "success", message: `Restarted "${card.title}".`, timeout: 4000 });
				})
				.finally(() => {
					setRestartingTaskIds((current) => {
						const next = new Set(current);
						next.delete(taskId);
						return next;
					});
				});
		},
		[inProgressCards, restartingTaskIds, startTaskSession],
	);

	return useMemo(
		() => ({ staleReasonByTaskId, restartingTaskIds, restartTask }),
		[restartTask, restartingTaskIds, staleReasonByTaskId],
	);
}

// Runs the reviewer agent on every task that reaches Review, while the reviewer is enabled.
//
// Tasks with auto commit / auto PR: useReviewAutoActions asks to run the git action, and this gate
// reviews the diff first. Tasks without it: the gate reviews them as soon as their agent stops in
// Review. Either way:
//   - approve            → auto tasks run their git action and move to done; manual tasks stay in
//                          Review for the user, with the approval shown.
//   - changes requested  → the feedback goes back to the task agent, which moves the card back to
//                          In Progress; the next time it reaches Review it is reviewed again.
//   - rounds exhausted   → the reviewer stops for that task and the user decides.
import { useCallback, useEffect, useRef } from "react";

import { showAppToast } from "@/components/app-toaster";
import type { TaskGitAction } from "@/git-actions/build-task-git-action-prompt";
import { getReviewerRounds, setReviewerRounds } from "@/hooks/reviewer-rounds-storage";
import { sendTaskAgentPrompt, type TaskAgentPromptTransport } from "@/hooks/send-task-agent-prompt";
import { isNativeClineAgentSelected } from "@/runtime/native-agent";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeConfigResponse, RuntimeTaskSessionSummary } from "@/runtime/types";
import { findCardSelection } from "@/state/board-state";
import type { BoardData } from "@/types";

const REVIEW_TOAST_KEY_PREFIX = "task-reviewer-";

export function buildReviewerFeedbackPrompt(input: { feedback: string; round: number; maxRounds: number }): string {
	const feedback =
		input.feedback.trim() || "The reviewer requested changes but gave no details. Re-check the task requirements.";
	return `A reviewer agent checked your changes (review round ${input.round} of ${input.maxRounds}) and requested changes before this task can be considered done.

Address every point below, then finish as before. Do not commit or open a PR yourself unless the task asks for it.

<review_feedback>
${feedback}
</review_feedback>`;
}

interface UseTaskReviewerGateInput extends TaskAgentPromptTransport {
	currentProjectId: string | null;
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	runtimeProjectConfig: RuntimeConfigResponse | null;
	runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
}

export function useTaskReviewerGate({
	currentProjectId,
	board,
	sessions,
	runtimeProjectConfig,
	runAutoReviewGitAction,
	sendTaskSessionInput,
	sendTaskChatMessage,
}: UseTaskReviewerGateInput): (taskId: string, action: TaskGitAction) => Promise<boolean> {
	const boardRef = useRef(board);
	const reviewInFlightTaskIdsRef = useRef(new Set<string>());
	// Feedback was sent; wait for the agent to start running again before reviewing anew.
	const awaitingAgentTaskIdsRef = useRef(new Set<string>());
	const pausedTaskIdsRef = useRef(new Set<string>());
	// Last agent stop already reviewed per manual task, so one stop gets one review.
	const reviewedStopByTaskIdRef = useRef<Record<string, string>>({});

	useEffect(() => {
		boardRef.current = board;
	}, [board]);

	useEffect(() => {
		reviewInFlightTaskIdsRef.current.clear();
		awaitingAgentTaskIdsRef.current.clear();
		pausedTaskIdsRef.current.clear();
		reviewedStopByTaskIdRef.current = {};
	}, [currentProjectId]);

	useEffect(() => {
		for (const summary of Object.values(sessions)) {
			if (summary.state !== "running") {
				continue;
			}
			awaitingAgentTaskIdsRef.current.delete(summary.taskId);
			// The user sent the paused task back to work themselves: give it fresh review rounds.
			if (pausedTaskIdsRef.current.delete(summary.taskId) && currentProjectId) {
				setReviewerRounds(currentProjectId, summary.taskId, 0);
			}
		}
	}, [currentProjectId, sessions]);

	const reviewer = runtimeProjectConfig?.workflowAgents.reviewer ?? null;
	const useClineChat = isNativeClineAgentSelected(runtimeProjectConfig?.selectedAgentId ?? null);

	// Reviews one task. `onApprove` runs after an approval (the auto commit/PR); without it the task
	// stays in Review. Returns what onApprove returned, or false.
	const runReview = useCallback(
		async (taskId: string, onApprove: (() => Promise<boolean>) | null): Promise<boolean> => {
			if (!reviewer?.enabled || !currentProjectId) {
				return false;
			}
			if (
				reviewInFlightTaskIdsRef.current.has(taskId) ||
				awaitingAgentTaskIdsRef.current.has(taskId) ||
				pausedTaskIdsRef.current.has(taskId)
			) {
				return false;
			}
			const selection = findCardSelection(boardRef.current, taskId);
			if (!selection || selection.column.id !== "review") {
				return false;
			}
			const { card } = selection;
			const pausedWhat = onApprove ? "auto commit/PR is paused" : "the reviewer stopped for this task";
			const toastKey = `${REVIEW_TOAST_KEY_PREFIX}${taskId}`;
			reviewInFlightTaskIdsRef.current.add(taskId);
			showAppToast({ intent: "none", message: `Reviewer is checking "${card.title}"…`, timeout: 10_000 }, toastKey);
			try {
				const result = await getRuntimeTrpcClient(currentProjectId).runtime.reviewTask.mutate({
					taskId,
					baseRef: card.baseRef,
					taskPrompt: card.prompt,
				});
				const latest = findCardSelection(boardRef.current, taskId);
				// Another tab or an earlier reload shares this review and acts on it.
				if (result.superseded || !latest || latest.column.id !== "review") {
					return false;
				}
				if (!result.ok || !result.verdict) {
					pausedTaskIdsRef.current.add(taskId);
					showAppToast(
						{
							intent: "danger",
							message: `Reviewer failed for "${card.title}", so ${pausedWhat}: ${result.error ?? "unknown error"}`,
							timeout: 10_000,
						},
						toastKey,
					);
					return false;
				}
				if (result.verdict === "approve") {
					setReviewerRounds(currentProjectId, taskId, 0);
					const approval = result.skipped
						? `Review skipped for "${card.title}": it only adds new tests.`
						: `Reviewer approved "${card.title}".`;
					if (onApprove) {
						showAppToast({ intent: "success", message: approval }, toastKey);
						return await onApprove();
					}
					showAppToast(
						{
							intent: "success",
							message: `${approval} It is ready for you in Review.`,
							timeout: 12_000,
						},
						toastKey,
					);
					return false;
				}

				const round = getReviewerRounds(currentProjectId, taskId) + 1;
				if (round > reviewer.maxRounds) {
					pausedTaskIdsRef.current.add(taskId);
					showAppToast(
						{
							intent: "warning",
							message: `Reviewer still requests changes on "${card.title}" after ${reviewer.maxRounds} rounds, so ${pausedWhat} for you to decide.`,
							timeout: 12_000,
						},
						toastKey,
					);
					return false;
				}
				setReviewerRounds(currentProjectId, taskId, round);
				const sent = await sendTaskAgentPrompt(
					{ sendTaskSessionInput, sendTaskChatMessage },
					{
						taskId,
						prompt: buildReviewerFeedbackPrompt({
							feedback: result.feedback,
							round,
							maxRounds: reviewer.maxRounds,
						}),
						useClineChat,
					},
				);
				if (!sent.ok) {
					pausedTaskIdsRef.current.add(taskId);
					showAppToast(
						{
							intent: "danger",
							message: sent.message ?? "Could not send reviewer feedback to the task agent.",
							timeout: 8000,
						},
						toastKey,
					);
					return false;
				}
				awaitingAgentTaskIdsRef.current.add(taskId);
				showAppToast(
					{
						intent: "warning",
						message: `Reviewer requested changes on "${card.title}" (round ${round} of ${reviewer.maxRounds}). Feedback sent to the agent.`,
						timeout: 8000,
					},
					toastKey,
				);
				return false;
			} catch (error) {
				pausedTaskIdsRef.current.add(taskId);
				const message = error instanceof Error ? error.message : String(error);
				showAppToast({ intent: "danger", message: `Reviewer failed: ${message}`, timeout: 10_000 }, toastKey);
				return false;
			} finally {
				reviewInFlightTaskIdsRef.current.delete(taskId);
			}
		},
		[currentProjectId, reviewer, sendTaskChatMessage, sendTaskSessionInput, useClineChat],
	);

	// Manual tasks (no auto commit/PR): review each time the agent stops in Review.
	useEffect(() => {
		if (!reviewer?.enabled) {
			return;
		}
		const reviewColumn = board.columns.find((column) => column.id === "review");
		for (const card of reviewColumn?.cards ?? []) {
			if (card.autoReviewEnabled === true) {
				continue;
			}
			const summary = sessions[card.id];
			// Only review a finished turn, not one that was interrupted or ended in an error.
			if (
				!summary ||
				summary.state !== "awaiting_review" ||
				summary.reviewReason === "interrupted" ||
				summary.reviewReason === "error"
			) {
				continue;
			}
			const stopKey = String(summary.lastOutputAt ?? summary.updatedAt ?? summary.startedAt ?? "");
			if (reviewedStopByTaskIdRef.current[card.id] === stopKey) {
				continue;
			}
			reviewedStopByTaskIdRef.current[card.id] = stopKey;
			void runReview(card.id, null);
		}
	}, [board, reviewer?.enabled, runReview, sessions]);

	return useCallback(
		async (taskId: string, action: TaskGitAction): Promise<boolean> => {
			if (!reviewer?.enabled) {
				return await runAutoReviewGitAction(taskId, action);
			}
			return await runReview(taskId, () => runAutoReviewGitAction(taskId, action));
		},
		[reviewer?.enabled, runAutoReviewGitAction, runReview],
	);
}

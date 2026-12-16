import { useCallback, useEffect, useMemo, useRef } from "react";

import { showAppToast } from "@/components/app-toaster";
import type { TaskGitAction } from "@/git-actions/build-task-git-action-prompt";
import type { RuntimeTaskCommitLandedResponse } from "@/runtime/types";
import { findCardSelection } from "@/state/board-state";
import { getTaskWorkspaceSnapshot, subscribeToAnyTaskMetadata } from "@/stores/workspace-metadata-store";
import type { BoardCard, BoardColumnId, BoardData, TaskAutoReviewMode } from "@/types";
import { resolveTaskAutoReviewMode } from "@/types";

const AUTO_REVIEW_ACTION_DELAY_MS = 500;

function isTaskAutoReviewEnabled(task: BoardCard): boolean {
	return task.autoReviewEnabled === true;
}

interface TaskGitActionLoadingStateLike {
	commitSource: string | null;
	prSource: string | null;
}

interface RequestMoveTaskToTrashOptions {
	skipWorkingChangeWarning?: boolean;
}

/** A git action we are waiting on; once the worktree is clean again the card moves to Done. */
interface AwaitingGitAction {
	action: TaskGitAction;
	/** The user pressed Commit themselves, so it applies even without auto commit on the card. */
	manual: boolean;
	/** Worktree HEAD before the action, to tell a real commit from discarded changes. */
	startCommit: string | null;
}

export type CheckTaskCommitLanded = (
	task: BoardCard,
	startCommit: string | null,
) => Promise<RuntimeTaskCommitLandedResponse | null>;

const COMMIT_NOT_LANDED_MESSAGES: Record<RuntimeTaskCommitLandedResponse["reason"], string> = {
	landed: "",
	uncommitted_changes: "its worktree still has uncommitted changes",
	no_new_commit: "no new commit was made",
	commits_not_on_base: "its commit is not on the base branch yet",
	git_error: "git could not check the commit",
};

interface UseReviewAutoActionsOptions {
	board: BoardData;
	taskGitActionLoadingByTaskId: Record<string, TaskGitActionLoadingStateLike>;
	runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
	requestMoveTaskToTrash: (
		taskId: string,
		fromColumnId: BoardColumnId,
		options?: RequestMoveTaskToTrashOptions,
	) => Promise<void>;
	/**
	 * Confirms a commit reached the base branch before the card moves to Done, which deletes the
	 * worktree. Without it, a clean worktree after the commit is taken as success.
	 */
	checkTaskCommitLanded?: CheckTaskCommitLanded;
	/** Only one open window acts on its own; a commit the user starts here still applies. */
	/** True when the agent reported failed checks, so its work must not be committed for it. */
	isAutoCommitHeld?: (taskId: string) => boolean;
	isAutomationLeader?: boolean;
	resetKey?: string | null;
}

export interface ReviewAutoActions {
	/**
	 * Call when the user starts a commit from a card, so the card moves to Done (and its dependent
	 * tasks start) once the commit has landed, as it would with auto commit.
	 */
	trackManualCommit: (taskId: string) => void;
}

export function useReviewAutoActions({
	board,
	taskGitActionLoadingByTaskId,
	runAutoReviewGitAction,
	requestMoveTaskToTrash,
	checkTaskCommitLanded,
	isAutomationLeader = true,
	isAutoCommitHeld,
	resetKey,
}: UseReviewAutoActionsOptions): ReviewAutoActions {
	const boardRef = useRef<BoardData>(board);
	const isAutoCommitHeldRef = useRef(isAutoCommitHeld);
	isAutoCommitHeldRef.current = isAutoCommitHeld;
	const runAutoReviewGitActionRef = useRef(runAutoReviewGitAction);
	const requestMoveTaskToTrashRef = useRef(requestMoveTaskToTrash);
	const checkTaskCommitLandedRef = useRef(checkTaskCommitLanded);
	const awaitingCleanActionByTaskIdRef = useRef<Record<string, AwaitingGitAction>>({});
	const timerByTaskIdRef = useRef<Record<string, number>>({});
	type ScheduledAutoReviewAction = TaskAutoReviewMode | "move_to_done_after_git_action";
	const scheduledActionByTaskIdRef = useRef<Record<string, ScheduledAutoReviewAction>>({});
	const moveToTrashInFlightTaskIdsRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		boardRef.current = board;
	}, [board]);

	useEffect(() => {
		runAutoReviewGitActionRef.current = runAutoReviewGitAction;
	}, [runAutoReviewGitAction]);

	useEffect(() => {
		requestMoveTaskToTrashRef.current = requestMoveTaskToTrash;
	}, [requestMoveTaskToTrash]);

	useEffect(() => {
		checkTaskCommitLandedRef.current = checkTaskCommitLanded;
	}, [checkTaskCommitLanded]);

	const clearAutoReviewTimer = useCallback((taskId: string) => {
		const timer = timerByTaskIdRef.current[taskId];
		if (typeof timer === "number") {
			window.clearTimeout(timer);
		}
		delete timerByTaskIdRef.current[taskId];
		delete scheduledActionByTaskIdRef.current[taskId];
	}, []);

	const clearAllAutoReviewState = useCallback(() => {
		for (const timer of Object.values(timerByTaskIdRef.current)) {
			window.clearTimeout(timer);
		}
		awaitingCleanActionByTaskIdRef.current = {};
		timerByTaskIdRef.current = {};
		scheduledActionByTaskIdRef.current = {};
		moveToTrashInFlightTaskIdsRef.current.clear();
	}, []);

	const scheduleAutoReviewAction = useCallback(
		(taskId: string, action: ScheduledAutoReviewAction, execute: () => void) => {
			const existingTimer = timerByTaskIdRef.current[taskId];
			const existingAction = scheduledActionByTaskIdRef.current[taskId];
			if (typeof existingTimer === "number" && existingAction === action) {
				return;
			}
			if (typeof existingTimer === "number") {
				window.clearTimeout(existingTimer);
			}
			scheduledActionByTaskIdRef.current[taskId] = action;
			timerByTaskIdRef.current[taskId] = window.setTimeout(() => {
				delete timerByTaskIdRef.current[taskId];
				delete scheduledActionByTaskIdRef.current[taskId];
				execute();
			}, AUTO_REVIEW_ACTION_DELAY_MS);
		},
		[],
	);

	useEffect(() => {
		return () => {
			clearAllAutoReviewState();
		};
	}, [clearAllAutoReviewState]);

	useEffect(() => {
		clearAllAutoReviewState();
	}, [clearAllAutoReviewState, resetKey]);

	// Moves a card to Done after its git action. A commit is first checked against the base
	// branch, because Done deletes the worktree and a failed cherry-pick would lose the work.
	const moveToDoneAfterGitAction = useCallback(async (task: BoardCard, awaiting: AwaitingGitAction) => {
		const checkLanded = checkTaskCommitLandedRef.current;
		if (awaiting.action === "commit" && checkLanded) {
			const check = await checkLanded(task, awaiting.startCommit);
			if (!check?.ok || !check.landed) {
				const why = check?.ok
					? COMMIT_NOT_LANDED_MESSAGES[check.reason]
					: (check?.error ?? COMMIT_NOT_LANDED_MESSAGES.git_error);
				showAppToast({
					intent: "warning",
					icon: "warning-sign",
					message: `"${task.title}" stays in Review: ${why}. Check it, then move it to Done.`,
					timeout: 10_000,
				});
				return;
			}
		}
		await requestMoveTaskToTrashRef.current(task.id, "review", {
			skipWorkingChangeWarning: true,
		});
	}, []);

	// Nothing tracks a commit after a reload, so a clean card asks git whether its commit landed.
	// Only a cherry-picked commit proves one was made: a clean worktree alone may never have changed.
	const checkedHeadByTaskIdRef = useRef<Record<string, string>>({});
	const moveToDoneIfAlreadyLanded = useCallback(async (task: BoardCard) => {
		const headCommit = getTaskWorkspaceSnapshot(task.id)?.headCommit;
		const checkLanded = checkTaskCommitLandedRef.current;
		if (!checkLanded || !headCommit || checkedHeadByTaskIdRef.current[task.id] === headCommit) {
			return;
		}
		checkedHeadByTaskIdRef.current[task.id] = headCommit;
		const check = await checkLanded(task, null);
		if (!check?.ok || !check.landed || !check.cherryPicked || awaitingCleanActionByTaskIdRef.current[task.id]) {
			return;
		}
		await requestMoveTaskToTrashRef.current(task.id, "review", { skipWorkingChangeWarning: true });
	}, []);
	const moveToDoneIfAlreadyLandedRef = useRef(moveToDoneIfAlreadyLanded);

	const evaluateAutoReview = useCallback(
		(_trigger: { source: string; taskId?: string }) => {
			const columnByTaskId = new Map<string, BoardColumnId>();
			const reviewCardsForAutomation: BoardCard[] = [];
			for (const column of boardRef.current.columns) {
				for (const card of column.cards) {
					columnByTaskId.set(card.id, column.id);
					if (column.id === "review") {
						reviewCardsForAutomation.push(card);
					}
				}
			}

			for (const taskId of Object.keys(awaitingCleanActionByTaskIdRef.current)) {
				const columnId = columnByTaskId.get(taskId);
				if (!columnId || columnId === "trash") {
					delete awaitingCleanActionByTaskIdRef.current[taskId];
					clearAutoReviewTimer(taskId);
					moveToTrashInFlightTaskIdsRef.current.delete(taskId);
				}
			}

			for (const taskId of moveToTrashInFlightTaskIdsRef.current) {
				if (columnByTaskId.get(taskId) !== "review") {
					moveToTrashInFlightTaskIdsRef.current.delete(taskId);
				}
			}

			const reviewTaskIds = new Set(reviewCardsForAutomation.map((card) => card.id));
			for (const taskId of Object.keys(timerByTaskIdRef.current)) {
				if (!reviewTaskIds.has(taskId)) {
					clearAutoReviewTimer(taskId);
				}
			}

			for (const reviewTask of reviewCardsForAutomation) {
				const autoReviewEnabled = isTaskAutoReviewEnabled(reviewTask);
				const awaitingAction = awaitingCleanActionByTaskIdRef.current[reviewTask.id] ?? null;
				if (!autoReviewEnabled && !awaitingAction?.manual) {
					delete awaitingCleanActionByTaskIdRef.current[reviewTask.id];
					clearAutoReviewTimer(reviewTask.id);
					continue;
				}

				const autoReviewMode = awaitingAction?.action ?? resolveTaskAutoReviewMode(reviewTask.autoReviewMode);
				const loadingState = taskGitActionLoadingByTaskId[reviewTask.id];
				const isGitActionInFlight =
					autoReviewMode === "commit"
						? loadingState?.commitSource !== null && loadingState?.commitSource !== undefined
						: autoReviewMode === "pr"
							? loadingState?.prSource !== null && loadingState?.prSource !== undefined
							: false;

				// Commit/PR automation mental model:
				// - A task is only "armed" for auto-done after we actually see working changes in review and trigger commit/pr.
				// - Review entries with zero changes (common during start-in-plan-mode planning loops) are intentionally ignored.
				// - Once armed, a later review state with zero changes is treated as commit/pr success, then we auto-move to done.
				const changedFiles = getTaskWorkspaceSnapshot(reviewTask.id)?.changedFiles;
				if (awaitingAction) {
					if (
						changedFiles === 0 &&
						!isGitActionInFlight &&
						!moveToTrashInFlightTaskIdsRef.current.has(reviewTask.id)
					) {
						scheduleAutoReviewAction(reviewTask.id, "move_to_done_after_git_action", () => {
							const latestSelection = findCardSelection(boardRef.current, reviewTask.id);
							if (!latestSelection || latestSelection.column.id !== "review") {
								return;
							}
							const latestAwaiting = awaitingCleanActionByTaskIdRef.current[reviewTask.id];
							if (!latestAwaiting || moveToTrashInFlightTaskIdsRef.current.has(reviewTask.id)) {
								return;
							}
							if (!latestAwaiting.manual) {
								if (!isTaskAutoReviewEnabled(latestSelection.card)) {
									return;
								}
								const latestMode = resolveTaskAutoReviewMode(latestSelection.card.autoReviewMode);
								if (latestMode !== autoReviewMode) {
									return;
								}
							}
							moveToTrashInFlightTaskIdsRef.current.add(reviewTask.id);
							void moveToDoneAfterGitAction(latestSelection.card, latestAwaiting).finally(() => {
								delete awaitingCleanActionByTaskIdRef.current[reviewTask.id];
								moveToTrashInFlightTaskIdsRef.current.delete(reviewTask.id);
							});
						});
					} else {
						clearAutoReviewTimer(reviewTask.id);
					}
					continue;
				}

				if (!isAutomationLeader || (autoReviewMode === "commit" && isAutoCommitHeldRef.current?.(reviewTask.id))) {
					clearAutoReviewTimer(reviewTask.id);
					continue;
				}

				if (changedFiles === 0 && autoReviewMode === "commit" && !isGitActionInFlight) {
					void moveToDoneIfAlreadyLandedRef.current(reviewTask);
				}
				if ((changedFiles ?? 0) <= 0 || isGitActionInFlight) {
					clearAutoReviewTimer(reviewTask.id);
					continue;
				}

				scheduleAutoReviewAction(reviewTask.id, autoReviewMode, () => {
					const latestSelection = findCardSelection(boardRef.current, reviewTask.id);
					if (!latestSelection || latestSelection.column.id !== "review") {
						return;
					}
					if (!isTaskAutoReviewEnabled(latestSelection.card)) {
						return;
					}
					const latestMode = resolveTaskAutoReviewMode(latestSelection.card.autoReviewMode);
					if (latestMode !== autoReviewMode) {
						return;
					}
					const armed: AwaitingGitAction = {
						action: latestMode,
						manual: false,
						startCommit: getTaskWorkspaceSnapshot(reviewTask.id)?.headCommit ?? null,
					};
					awaitingCleanActionByTaskIdRef.current[reviewTask.id] = armed;
					void runAutoReviewGitActionRef.current(reviewTask.id, latestMode).then((triggered) => {
						if (!triggered && awaitingCleanActionByTaskIdRef.current[reviewTask.id] === armed) {
							delete awaitingCleanActionByTaskIdRef.current[reviewTask.id];
						}
					});
				});
			}
		},
		[
			clearAutoReviewTimer,
			isAutomationLeader,
			moveToDoneAfterGitAction,
			scheduleAutoReviewAction,
			taskGitActionLoadingByTaskId,
		],
	);

	useEffect(() => {
		evaluateAutoReview({
			source: "board_or_loading_change",
		});
	}, [board, evaluateAutoReview, taskGitActionLoadingByTaskId]);

	useEffect(() => {
		return subscribeToAnyTaskMetadata((taskId) => {
			const selection = findCardSelection(boardRef.current, taskId);
			if (!selection || selection.column.id !== "review") {
				return;
			}
			evaluateAutoReview({
				source: "task_metadata_store",
				taskId,
			});
		});
	}, [evaluateAutoReview]);

	const trackManualCommit = useCallback((taskId: string) => {
		if (moveToTrashInFlightTaskIdsRef.current.has(taskId)) {
			return;
		}
		awaitingCleanActionByTaskIdRef.current[taskId] = {
			action: "commit",
			manual: true,
			startCommit: getTaskWorkspaceSnapshot(taskId)?.headCommit ?? null,
		};
	}, []);

	return useMemo(() => ({ trackManualCommit }), [trackManualCommit]);
}

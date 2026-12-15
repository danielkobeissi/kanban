// Takes a finished auto-commit task to Done when the board page does not. The page normally moves
// the card to Review, runs the reviewer, commits and moves it to Done, but a hidden or covered tab
// is slowed or paused by the browser. The server waits long enough for a live page to act first,
// then carries out the next step itself.
import type { RuntimeBoardColumnId, RuntimeTaskSessionSummary } from "../core/api-contract";

export const FINISHER_MOVE_GRACE_MS = 20_000;
export const FINISHER_REVIEW_GRACE_MS = 45_000;
/** With no page open there is nobody to wait for. */
export const FINISHER_NO_PAGE_GRACE_MS = 5_000;
const FINISHER_MAX_ATTEMPTS = 3;
const FINISHER_RETRY_DELAY_MS = 60_000;

export interface FinisherWorkspace {
	workspaceId: string;
	workspacePath: string;
}

export interface FinisherCandidate {
	workspace: FinisherWorkspace;
	taskId: string;
	title: string;
	prompt: string;
	baseRef: string;
	columnId: Extract<RuntimeBoardColumnId, "in_progress" | "review">;
	summary: RuntimeTaskSessionSummary | null;
}

export type FinisherReviewOutcome =
	| { kind: "approved" }
	| { kind: "changes"; feedback: string; maxRounds: number }
	/** Someone else is reviewing this task. */
	| { kind: "busy" }
	| { kind: "failed" };

export interface TaskFinisherPort {
	/** Auto-commit cards in In Progress or Review that no other card is linked to. */
	listCandidates(): Promise<FinisherCandidate[]>;
	hasOpenPage(workspace: FinisherWorkspace): boolean;
	moveToReview(candidate: FinisherCandidate): Promise<boolean>;
	/** Resolves to approved when the reviewer is turned off. */
	review(candidate: FinisherCandidate): Promise<FinisherReviewOutcome>;
	sendFeedback(candidate: FinisherCandidate, prompt: string): Promise<boolean>;
	/** True once the task's commit is on its base branch. */
	commit(candidate: FinisherCandidate): Promise<boolean>;
	finish(candidate: FinisherCandidate): Promise<boolean>;
	log(message: string): void;
}

interface TaskProgress {
	stopKey: string;
	since: number;
	busy: boolean;
	attempts: number;
	rounds: number;
	/** The work is on the base branch, so only the move to Done is left. */
	committed: boolean;
}

export function isFinishedTurn(summary: RuntimeTaskSessionSummary | null): boolean {
	return (
		summary?.state === "awaiting_review" && summary.reviewReason !== "interrupted" && summary.reviewReason !== "error"
	);
}

export function createTaskFinisher(port: TaskFinisherPort, now: () => number = Date.now) {
	const progressByKey = new Map<string, TaskProgress>();

	// A retry waits from the failure: a before-Done hook may have just given an agent work to do.
	const fail = (progress: TaskProgress): void => {
		progress.attempts += 1;
		progress.since = now();
	};

	const advance = async (candidate: FinisherCandidate, progress: TaskProgress): Promise<void> => {
		if (candidate.columnId === "in_progress") {
			port.log(`Moving task ${candidate.taskId} to Review: the board page has not.`);
			if (!(await port.moveToReview(candidate))) {
				fail(progress);
			}
			return;
		}
		if (progress.committed) {
			if (!(await port.finish(candidate))) {
				fail(progress);
			}
			return;
		}
		const outcome = await port.review(candidate);
		if (outcome.kind === "busy") {
			return;
		}
		if (outcome.kind === "failed") {
			fail(progress);
			return;
		}
		if (outcome.kind === "changes") {
			if (progress.rounds >= outcome.maxRounds) {
				progress.attempts = FINISHER_MAX_ATTEMPTS;
				return;
			}
			progress.rounds += 1;
			const sent = await port.sendFeedback(
				candidate,
				`A reviewer agent requested changes before this task can be considered done. Address every point, then finish as before. Do not commit yourself.\n\n<review_feedback>\n${outcome.feedback}\n</review_feedback>`,
			);
			if (!sent) {
				fail(progress);
			}
			return;
		}
		port.log(`Committing and finishing task ${candidate.taskId}: the board page has not.`);
		progress.committed = await port.commit(candidate);
		if (!progress.committed || !(await port.finish(candidate))) {
			fail(progress);
		}
	};

	/** Looks at every candidate once. Resolves when the steps it started are over. */
	const tick = async (): Promise<void> => {
		const candidates = await port.listCandidates();
		const seen = new Set<string>();
		const steps: Promise<void>[] = [];
		for (const candidate of candidates) {
			const key = `${candidate.workspace.workspaceId}:${candidate.taskId}`;
			seen.add(key);
			const existing = progressByKey.get(key);
			if (!isFinishedTurn(candidate.summary)) {
				// The agent is working again: its next stop starts a new wait, with the rounds kept.
				if (existing) {
					existing.stopKey = "";
				}
				continue;
			}
			const stopKey = `${candidate.columnId}:${candidate.summary?.lastOutputAt ?? candidate.summary?.startedAt ?? ""}`;
			const progress = existing ?? { stopKey: "", since: 0, busy: false, attempts: 0, rounds: 0, committed: false };
			progressByKey.set(key, progress);
			if (progress.busy) {
				continue;
			}
			if (progress.stopKey !== stopKey) {
				progress.stopKey = stopKey;
				progress.since = now();
				progress.attempts = 0;
				progress.committed = false;
				continue;
			}
			const pageGrace = candidate.columnId === "in_progress" ? FINISHER_MOVE_GRACE_MS : FINISHER_REVIEW_GRACE_MS;
			const grace = port.hasOpenPage(candidate.workspace) ? pageGrace : FINISHER_NO_PAGE_GRACE_MS;
			const retryDelay = progress.attempts * FINISHER_RETRY_DELAY_MS;
			if (progress.attempts >= FINISHER_MAX_ATTEMPTS || now() - progress.since < grace + retryDelay) {
				continue;
			}
			progress.busy = true;
			steps.push(
				advance(candidate, progress)
					.catch((error: unknown) => {
						fail(progress);
						port.log(
							`Could not finish task ${candidate.taskId}: ${error instanceof Error ? error.message : error}`,
						);
					})
					.finally(() => {
						progress.busy = false;
					}),
			);
		}
		for (const [key, progress] of progressByKey) {
			if (!seen.has(key) && !progress.busy) {
				progressByKey.delete(key);
			}
		}
		await Promise.all(steps);
	};

	return { tick };
}

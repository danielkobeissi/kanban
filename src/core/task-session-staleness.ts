// Decides when a task in the in-progress column looks stuck and is worth restarting.
// Shared by the CLI (so the Kanban Agent sees the same answer) and the web UI.
//
// A task that is still in progress counts as stale when:
//   - its agent failed (the process could not start or crashed),
//   - no agent is running for it any more (idle session), or
//   - its agent is "running" but has produced no output or hook activity for a while.
// A task without any session yet is only stale once the card has sat untouched for the
// same period, because a planner can run for a few minutes before the agent starts.
import type { RuntimeTaskSessionSummary } from "./api-contract";

export const TASK_SESSION_STALE_AFTER_MS = 15 * 60 * 1000;

export type TaskSessionStaleReason = "failed" | "stopped" | "inactive" | "no_session";

export interface TaskSessionStalenessInput {
	summary: RuntimeTaskSessionSummary | null | undefined;
	/** When the card last changed, used only when the task has no session. */
	cardUpdatedAt: number;
	now: number;
	staleAfterMs?: number;
}

export function getTaskSessionLastActivityAt(summary: RuntimeTaskSessionSummary): number {
	return Math.max(summary.lastOutputAt ?? 0, summary.lastHookAt ?? 0, summary.startedAt ?? 0, summary.updatedAt);
}

export function getInProgressTaskStaleReason(input: TaskSessionStalenessInput): TaskSessionStaleReason | null {
	const staleAfterMs = input.staleAfterMs ?? TASK_SESSION_STALE_AFTER_MS;
	const summary = input.summary;
	if (!summary) {
		return input.now - input.cardUpdatedAt >= staleAfterMs ? "no_session" : null;
	}
	switch (summary.state) {
		case "failed":
			return "failed";
		case "idle":
			return "stopped";
		case "running":
			return input.now - getTaskSessionLastActivityAt(summary) >= staleAfterMs ? "inactive" : null;
		default:
			// awaiting_review moves the card to review and interrupted moves it to trash.
			return null;
	}
}

/** Kickoff prompt for a restarted task: same instructions, plus a note that work may already exist. */
export function buildTaskRestartPrompt(taskPrompt: string): string {
	const trimmed = taskPrompt.trim();
	if (!trimmed) {
		return trimmed;
	}
	return `${trimmed}

---

Note: this task was restarted because its previous agent stopped or got stuck. The worktree may already contain part of the work. Check \`git status\` and \`git diff\` first, then continue from where it left off instead of starting over.`;
}

export function describeTaskSessionStaleReason(reason: TaskSessionStaleReason, staleAfterMs?: number): string {
	const minutes = Math.round((staleAfterMs ?? TASK_SESSION_STALE_AFTER_MS) / 60_000);
	switch (reason) {
		case "failed":
			return "its agent failed";
		case "stopped":
			return "its agent is no longer running";
		case "inactive":
			return `its agent has shown no activity for ${minutes} minutes`;
		case "no_session":
			return `no agent has started for it in ${minutes} minutes`;
	}
}

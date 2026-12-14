import { runGit } from "./git-utils";

export type TaskCommitLandedReason =
	| "landed"
	| "uncommitted_changes"
	| "no_new_commit"
	| "commits_not_on_base"
	| "git_error";

export interface TaskCommitLandedResult {
	landed: boolean;
	reason: TaskCommitLandedReason;
	headCommit: string | null;
	/** The base branch has the change under another hash, so a commit was certainly made and landed. */
	cherryPicked?: boolean;
}

/**
 * Checks that a task's work was committed and that the commit reached the base branch, before
 * the card moves to Done (which deletes the worktree).
 *
 * The Commit prompt commits in the task worktree and then cherry-picks onto the base branch, so
 * the base branch gets a different hash with the same change. `git cherry` compares patches,
 * not hashes, so it recognises that case as well as a fast-forward or merge.
 *
 * `startCommit` is the worktree HEAD from before the commit was requested. When HEAD has not
 * moved, nothing was committed: the changes were discarded, not landed.
 */
export async function getTaskCommitLandedOnBase(input: {
	cwd: string;
	baseRef: string;
	startCommit?: string | null;
}): Promise<TaskCommitLandedResult> {
	const head = await runGit(input.cwd, ["rev-parse", "HEAD"]);
	if (!head.ok || !head.stdout) {
		return { landed: false, reason: "git_error", headCommit: null };
	}
	const headCommit = head.stdout;

	const status = await runGit(input.cwd, ["status", "--porcelain", "--untracked-files=no"]);
	if (!status.ok) {
		return { landed: false, reason: "git_error", headCommit };
	}
	if (status.stdout.length > 0) {
		return { landed: false, reason: "uncommitted_changes", headCommit };
	}

	const startCommit = input.startCommit?.trim();
	if (startCommit && startCommit === headCommit) {
		return { landed: false, reason: "no_new_commit", headCommit };
	}

	const cherry = await runGit(input.cwd, ["cherry", input.baseRef, headCommit]);
	if (!cherry.ok) {
		return { landed: false, reason: "git_error", headCommit };
	}
	const missingOnBase = cherry.stdout
		.split("\n")
		.map((line) => line.trim())
		.some((line) => line.startsWith("+"));
	if (missingOnBase) {
		return { landed: false, reason: "commits_not_on_base", headCommit };
	}
	const cherryPicked = cherry.stdout.split("\n").some((line) => line.trim().startsWith("-"));
	return { landed: true, reason: "landed", headCommit, cherryPicked };
}

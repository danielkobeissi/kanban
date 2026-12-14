import { runGit } from "./git-utils";

const INDEX_LOCK_RETRIES = 5;
const INDEX_LOCK_RETRY_MS = 200;

export type CommitTaskToBaseResult = { committed: true } | { committed: false; reason: string };

// One commit at a time: two tasks cherry-picking onto the same base branch would collide.
let queue: Promise<unknown> = Promise.resolve();

async function runGitPastIndexLock(cwd: string, args: string[]) {
	let result = await runGit(cwd, args);
	for (let attempt = 0; attempt < INDEX_LOCK_RETRIES && result.error?.includes("index.lock"); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, INDEX_LOCK_RETRY_MS));
		result = await runGit(cwd, args);
	}
	return result;
}

async function findWorktreeOfBranch(cwd: string, branch: string): Promise<string | null> {
	const list = await runGit(cwd, ["worktree", "list", "--porcelain"]);
	if (!list.ok) {
		return null;
	}
	let path: string | null = null;
	for (const line of list.stdout.split("\n").map((entry) => entry.trim())) {
		if (line.startsWith("worktree ")) {
			path = line.slice("worktree ".length);
		} else if (line === `branch refs/heads/${branch}`) {
			return path;
		}
	}
	return null;
}

async function commitAndCherryPick(input: {
	cwd: string;
	baseRef: string;
	message: string;
}): Promise<CommitTaskToBaseResult> {
	const failed = (reason: string): CommitTaskToBaseResult => ({ committed: false, reason });

	const status = await runGit(input.cwd, ["status", "--porcelain"]);
	if (!status.ok) {
		return failed(status.error ?? "git status failed");
	}
	if (status.stdout) {
		const added = await runGitPastIndexLock(input.cwd, ["add", "-A"]);
		const commit = added.ok ? await runGitPastIndexLock(input.cwd, ["commit", "-m", input.message]) : added;
		if (!commit.ok) {
			// Leave the changes unstaged, as the agent that takes over expects them.
			await runGit(input.cwd, ["reset", "-q"]);
			return failed(commit.error ?? "git commit failed");
		}
	}

	const cherry = await runGit(input.cwd, ["cherry", input.baseRef, "HEAD"]);
	if (!cherry.ok) {
		return failed(cherry.error ?? "git cherry failed");
	}
	const lines = cherry.stdout.split("\n").map((line) => line.trim());
	const missing = lines.filter((line) => line.startsWith("+ ")).map((line) => line.slice(2));
	if (missing.length === 0) {
		return lines.some((line) => line.startsWith("- ")) ? { committed: true } : failed("nothing to commit");
	}

	const baseWorktree = await findWorktreeOfBranch(input.cwd, input.baseRef);
	if (!baseWorktree) {
		return failed(`${input.baseRef} is not checked out in any worktree`);
	}
	const inProgress = () => runGit(baseWorktree, ["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]);
	if ((await inProgress()).ok) {
		return failed(`a cherry-pick is already in progress on ${input.baseRef}`);
	}
	// Git refuses to overwrite uncommitted work in the base worktree, and leaves unrelated changes alone.
	const picked = await runGitPastIndexLock(baseWorktree, ["cherry-pick", ...missing]);
	if (!picked.ok) {
		if ((await inProgress()).ok) {
			await runGit(baseWorktree, ["cherry-pick", "--abort"]);
		}
		return failed(picked.error ?? "git cherry-pick failed");
	}
	return { committed: true };
}

/**
 * Commits everything in a task worktree and cherry-picks it onto the base branch, without an agent.
 * Anything that needs judgement (a conflict, a failing commit hook) is reported so the agent can take over.
 */
export function commitTaskToBase(input: {
	cwd: string;
	baseRef: string;
	message: string;
}): Promise<CommitTaskToBaseResult> {
	const run = queue.then(() => commitAndCherryPick(input));
	queue = run.catch(() => undefined);
	return run;
}

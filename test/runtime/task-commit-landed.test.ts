import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getTaskCommitLandedOnBase } from "../../src/workspace/task-commit-landed";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

function runGit(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: createGitTestEnv(),
	});
	if (result.status !== 0) {
		throw new Error(result.stderr || result.stdout || `git ${args.join(" ")} failed`);
	}
	return result.stdout.trim();
}

function commitAll(cwd: string, message: string): string {
	runGit(cwd, ["add", "."]);
	runGit(cwd, ["commit", "-qm", message]);
	return runGit(cwd, ["rev-parse", "HEAD"]);
}

// A home repo on `main` plus a detached task worktree, the way Kanban lays out a task.
function createRepoWithTaskWorktree(): {
	repoPath: string;
	worktreePath: string;
	startCommit: string;
	cleanup: () => void;
} {
	const { path: rootPath, cleanup } = createTempDir("kanban-commit-landed-");
	const repoPath = join(rootPath, "repo");
	const worktreePath = join(rootPath, "task");
	runGit(rootPath, ["init", "-q", "-b", "main", repoPath]);
	runGit(repoPath, ["config", "user.name", "Test User"]);
	runGit(repoPath, ["config", "user.email", "test@example.com"]);
	writeFileSync(join(repoPath, "app.txt"), "one\n", "utf8");
	const startCommit = commitAll(repoPath, "initial");
	runGit(repoPath, ["worktree", "add", "-q", "--detach", worktreePath, "main"]);
	return { repoPath, worktreePath, startCommit, cleanup };
}

describe.sequential("getTaskCommitLandedOnBase", () => {
	it("reports landed when the task commit was cherry-picked onto the base branch", async () => {
		const { repoPath, worktreePath, startCommit, cleanup } = createRepoWithTaskWorktree();
		try {
			writeFileSync(join(worktreePath, "app.txt"), "one\ntwo\n", "utf8");
			const taskCommit = commitAll(worktreePath, "task change");
			runGit(repoPath, ["cherry-pick", taskCommit]);

			const result = await getTaskCommitLandedOnBase({ cwd: worktreePath, baseRef: "main", startCommit });

			expect(result).toMatchObject({ landed: true, reason: "landed", headCommit: taskCommit });
		} finally {
			cleanup();
		}
	});

	it("reports not landed while the task commit is only in the worktree", async () => {
		const { worktreePath, startCommit, cleanup } = createRepoWithTaskWorktree();
		try {
			writeFileSync(join(worktreePath, "app.txt"), "one\ntwo\n", "utf8");
			commitAll(worktreePath, "task change");

			const result = await getTaskCommitLandedOnBase({ cwd: worktreePath, baseRef: "main", startCommit });

			expect(result).toMatchObject({ landed: false, reason: "commits_not_on_base" });
		} finally {
			cleanup();
		}
	});

	it("reports not landed when changes are still uncommitted", async () => {
		const { worktreePath, startCommit, cleanup } = createRepoWithTaskWorktree();
		try {
			writeFileSync(join(worktreePath, "app.txt"), "one\ntwo\n", "utf8");

			const result = await getTaskCommitLandedOnBase({ cwd: worktreePath, baseRef: "main", startCommit });

			expect(result).toMatchObject({ landed: false, reason: "uncommitted_changes" });
		} finally {
			cleanup();
		}
	});

	it("reports not landed when the worktree was cleaned without a commit", async () => {
		const { worktreePath, startCommit, cleanup } = createRepoWithTaskWorktree();
		try {
			const result = await getTaskCommitLandedOnBase({ cwd: worktreePath, baseRef: "main", startCommit });

			expect(result).toMatchObject({ landed: false, reason: "no_new_commit" });
		} finally {
			cleanup();
		}
	});
});

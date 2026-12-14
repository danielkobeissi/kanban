import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getTaskCommitLandedOnBase } from "../../src/workspace/task-commit-landed";
import { commitTaskToBase } from "../../src/workspace/task-commit-to-base";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

function git(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", env: createGitTestEnv() });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	}
	return result.stdout.trim();
}

function setUp() {
	const temp = createTempDir("kanban-commit-to-base-");
	const base = join(temp.path, "repo");
	git(temp.path, ["init", "-q", "-b", "main", base]);
	git(base, ["config", "user.email", "test@example.com"]);
	git(base, ["config", "user.name", "Test"]);
	git(base, ["config", "core.autocrlf", "false"]);
	writeFileSync(join(base, "a.txt"), "one\n");
	git(base, ["add", "-A"]);
	git(base, ["commit", "-q", "-m", "init"]);
	const worktree = join(temp.path, "task");
	git(base, ["worktree", "add", "-q", "--detach", worktree]);
	return { temp, base, worktree };
}

const commit = (cwd: string) => commitTaskToBase({ cwd, baseRef: "main", message: "Add b" });

describe("commitTaskToBase", () => {
	it("commits the task's changes onto the base branch and keeps the user's uncommitted work", async () => {
		const { temp, base, worktree } = setUp();
		try {
			writeFileSync(join(base, "a.txt"), "edited by the user\n");
			writeFileSync(join(worktree, "b.txt"), "new\n");

			expect(await commit(worktree)).toEqual({ committed: true });

			expect(git(base, ["log", "-1", "--format=%s"])).toBe("Add b");
			expect(git(base, ["status", "--porcelain"])).toBe("M a.txt");
			expect(git(base, ["stash", "list"])).toBe("");
			expect(await getTaskCommitLandedOnBase({ cwd: worktree, baseRef: "main" })).toMatchObject({ landed: true });
		} finally {
			temp.cleanup();
		}
	});

	it("reports success again for a commit that already landed", async () => {
		const { temp, base, worktree } = setUp();
		try {
			writeFileSync(join(base, "c.txt"), "base moved\n");
			git(base, ["add", "-A"]);
			git(base, ["commit", "-q", "-m", "base moved"]);
			writeFileSync(join(worktree, "b.txt"), "new\n");
			await commit(worktree);

			expect(await commit(worktree)).toEqual({ committed: true });
			expect(git(base, ["rev-list", "--count", "main"])).toBe("3");
			expect(await getTaskCommitLandedOnBase({ cwd: worktree, baseRef: "main" })).toMatchObject({
				cherryPicked: true,
			});
		} finally {
			temp.cleanup();
		}
	});

	it("leaves the base branch as it was on a conflict", async () => {
		const { temp, base, worktree } = setUp();
		try {
			writeFileSync(join(base, "a.txt"), "base\n");
			git(base, ["commit", "-q", "-am", "base change"]);
			const head = git(base, ["rev-parse", "HEAD"]);
			writeFileSync(join(worktree, "a.txt"), "task\n");

			expect(await commit(worktree)).toMatchObject({ committed: false });
			expect(git(base, ["rev-parse", "HEAD"])).toBe(head);
			expect(git(base, ["status", "--porcelain"])).toBe("");
		} finally {
			temp.cleanup();
		}
	});

	it("has nothing to do for a task without changes", async () => {
		const { temp, worktree } = setUp();
		try {
			expect(await commit(worktree)).toEqual({ committed: false, reason: "nothing to commit" });
		} finally {
			temp.cleanup();
		}
	});
});

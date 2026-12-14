import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getWorkspaceChanges } from "../../../src/workspace/get-workspace-changes";
import { createGitTestEnv } from "../../utilities/git-env";
import { createTempDir } from "../../utilities/temp-dir";

function runGit(cwd: string, args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", env: createGitTestEnv() });
	if (result.status !== 0) {
		throw new Error(result.stderr || `git ${args.join(" ")} failed`);
	}
}

describe("getWorkspaceChanges", () => {
	it("does not send the contents of binary or very large files", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-");
		try {
			runGit(repoPath, ["init", "-q"]);
			runGit(repoPath, ["config", "user.name", "Test User"]);
			runGit(repoPath, ["config", "user.email", "test@example.com"]);
			writeFileSync(join(repoPath, "big.txt"), "a\n", "utf8");
			runGit(repoPath, ["add", "."]);
			runGit(repoPath, ["commit", "-qm", "init"]);
			writeFileSync(join(repoPath, "big.txt"), "line\n".repeat(400_000), "utf8");
			writeFileSync(join(repoPath, "video.mp4"), Buffer.from([0, 1, 2, 0, 3]));
			writeFileSync(join(repoPath, "small.txt"), "hello\nworld\n", "utf8");

			const { files } = await getWorkspaceChanges(repoPath);
			const byPath = new Map(files.map((file) => [file.path, file]));

			expect(byPath.get("video.mp4")?.newText).toMatch(/^Binary file .*not shown/);
			expect(byPath.get("video.mp4")?.additions).toBe(0);
			expect(byPath.get("big.txt")?.newText).toMatch(/^Large file .*not shown/);
			// Line counts still come from git, so the summary stays right.
			expect(byPath.get("big.txt")?.additions).toBe(400_000);
			expect(byPath.get("big.txt")?.oldText).toBe("a");
			expect(byPath.get("small.txt")).toMatchObject({ newText: "hello\nworld\n" });
		} finally {
			cleanup();
		}
	}, 30_000);
});

// Collects what the executor changed in a task worktree, as text for the reviewer prompt.
// Covers commits made on top of the base ref, uncommitted edits, and new untracked files.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { getGitStdout, runGit } from "../workspace/git-utils";

const MAX_DIFF_CHARS = 150_000;
const MAX_UNTRACKED_FILE_CHARS = 20_000;

async function resolveDiffBase(cwd: string, baseRef: string): Promise<string> {
	const mergeBase = await runGit(cwd, ["merge-base", baseRef, "HEAD"]);
	if (mergeBase.ok && mergeBase.stdout) {
		return mergeBase.stdout;
	}
	return "HEAD";
}

function looksBinary(content: string): boolean {
	return content.includes("\u0000");
}

async function describeUntrackedFiles(cwd: string): Promise<string[]> {
	const output = await getGitStdout(["ls-files", "--others", "--exclude-standard"], cwd);
	const paths = output
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const sections: string[] = [];
	for (const path of paths) {
		const content = await readFile(join(cwd, path), "utf8").catch(() => null);
		if (content === null || looksBinary(content)) {
			sections.push(`new file: ${path} (binary or unreadable, not shown)`);
			continue;
		}
		const shown =
			content.length > MAX_UNTRACKED_FILE_CHARS
				? `${content.slice(0, MAX_UNTRACKED_FILE_CHARS)}\n… (truncated)`
				: content;
		sections.push(`new file: ${path}\n${shown}`);
	}
	return sections;
}

export async function collectTaskReviewDiff(cwd: string, baseRef: string): Promise<string> {
	const base = await resolveDiffBase(cwd, baseRef);
	const trackedDiff = await getGitStdout(["diff", "--find-renames", base, "--"], cwd);
	const untrackedSections = await describeUntrackedFiles(cwd);
	const combined = [trackedDiff, ...untrackedSections].filter((part) => part.trim().length > 0).join("\n\n");
	if (!combined.trim()) {
		return "(no changes)";
	}
	if (combined.length <= MAX_DIFF_CHARS) {
		return combined;
	}
	return `${combined.slice(0, MAX_DIFF_CHARS)}\n… (diff truncated; read the files in the worktree for the rest)`;
}

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { changeOnlyAddsTests } from "../../src/workflow/task-review-diff";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

function createRepo() {
	const { path, cleanup } = createTempDir("kanban-adds-tests-");
	const git = (...args: string[]) => spawnSync("git", args, { cwd: path, env: createGitTestEnv() });
	const write = (file: string, content: string) => {
		mkdirSync(join(path, "tests"), { recursive: true });
		writeFileSync(join(path, file), content);
	};
	git("init", "-q", "-b", "main");
	write("app.py", "x = 1\n");
	write("tests/test_old.py", "def test_old():\n    assert True\n");
	git("add", "-A");
	git("commit", "-qm", "base");
	return { path, cleanup, write };
}

describe("changeOnlyAddsTests", () => {
	it("is true only when every change is a new test file", async () => {
		const repo = createRepo();
		try {
			expect(await changeOnlyAddsTests(repo.path, "main")).toBe(false);
			repo.write("tests/test_new.py", "def test_new():\n    assert True\n");
			expect(await changeOnlyAddsTests(repo.path, "main")).toBe(true);
			repo.write("tests/conftest.py", "import pytest\n");
			expect(await changeOnlyAddsTests(repo.path, "main")).toBe(false);
		} finally {
			repo.cleanup();
		}
	});

	it("is false when an existing test or source file changes", async () => {
		for (const file of ["tests/test_old.py", "app.py"]) {
			const repo = createRepo();
			try {
				repo.write("tests/test_new.py", "def test_new():\n    assert True\n");
				repo.write(file, "changed = True\n");
				expect(await changeOnlyAddsTests(repo.path, "main")).toBe(false);
			} finally {
				repo.cleanup();
			}
		}
	});
});

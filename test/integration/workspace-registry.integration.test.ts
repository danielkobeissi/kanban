import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadGlobalRuntimeConfig, loadRuntimeConfig } from "../../src/config/runtime-config";
import { createWorkspaceRegistry } from "../../src/server/workspace-registry";
import { listWorkspaceIndexEntries, loadWorkspaceContext } from "../../src/state/workspace-state";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

describe.sequential("workspace registry", () => {
	let sandbox: ReturnType<typeof createTempDir>;

	beforeEach(() => {
		sandbox = createTempDir("kanban-registry-");
		vi.stubEnv("HOME", join(sandbox.path, "home"));
		vi.stubEnv("USERPROFILE", join(sandbox.path, "home"));
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		sandbox.cleanup();
	});

	async function addProject(name: string): Promise<{ path: string; workspaceId: string }> {
		const path = join(sandbox.path, name);
		mkdirSync(path, { recursive: true });
		const init = spawnSync("git", ["init"], { cwd: path, stdio: "ignore", env: createGitTestEnv() });
		expect(init.status).toBe(0);
		return { path, workspaceId: (await loadWorkspaceContext(path)).workspaceId };
	}

	async function createRegistry() {
		const hasGitRepository = vi.fn(async () => false);
		const registry = await createWorkspaceRegistry({
			cwd: sandbox.path,
			loadGlobalRuntimeConfig,
			loadRuntimeConfig,
			hasGitRepository,
			pathIsDirectory: async (path) =>
				await stat(path).then(
					(stats) => stats.isDirectory(),
					() => false,
				),
		});
		hasGitRepository.mockClear();
		return { registry, hasGitRepository };
	}

	it("switches between projects without running git for each of them", async () => {
		await addProject("first");
		const second = await addProject("second");
		const { registry, hasGitRepository } = await createRegistry();

		const target = await registry.resolveWorkspaceForStream(second.workspaceId);

		expect(target.workspaceId).toBe(second.workspaceId);
		expect(target.removedRequestedWorkspacePath).toBeNull();
		expect(hasGitRepository).not.toHaveBeenCalled();
	});

	it("still removes projects that are gone or no longer git repositories", async () => {
		const kept = await addProject("kept");
		const deleted = await addProject("deleted");
		const plain = await addProject("plain");
		const { registry, hasGitRepository } = await createRegistry();
		rmSync(deleted.path, { recursive: true, force: true });
		rmSync(join(plain.path, ".git"), { recursive: true, force: true });
		const onRemovedWorkspace = vi.fn();

		await registry.resolveWorkspaceForStream(kept.workspaceId, { onRemovedWorkspace });

		expect((await listWorkspaceIndexEntries()).map((entry) => entry.workspaceId)).toEqual([kept.workspaceId]);
		expect(onRemovedWorkspace).toHaveBeenCalledTimes(2);
		expect(hasGitRepository).toHaveBeenCalledTimes(1);
	});
});

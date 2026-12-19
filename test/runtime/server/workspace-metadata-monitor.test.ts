import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

import type { RuntimeBoardData, RuntimeWorkspaceMetadata } from "../../../src/core/api-contract";
import { createWorkspaceMetadataMonitor } from "../../../src/server/workspace-metadata-monitor";
import { createGitTestEnv } from "../../utilities/git-env";
import { createTempDir } from "../../utilities/temp-dir";

const EMPTY_BOARD: RuntimeBoardData = { columns: [], dependencies: [] };

describe("createWorkspaceMetadataMonitor", () => {
	it("connects without waiting for git, then reports what it read", async () => {
		const { path: workspacePath, cleanup } = createTempDir("kanban-metadata-");
		const onMetadataUpdated = vi.fn<(workspaceId: string, metadata: RuntimeWorkspaceMetadata) => void>();
		const monitor = createWorkspaceMetadataMonitor({ onMetadataUpdated });
		const project = { workspaceId: "project", workspacePath, board: EMPTY_BOARD };
		try {
			spawnSync("git", ["init"], { cwd: workspacePath, stdio: "ignore", env: createGitTestEnv() });

			expect(monitor.connectWorkspace(project)).toBeNull();
			expect(onMetadataUpdated).not.toHaveBeenCalled();

			await vi.waitFor(() => expect(onMetadataUpdated).toHaveBeenCalledTimes(1), { timeout: 10_000 });
			const reported = onMetadataUpdated.mock.calls[0]?.[1];
			expect(reported?.homeGitSummary).not.toBeNull();
			// Already read: a second client gets it at once.
			expect(monitor.connectWorkspace(project)).toEqual(reported);
			// Lets the git commands of that second connect finish, so that the folder can be removed.
			await monitor.updateWorkspaceState(project);
		} finally {
			monitor.close();
			cleanup();
		}
	});

	it("reports the first read even when there is nothing to show", async () => {
		const { path: workspacePath, cleanup } = createTempDir("kanban-metadata-");
		const onMetadataUpdated = vi.fn<(workspaceId: string, metadata: RuntimeWorkspaceMetadata) => void>();
		const monitor = createWorkspaceMetadataMonitor({ onMetadataUpdated });
		try {
			monitor.connectWorkspace({ workspaceId: "project", workspacePath, board: EMPTY_BOARD });
			await vi.waitFor(() => expect(onMetadataUpdated).toHaveBeenCalledTimes(1), { timeout: 10_000 });
		} finally {
			monitor.close();
			cleanup();
		}
	});
});

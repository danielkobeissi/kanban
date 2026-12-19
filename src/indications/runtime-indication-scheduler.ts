// The runtime server's one scheduler, wired to the real board and task start path.
import { createAndStartTask } from "../commands/task";
import { getTaskColumnId } from "../core/task-board-mutations";
import { listWorkspaceIndexEntries, loadWorkspaceBoardById } from "../state/workspace-state";
import { createIndicationScheduler, type IndicationScheduler } from "./indication-scheduler";

let scheduler: IndicationScheduler | null = null;

export function getRuntimeIndicationScheduler(warn?: (message: string) => void): IndicationScheduler {
	scheduler ??= createIndicationScheduler({
		listWorkspaces: listWorkspaceIndexEntries,
		startRunTask: async ({ workspace, title, run }) =>
			await createAndStartTask({
				repoPath: workspace.repoPath,
				title,
				prompt: run.prompt,
				baseRef: run.baseRef,
				agentId: run.agentId ?? undefined,
				clineSettings: run.clineSettings,
				autoReviewEnabled: run.autoReviewEnabled,
				autoReviewMode: run.autoReviewMode,
			}),
		getTaskColumn: async (workspace, taskId) =>
			getTaskColumnId(await loadWorkspaceBoardById(workspace.workspaceId), taskId),
		warn,
	});
	return scheduler;
}

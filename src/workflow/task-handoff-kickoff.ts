// Adds the handoff sections to a card's kickoff prompt: what the cards it waited on left for it, and,
// when other cards wait on it, how to leave them a note.
import { readTaskHandoffState } from "../state/agent-coordination-store";
import { getWorkspaceDirectoryPath, loadWorkspaceState } from "../state/workspace-state";
import {
	collectPendingHandoffsForTask,
	findTaskTitles,
	findWaitingTaskIds,
	formatHandoffKickoffSection,
	formatHandoffRequestSection,
	mergeTaskHandoffs,
} from "./task-handoffs";

export async function appendTaskHandoffSections(input: {
	workspaceId: string;
	workspacePath: string;
	taskId: string;
	prompt: string;
	commandPrefix: string;
}): Promise<string> {
	try {
		const [handoffState, { board, sessions }] = await Promise.all([
			readTaskHandoffState(getWorkspaceDirectoryPath(input.workspaceId)),
			loadWorkspaceState(input.workspacePath),
		]);
		const received = mergeTaskHandoffs(
			handoffState.inbox[input.taskId] ?? [],
			collectPendingHandoffsForTask({ board, sessions, notes: handoffState.notes, taskId: input.taskId }),
		);
		const sections = [
			formatHandoffKickoffSection(received),
			formatHandoffRequestSection({
				taskId: input.taskId,
				waitingTitles: findTaskTitles(board, findWaitingTaskIds(board, input.taskId)),
				commandPrefix: input.commandPrefix,
			}),
		].filter((section) => section.length > 0);
		return sections.length > 0 ? `${input.prompt.trimEnd()}\n\n${sections.join("\n\n")}` : input.prompt;
	} catch {
		// The task still starts without its handoffs rather than not at all.
		return input.prompt;
	}
}

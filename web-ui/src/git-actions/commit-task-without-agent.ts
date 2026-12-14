import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import { findCardSelection } from "@/state/board-state";
import type { BoardData } from "@/types";

/** Returns whether Kanban committed the task's work onto its base branch. */
export async function commitTaskWithoutAgent(workspaceId: string, board: BoardData, taskId: string): Promise<boolean> {
	const card = findCardSelection(board, taskId)?.card;
	if (!card) {
		return false;
	}
	try {
		const result = await getRuntimeTrpcClient(workspaceId).workspace.commitTaskToBase.mutate({
			taskId,
			baseRef: card.baseRef,
			message: card.title,
		});
		return result.committed;
	} catch {
		return false;
	}
}

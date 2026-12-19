// The orchestrator's per-project file (orchestrator.json): whether it is on, and what it has done
// about each card. Attempts are saved so a Kanban restart does not give a card new ones.
import { join } from "node:path";
import { z } from "zod";

import { type RuntimeOrchestratorState, runtimeOrchestratorTaskSchema } from "../core/api-contract";
import { readStateFile, updateStateFile } from "./agent-coordination-store";

const ORCHESTRATOR_FILENAME = "orchestrator.json";

export const orchestratorTaskRecordSchema = runtimeOrchestratorTaskSchema.extend({
	/** The stop this record is about; a new one means the agent has run since. */
	blockKey: z.string().nullable(),
	lastActionKey: z.string().nullable(),
	/** The user stopped this task, so it is left alone until they start or message it. */
	stoppedByUser: z.boolean(),
});
export type OrchestratorTaskRecord = z.infer<typeof orchestratorTaskRecordSchema>;

const orchestratorStoreSchema = z.object({
	enabled: z.boolean(),
	tasks: z.record(z.string(), orchestratorTaskRecordSchema),
});
export type OrchestratorStore = z.infer<typeof orchestratorStoreSchema>;

const EMPTY_STORE: OrchestratorStore = { enabled: false, tasks: {} };

export async function readOrchestratorStore(workspaceDirectoryPath: string): Promise<OrchestratorStore> {
	return await readStateFile(
		join(workspaceDirectoryPath, ORCHESTRATOR_FILENAME),
		orchestratorStoreSchema,
		EMPTY_STORE,
	);
}

export async function updateOrchestratorStore<R>(
	workspaceDirectoryPath: string,
	update: (state: OrchestratorStore) => { state: OrchestratorStore; value: R; save?: boolean },
): Promise<R> {
	return await updateStateFile(
		join(workspaceDirectoryPath, ORCHESTRATOR_FILENAME),
		orchestratorStoreSchema,
		EMPTY_STORE,
		update,
	);
}

/** What the board and the CLI are shown. */
export function toRuntimeOrchestratorState(store: OrchestratorStore): RuntimeOrchestratorState {
	return {
		enabled: store.enabled,
		tasks: Object.fromEntries(
			Object.entries(store.tasks).map(([taskId, { status, reason, description, since, actions }]) => [
				taskId,
				{ status, reason, description, since, actions },
			]),
		),
	};
}

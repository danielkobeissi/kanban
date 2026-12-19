// Starts what the runtime server runs for project indications: the scheduler, the approval
// requests shown on the board, and the fingerprints used to hide leaked secret values.
import type { RuntimeIndicationApproval } from "../core/api-contract";
import { listWorkspaceIndexEntries } from "../state/workspace-state";
import { getIndicationApprovalRegistry } from "./indication-approvals";
import { getRuntimeIndicationScheduler } from "./runtime-indication-scheduler";
import { preloadLocalSecretFingerprints } from "./secret-leak-registry";

export interface RuntimeIndicationServicesDependencies {
	broadcastApprovals: (workspaceId: string, approvals: RuntimeIndicationApproval[]) => void;
	warn: (message: string) => void;
}

export interface RuntimeIndicationServices {
	stop: () => void;
}

export function startRuntimeIndicationServices(deps: RuntimeIndicationServicesDependencies): RuntimeIndicationServices {
	const scheduler = getRuntimeIndicationScheduler(deps.warn);
	scheduler.start();
	const approvals = getIndicationApprovalRegistry();
	const unsubscribeApprovals = approvals.onChange(deps.broadcastApprovals);
	void listWorkspaceIndexEntries()
		.then((workspaces) =>
			preloadLocalSecretFingerprints(
				workspaces.map((workspace) => workspace.workspaceId),
				deps.warn,
			),
		)
		.catch((error: unknown) => {
			deps.warn(`Could not prepare secret redaction: ${error instanceof Error ? error.message : String(error)}`);
		});
	return {
		stop: () => {
			scheduler.stop();
			unsubscribeApprovals();
			approvals.close();
		},
	};
}

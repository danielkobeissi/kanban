// The browser's view of a project's indications. Responses never carry secret material, and errors
// are reduced to their message so a stack trace cannot echo a submitted value.
import type {
	RuntimeIndicationApprovalRequest,
	RuntimeIndicationApprovalResult,
	RuntimeIndicationSecretCheckRequest,
	RuntimeIndicationSecretCheckResponse,
	RuntimeProjectIndicationsResponse,
	RuntimeProjectIndicationsSaveRequest,
	RuntimeProjectIndicationsSaveResponse,
} from "../core/api-contract";
import { getIndicationApprovalRegistry, type IndicationApprovalRegistry } from "./indication-approvals";
import {
	checkIndicationSecret,
	listProjectIndications,
	readIndicationRuns,
	saveProjectIndications,
} from "./indications-store";
import { getOrCreateSecretsKey, readSecretsKeyStoreName } from "./secrets-key";

const RUNS_IN_RESPONSE = 50;

export async function loadProjectIndicationsResponse(workspaceId: string): Promise<RuntimeProjectIndicationsResponse> {
	return {
		indications: await listProjectIndications(workspaceId),
		runs: (await readIndicationRuns(workspaceId)).slice(-RUNS_IN_RESPONSE).reverse(),
		keyStore: await readSecretsKeyStoreName(),
	};
}

export async function saveProjectIndicationsResponse(
	workspaceId: string,
	request: RuntimeProjectIndicationsSaveRequest,
	getKey: () => Promise<Buffer> = () => getOrCreateSecretsKey(),
): Promise<RuntimeProjectIndicationsSaveResponse> {
	try {
		const result = await saveProjectIndications(workspaceId, request.indications, getKey);
		return {
			ok: true,
			indications: result.indications,
			keyStore: await readSecretsKeyStoreName(),
			warnings: result.warnings,
		};
	} catch (error) {
		return {
			ok: false,
			indications: await listProjectIndications(workspaceId).catch(() => []),
			keyStore: await readSecretsKeyStoreName().catch(() => null),
			warnings: [],
			error: error instanceof Error ? error.message : "The indications could not be saved.",
		};
	}
}

/** Reads a saved secret (from Kanban's store or its vault) to prove it works. The value is not returned. */
export async function checkProjectIndicationSecret(
	workspaceId: string,
	request: RuntimeIndicationSecretCheckRequest,
	getKey: () => Promise<Buffer> = () => getOrCreateSecretsKey(),
): Promise<RuntimeIndicationSecretCheckResponse> {
	try {
		await checkIndicationSecret(workspaceId, request.indicationId, request.name, { getKey });
		return { ok: true };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : "The secret could not be read." };
	}
}

/**
 * Called by `kanban indications exec` before it reads any secret. Waits for the user when the
 * indication asks for approval; otherwise allows at once.
 */
export async function requestIndicationApproval(
	workspaceId: string,
	request: RuntimeIndicationApprovalRequest,
	registry: IndicationApprovalRegistry = getIndicationApprovalRegistry(),
): Promise<RuntimeIndicationApprovalResult> {
	const indication = (await listProjectIndications(workspaceId)).find(
		(candidate) => candidate.id === request.indicationId,
	);
	if (!indication) {
		return { approved: false, reason: `This project has no indication "${request.indicationId}".` };
	}
	if (!indication.requireApproval) {
		return { approved: true, reason: null };
	}
	return await registry.request({
		workspaceId,
		indicationId: indication.id,
		indicationTitle: indication.title,
		taskId: request.taskId,
		command: request.command,
		secretNames: indication.secrets.map((secret) => secret.name),
	});
}

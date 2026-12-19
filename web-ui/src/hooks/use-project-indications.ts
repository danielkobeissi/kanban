// Loads and saves the selected project's indications. Secret values typed in the form are sent once
// on save and then dropped from state; the server never sends them back.
import { useCallback, useEffect, useState } from "react";

import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type {
	RuntimeIndicationAudience,
	RuntimeIndicationRunRecord,
	RuntimeIndicationSchedule,
	RuntimeIndicationSecretCheckResponse,
	RuntimeIndicationSecretKind,
	RuntimeProjectIndication,
	RuntimeProjectIndicationInput,
} from "@/runtime/types";

export interface IndicationSecretDraft {
	key: string;
	name: string;
	description: string;
	kind: RuntimeIndicationSecretKind;
	/** "local": Kanban keeps the value encrypted. "vault": Kanban keeps only a reference to it. */
	source: "local" | "vault";
	/** The vault reference, when the source is a vault. */
	ref: string;
	/** A newly typed value; empty keeps the saved one. */
	value: string;
	/** Whether the server already holds a value under this name. */
	saved: boolean;
}

export interface IndicationDraft {
	key: string;
	id?: string;
	title: string;
	whenToUse: string;
	instructions: string;
	audience: RuntimeIndicationAudience;
	requireApproval: boolean;
	secrets: IndicationSecretDraft[];
	schedule: RuntimeIndicationSchedule | null;
}

let draftCounter = 0;
export function nextDraftKey(prefix: string): string {
	draftCounter += 1;
	return `${prefix}-${draftCounter}`;
}

export function toIndicationDraft(indication: RuntimeProjectIndication): IndicationDraft {
	return {
		key: indication.id,
		id: indication.id,
		title: indication.title,
		whenToUse: indication.whenToUse,
		instructions: indication.instructions,
		audience: { ...indication.audience },
		requireApproval: indication.requireApproval,
		secrets: indication.secrets.map((secret) => ({
			key: `${indication.id}:${secret.name}`,
			name: secret.name,
			description: secret.description,
			kind: secret.kind,
			source: secret.source,
			ref: secret.ref ?? "",
			value: "",
			saved: true,
		})),
		schedule: indication.schedule,
	};
}

export function toIndicationInput(draft: IndicationDraft): RuntimeProjectIndicationInput {
	return {
		...(draft.id ? { id: draft.id } : {}),
		title: draft.title,
		whenToUse: draft.whenToUse,
		instructions: draft.instructions,
		audience: draft.audience,
		requireApproval: draft.requireApproval,
		secrets: draft.secrets.map((secret) => ({
			name: secret.name.trim(),
			description: secret.description,
			kind: secret.kind,
			...(secret.source === "vault" ? { ref: secret.ref.trim() } : secret.value ? { value: secret.value } : {}),
		})),
		schedule: draft.schedule,
	};
}

export function createIndicationDraft(): IndicationDraft {
	return {
		key: nextDraftKey("indication"),
		title: "",
		whenToUse: "",
		instructions: "",
		audience: { taskAgent: true, kanbanAgent: false, planner: true, reviewer: true },
		requireApproval: false,
		secrets: [],
		schedule: null,
	};
}

export function useProjectIndications(open: boolean, workspaceId: string | null) {
	const [drafts, setDrafts] = useState<IndicationDraft[]>([]);
	const [runs, setRuns] = useState<RuntimeIndicationRunRecord[]>([]);
	const [keyStore, setKeyStore] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	/** Saving replaces the whole list, so nothing may be edited before the saved list was read. */
	const [hasLoaded, setHasLoaded] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [warnings, setWarnings] = useState<string[]>([]);
	const [dirty, setDirty] = useState(false);

	const load = useCallback(async () => {
		if (!workspaceId) {
			setDrafts([]);
			setRuns([]);
			return;
		}
		setIsLoading(true);
		setHasLoaded(false);
		try {
			const response = await getRuntimeTrpcClient(workspaceId).workspace.getIndications.query();
			setDrafts(response.indications.map(toIndicationDraft));
			setRuns(response.runs);
			setHasLoaded(true);
			setKeyStore(response.keyStore);
			setError(null);
			setDirty(false);
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		} finally {
			setIsLoading(false);
		}
	}, [workspaceId]);

	useEffect(() => {
		if (open) {
			void load();
		}
	}, [open, load]);

	const update = useCallback((next: IndicationDraft[]) => {
		setDrafts(next);
		setDirty(true);
	}, []);

	const save = useCallback(async (): Promise<boolean> => {
		if (!workspaceId) {
			return false;
		}
		setIsSaving(true);
		try {
			const response = await getRuntimeTrpcClient(workspaceId).workspace.saveIndications.mutate({
				indications: drafts.map(toIndicationInput),
			});
			setWarnings(response.warnings);
			if (!response.ok) {
				setError(response.error ?? "The indications could not be saved.");
				return false;
			}
			// Typed secret values are dropped here: the saved list only says a value is set.
			setDrafts(response.indications.map(toIndicationDraft));
			setKeyStore(response.keyStore);
			setError(null);
			setDirty(false);
			return true;
		} catch (saveError) {
			setError(saveError instanceof Error ? saveError.message : String(saveError));
			return false;
		} finally {
			setIsSaving(false);
		}
	}, [drafts, workspaceId]);

	const runNow = useCallback(
		async (indicationId: string): Promise<RuntimeIndicationRunRecord | null> => {
			if (!workspaceId) {
				return null;
			}
			const response = await getRuntimeTrpcClient(workspaceId).workspace.runIndicationNow.mutate({ indicationId });
			if (response.run) {
				const run = response.run;
				setRuns((current) => [run, ...current]);
			}
			if (!response.ok) {
				setError(response.error ?? "The run could not start.");
			}
			return response.run;
		},
		[workspaceId],
	);

	const checkSecret = useCallback(
		async (indicationId: string, name: string): Promise<RuntimeIndicationSecretCheckResponse> => {
			if (!workspaceId) {
				return { ok: false, error: "Open a project first." };
			}
			try {
				return await getRuntimeTrpcClient(workspaceId).workspace.checkIndicationSecret.mutate({
					indicationId,
					name,
				});
			} catch (checkError) {
				return { ok: false, error: checkError instanceof Error ? checkError.message : String(checkError) };
			}
		},
		[workspaceId],
	);

	return {
		checkSecret,
		drafts,
		runs,
		keyStore,
		isLoading,
		hasLoaded,
		isSaving,
		error,
		warnings,
		dirty,
		update,
		save,
		runNow,
		reload: load,
	};
}

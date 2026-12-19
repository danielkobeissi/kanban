import { CalendarClock, Plus, Save } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";

import { IndicationEditor } from "@/components/shared/indication-editor";
import { createDefaultSchedule } from "@/components/shared/indication-schedule-editor";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { createIndicationDraft, type IndicationDraft, useProjectIndications } from "@/hooks/use-project-indications";
import type { RuntimeIndicationRunRecord } from "@/runtime/types";

export type ProjectIndicationKind = "indication" | "schedule";

function createDraftOfKind(kind: ProjectIndicationKind): IndicationDraft {
	const draft = createIndicationDraft();
	return kind === "schedule" ? { ...draft, schedule: createDefaultSchedule("") } : draft;
}

const OUTCOME_LABELS: Record<RuntimeIndicationRunRecord["outcome"], string> = {
	started: "Started",
	skipped: "Skipped",
	failed: "Failed",
};
const OUTCOME_CLASSES: Record<RuntimeIndicationRunRecord["outcome"], string> = {
	started: "text-status-green",
	skipped: "text-status-orange",
	failed: "text-status-red",
};

function formatRunTime(at: string): string {
	return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function describeRun(run: RuntimeIndicationRunRecord): string {
	const trigger = run.trigger === "manual" ? "run now" : "scheduled";
	return `${OUTCOME_LABELS[run.outcome]} (${trigger}) ${formatRunTime(run.at)}${run.message ? `: ${run.message}` : ""}`;
}

export function ProjectIndicationsSettingsSection({
	open,
	workspaceId,
	disabled,
	startWith,
	onDirtyChange,
}: {
	open: boolean;
	workspaceId: string | null;
	disabled: boolean;
	/** Shows a blank one of this kind once loaded, when the project has none yet. */
	startWith?: ProjectIndicationKind;
	onDirtyChange?: (dirty: boolean) => void;
}): React.ReactElement {
	const indications = useProjectIndications(open, workspaceId);
	const { drafts, dirty, hasLoaded, update } = indications;
	const controlsDisabled = disabled || !workspaceId || !hasLoaded || indications.isSaving;
	const hasStartedRef = useRef(false);

	useEffect(() => {
		if (!startWith || !hasLoaded || hasStartedRef.current) {
			return;
		}
		hasStartedRef.current = true;
		const hasOne = startWith === "schedule" ? drafts.some((draft) => draft.schedule) : drafts.length > 0;
		if (!hasOne) {
			update([...drafts, createDraftOfKind(startWith)]);
		}
	}, [drafts, hasLoaded, startWith, update]);

	useEffect(() => {
		onDirtyChange?.(dirty);
		// Only a change of `dirty` matters, not a new callback.
	}, [dirty]);

	const lastRunById = useMemo(() => {
		const byId = new Map<string, RuntimeIndicationRunRecord>();
		for (const run of indications.runs) {
			if (!byId.has(run.indicationId)) {
				byId.set(run.indicationId, run);
			}
		}
		return byId;
	}, [indications.runs]);
	const titleById = useMemo(
		() => new Map(indications.drafts.flatMap((draft) => (draft.id ? [[draft.id, draft.title] as const] : []))),
		[indications.drafts],
	);

	if (!workspaceId) {
		return (
			<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-4 text-[13px] text-text-secondary">
				Open a project to set its indications.
			</div>
		);
	}

	return (
		<div className="mb-4">
			<p className="text-text-secondary text-[13px] mt-0 mb-2">
				Instructions agents use in specific scenarios, such as reaching the production server. Kept outside the
				repository. Secrets are kept in your vault (Azure Key Vault, 1Password, HashiCorp Vault, AWS Secrets
				Manager) or encrypted
				{indications.keyStore ? ` with a key held by ${indications.keyStore}` : " with a key held by your system"},
				are never shown again, and reach agents only as environment variables of a{" "}
				<code>kanban indications exec</code> command, with their values hidden in its output.
			</p>
			{indications.isLoading ? <Spinner size={16} /> : null}
			{indications.drafts.map((draft, index) => {
				const lastRun = draft.id ? lastRunById.get(draft.id) : undefined;
				return (
					<IndicationEditor
						key={draft.key}
						draft={draft}
						disabled={controlsDisabled}
						canRunNow={Boolean(draft.id) && !indications.dirty}
						lastRunLabel={lastRun ? `Last run: ${describeRun(lastRun)}` : null}
						onCheckSecret={
							draft.id && !indications.dirty ? (name) => indications.checkSecret(draft.id ?? "", name) : null
						}
						onChange={(next) =>
							indications.update(indications.drafts.map((candidate, at) => (at === index ? next : candidate)))
						}
						onRemove={() => indications.update(indications.drafts.filter((_, at) => at !== index))}
						onRunNow={() => {
							if (draft.id) {
								void indications.runNow(draft.id);
							}
						}}
					/>
				);
			})}
			{indications.error ? <p className="text-status-red text-[12px] my-2">{indications.error}</p> : null}
			{indications.warnings.map((warning) => (
				<p key={warning} className="text-status-orange text-[12px] my-1">
					{warning}
				</p>
			))}
			<div className="flex items-center gap-2">
				<Button
					variant="ghost"
					size="sm"
					icon={<Plus size={14} />}
					disabled={controlsDisabled}
					onClick={() => update([...drafts, createDraftOfKind("indication")])}
				>
					Add indication
				</Button>
				<Button
					variant="ghost"
					size="sm"
					icon={<CalendarClock size={14} />}
					disabled={controlsDisabled}
					onClick={() => update([...drafts, createDraftOfKind("schedule")])}
				>
					Add scheduled instructions
				</Button>
				<Button
					variant="primary"
					size="sm"
					icon={<Save size={14} />}
					disabled={controlsDisabled || !indications.dirty}
					onClick={() => void indications.save()}
				>
					{indications.isSaving ? "Saving…" : "Save indications"}
				</Button>
				{indications.dirty ? <span className="text-[11px] text-text-tertiary">Unsaved changes</span> : null}
			</div>
			{indications.runs.length > 0 ? (
				<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mt-3">
					<h6 className="text-[12px] font-semibold uppercase tracking-wider text-text-secondary m-0 mb-2">
						Recent runs
					</h6>
					<ul className="m-0 p-0 list-none flex flex-col gap-1">
						{indications.runs.slice(0, 10).map((run) => (
							<li key={`${run.at}-${run.indicationId}`} className="text-[12px] text-text-secondary">
								<span className={OUTCOME_CLASSES[run.outcome]}>{OUTCOME_LABELS[run.outcome]}</span>{" "}
								{titleById.get(run.indicationId) ?? run.indicationId},{" "}
								{run.trigger === "manual" ? "run now" : "scheduled"}, {formatRunTime(run.at)}
								{run.message ? `: ${run.message}` : ""}
							</li>
						))}
					</ul>
				</div>
			) : null}
		</div>
	);
}

import * as RadixSwitch from "@radix-ui/react-switch";
import { getRuntimeAgentCatalogEntry } from "@runtime-agent-catalog";
import type React from "react";

import { TaskStateHooksSettingsSection } from "@/components/shared/task-state-hooks-settings-section";
import { NativeSelect } from "@/components/ui/native-select";
import type {
	RuntimeTaskDefaultsSettings,
	RuntimeWorkflowAgentsSettings,
	RuntimeWorkflowStageAgentId,
	RuntimeWorkflowStageSettings,
} from "@/runtime/types";

const WORKFLOW_STAGE_AGENT_IDS: readonly RuntimeWorkflowStageAgentId[] = ["claude", "codex", "droid"];
const REVIEWER_MAX_ROUNDS_OPTIONS = [1, 2, 3, 4, 5] as const;
const FALLBACK_TASK_DEFAULTS: RuntimeTaskDefaultsSettings = { autoReviewEnabled: false, autoReviewMode: "commit" };

const MODEL_PLACEHOLDER_BY_AGENT_ID: Record<RuntimeWorkflowStageAgentId, string> = {
	claude: "e.g. opus (empty = CLI default)",
	codex: "e.g. gpt-5.5 (empty = CLI default)",
	droid: "model id (empty = CLI default)",
};

interface WorkflowStageFieldsProps {
	title: string;
	description: string;
	stage: RuntimeWorkflowStageSettings;
	installedAgentIds: ReadonlySet<string>;
	disabled: boolean;
	onChange: (next: RuntimeWorkflowStageSettings) => void;
	children?: React.ReactNode;
}

function WorkflowStageFields({
	title,
	description,
	stage,
	installedAgentIds,
	disabled,
	onChange,
	children,
}: WorkflowStageFieldsProps): React.ReactElement {
	const fieldsDisabled = disabled || !stage.enabled;
	const agentInstalled = installedAgentIds.has(stage.agentId);
	return (
		<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-4">
			<div className="flex items-center gap-2">
				<RadixSwitch.Root
					checked={stage.enabled}
					disabled={disabled}
					onCheckedChange={(enabled) => onChange({ ...stage, enabled })}
					className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
				>
					<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
				</RadixSwitch.Root>
				<span className="text-[13px] font-medium text-text-primary">{title}</span>
			</div>
			<p className="text-text-secondary text-[13px] mt-2 mb-3">{description}</p>
			<div className="flex flex-wrap items-center gap-2">
				<NativeSelect
					value={stage.agentId}
					onChange={(event) => onChange({ ...stage, agentId: event.target.value as RuntimeWorkflowStageAgentId })}
					disabled={fieldsDisabled}
					style={{ minWidth: 180 }}
				>
					{WORKFLOW_STAGE_AGENT_IDS.map((agentId) => (
						<option key={agentId} value={agentId}>
							{getRuntimeAgentCatalogEntry(agentId)?.label ?? agentId}
						</option>
					))}
				</NativeSelect>
				<input
					type="text"
					value={stage.model}
					onChange={(event) => onChange({ ...stage, model: event.target.value })}
					placeholder={MODEL_PLACEHOLDER_BY_AGENT_ID[stage.agentId]}
					disabled={fieldsDisabled}
					spellCheck={false}
					className="h-8 min-w-[240px] flex-1 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary font-mono placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40"
				/>
				{children}
			</div>
			{stage.enabled && !agentInstalled ? (
				<p className="text-status-orange text-[13px] mt-2 mb-0">
					{getRuntimeAgentCatalogEntry(stage.agentId)?.binary ?? stage.agentId} was not found on PATH.
				</p>
			) : null}
		</div>
	);
}

export function WorkflowAgentsSettingsSection({
	value,
	installedAgentIds,
	disabled,
	onChange,
}: {
	value: RuntimeWorkflowAgentsSettings;
	installedAgentIds: ReadonlySet<string>;
	disabled: boolean;
	onChange: (next: RuntimeWorkflowAgentsSettings) => void;
}): React.ReactElement {
	return (
		<>
			<WorkflowStageFields
				title="Planner"
				description="Before the task agent starts, a planner agent reads the code and writes an implementation plan. The task agent starts with the task and that plan."
				stage={value.planner}
				installedAgentIds={installedAgentIds}
				disabled={disabled}
				onChange={(planner) => onChange({ ...value, planner })}
			/>
			<WorkflowStageFields
				title="Reviewer"
				description="Every task that reaches Review is checked by a reviewer agent. If it requests changes, its feedback goes back to the task agent. With Auto-commit or Auto-PR, the commit or PR only happens once it approves; otherwise the approved task waits in Review for you."
				stage={value.reviewer}
				installedAgentIds={installedAgentIds}
				disabled={disabled}
				onChange={(stage) => onChange({ ...value, reviewer: { ...value.reviewer, ...stage } })}
			>
				<NativeSelect
					value={String(value.reviewer.maxRounds)}
					onChange={(event) =>
						onChange({ ...value, reviewer: { ...value.reviewer, maxRounds: Number(event.target.value) } })
					}
					disabled={disabled || !value.reviewer.enabled}
					style={{ minWidth: 150 }}
				>
					{REVIEWER_MAX_ROUNDS_OPTIONS.map((rounds) => (
						<option key={rounds} value={rounds}>
							{rounds === 1 ? "1 review round" : `${rounds} review rounds`}
						</option>
					))}
				</NativeSelect>
			</WorkflowStageFields>
			<TaskDefaultsFields
				value={value.taskDefaults ?? FALLBACK_TASK_DEFAULTS}
				disabled={disabled}
				onChange={(taskDefaults) => onChange({ ...value, taskDefaults })}
			/>
			<TaskStateHooksSettingsSection
				hooks={value.stateHooks ?? []}
				disabled={disabled}
				onChange={(stateHooks) => onChange({ ...value, stateHooks })}
			/>
		</>
	);
}

function TaskDefaultsFields({
	value,
	disabled,
	onChange,
}: {
	value: RuntimeTaskDefaultsSettings;
	disabled: boolean;
	onChange: (next: RuntimeTaskDefaultsSettings) => void;
}): React.ReactElement {
	return (
		<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-4">
			<div className="flex items-center gap-2">
				<RadixSwitch.Root
					checked={value.autoReviewEnabled}
					disabled={disabled}
					onCheckedChange={(autoReviewEnabled) => onChange({ ...value, autoReviewEnabled })}
					className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
				>
					<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
				</RadixSwitch.Root>
				<span className="text-[13px] font-medium text-text-primary">Auto-commit new tasks by default</span>
			</div>
			<p className="text-text-secondary text-[13px] mt-2 mb-3">
				New tasks start with this setting, including tasks the Kanban Agent creates. You can still change it on each
				task.
			</p>
			<NativeSelect
				value={value.autoReviewMode}
				onChange={(event) => onChange({ ...value, autoReviewMode: event.target.value === "pr" ? "pr" : "commit" })}
				disabled={disabled || !value.autoReviewEnabled}
				style={{ minWidth: 180 }}
			>
				<option value="commit">Make commit</option>
				<option value="pr">Make PR</option>
			</NativeSelect>
		</div>
	);
}

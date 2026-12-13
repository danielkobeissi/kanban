import * as RadixSwitch from "@radix-ui/react-switch";
import { Plus, Trash2 } from "lucide-react";
import type React from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { RuntimeTaskState, RuntimeTaskStateHook, RuntimeTaskStateHookPhase } from "@/runtime/types";

const TASK_STATE_OPTIONS: ReadonlyArray<{ value: RuntimeTaskState; label: string }> = [
	{ value: "backlog", label: "Backlog" },
	{ value: "in_progress", label: "In Progress" },
	{ value: "review", label: "Review" },
	{ value: "done", label: "Done" },
];
// Before hooks can only stop a move where it has not happened yet: starting a task and moving it to Done.
const STATES_WITH_BEFORE_HOOKS: ReadonlySet<RuntimeTaskState> = new Set(["in_progress", "done"]);
const DEFAULT_HOOK_TIMEOUT_SECONDS = 60;

function createHook(): RuntimeTaskStateHook {
	return {
		id: `hook-${Date.now().toString(36)}`,
		state: "done",
		phase: "after",
		command: "",
		enabled: true,
		timeoutSeconds: DEFAULT_HOOK_TIMEOUT_SECONDS,
	};
}

function TaskStateHookRow({
	hook,
	disabled,
	onChange,
	onRemove,
}: {
	hook: RuntimeTaskStateHook;
	disabled: boolean;
	onChange: (next: RuntimeTaskStateHook) => void;
	onRemove: () => void;
}): React.ReactElement {
	const fieldsDisabled = disabled || !hook.enabled;
	const canRunBefore = STATES_WITH_BEFORE_HOOKS.has(hook.state);
	return (
		<div className="flex flex-wrap items-center gap-2 py-2 border-t border-border first:border-t-0">
			<RadixSwitch.Root
				checked={hook.enabled}
				disabled={disabled}
				onCheckedChange={(enabled) => onChange({ ...hook, enabled })}
				aria-label="Hook enabled"
				className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
			>
				<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
			</RadixSwitch.Root>
			<NativeSelect
				value={hook.phase}
				onChange={(event) => onChange({ ...hook, phase: event.target.value as RuntimeTaskStateHookPhase })}
				disabled={fieldsDisabled}
				aria-label="When the hook runs"
				style={{ minWidth: 90 }}
			>
				<option value="before" disabled={!canRunBefore}>
					Before
				</option>
				<option value="after">After</option>
			</NativeSelect>
			<NativeSelect
				value={hook.state}
				onChange={(event) => {
					const state = event.target.value as RuntimeTaskState;
					onChange({ ...hook, state, phase: STATES_WITH_BEFORE_HOOKS.has(state) ? hook.phase : "after" });
				}}
				disabled={fieldsDisabled}
				aria-label="Task state"
				style={{ minWidth: 130 }}
			>
				{TASK_STATE_OPTIONS.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</NativeSelect>
			<input
				type="text"
				value={hook.command}
				onChange={(event) => onChange({ ...hook, command: event.target.value })}
				placeholder="Shell command, e.g. npm test"
				disabled={fieldsDisabled}
				spellCheck={false}
				aria-label="Hook command"
				className="h-8 min-w-[220px] flex-1 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary font-mono placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40"
			/>
			<input
				type="number"
				min={1}
				max={600}
				value={hook.timeoutSeconds}
				onChange={(event) =>
					onChange({
						...hook,
						timeoutSeconds: Math.max(1, Number(event.target.value) || DEFAULT_HOOK_TIMEOUT_SECONDS),
					})
				}
				disabled={fieldsDisabled}
				aria-label="Timeout in seconds"
				title="Timeout in seconds"
				className="h-8 w-20 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary focus:border-border-focus focus:outline-none disabled:opacity-40"
			/>
			<span className="text-text-tertiary text-[12px]">s</span>
			<Button
				variant="ghost"
				size="sm"
				icon={<Trash2 size={14} />}
				onClick={onRemove}
				disabled={disabled}
				aria-label="Remove hook"
			/>
		</div>
	);
}

export function TaskStateHooksSettingsSection({
	hooks,
	disabled,
	onChange,
}: {
	hooks: readonly RuntimeTaskStateHook[];
	disabled: boolean;
	onChange: (next: RuntimeTaskStateHook[]) => void;
}): React.ReactElement {
	const updateHook = (index: number, next: RuntimeTaskStateHook) => {
		onChange(hooks.map((hook, hookIndex) => (hookIndex === index ? next : hook)));
	};
	return (
		<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-4">
			<span className="text-[13px] font-medium text-text-primary">Task state hooks</span>
			<p className="text-text-secondary text-[13px] mt-2 mb-2">
				Shell commands that run in the project folder when a task changes state. A failing <em>before</em> hook
				stops the move (only for In Progress, when a task starts, and Done). A failing <em>after</em> hook only
				shows a warning in the Kanban log. Hooks get <code>KANBAN_TASK_ID</code>, <code>KANBAN_TASK_TITLE</code>,{" "}
				<code>KANBAN_FROM_STATE</code>, <code>KANBAN_TO_STATE</code>, <code>KANBAN_HOOK_PHASE</code>,{" "}
				<code>KANBAN_TASK_WORKTREE</code> and <code>KANBAN_PROJECT_PATH</code>.
			</p>
			{hooks.map((hook, index) => (
				<TaskStateHookRow
					key={hook.id}
					hook={hook}
					disabled={disabled}
					onChange={(next) => updateHook(index, next)}
					onRemove={() => onChange(hooks.filter((_, hookIndex) => hookIndex !== index))}
				/>
			))}
			<Button
				variant="default"
				size="sm"
				icon={<Plus size={14} />}
				onClick={() => onChange([...hooks, createHook()])}
				disabled={disabled}
				className="mt-2"
			>
				Add hook
			</Button>
		</div>
	);
}

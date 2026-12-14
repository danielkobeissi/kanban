import * as RadixSwitch from "@radix-ui/react-switch";
import { Plus, Trash2 } from "lucide-react";
import type React from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type {
	RuntimeTaskState,
	RuntimeTaskStateHook,
	RuntimeTaskStateHookPhase,
	RuntimeTaskStateHookTarget,
	RuntimeTaskStateHookType,
} from "@/runtime/types";

const TASK_STATE_OPTIONS: ReadonlyArray<{ value: RuntimeTaskState; label: string }> = [
	{ value: "backlog", label: "Backlog" },
	{ value: "in_progress", label: "In Progress" },
	{ value: "review", label: "Review" },
	{ value: "done", label: "Done" },
];
// Before hooks stop a move that has not happened yet: starting a task, and moving it to Review or Done.
const STATES_WITH_BEFORE_HOOKS: ReadonlySet<RuntimeTaskState> = new Set(["in_progress", "review", "done"]);
const STATES_WITH_BEFORE_INSTRUCTIONS: ReadonlySet<RuntimeTaskState> = new Set(["review", "done"]);
const DEFAULT_HOOK_TIMEOUT_SECONDS = 60;
// A task agent can take an instruction when it starts, before or after Review, and before Done. Any
// other instruction goes to the Kanban Agent.
function canTaskAgentTake(state: RuntimeTaskState, phase: RuntimeTaskStateHookPhase): boolean {
	return (
		state === "review" || (state === "in_progress" && phase === "before") || (state === "done" && phase === "before")
	);
}

// Changing the type, target or state can leave a combination that cannot work; this repairs it.
function toSupportedHook(hook: RuntimeTaskStateHook): RuntimeTaskStateHook {
	if (hook.type !== "instruction") {
		return STATES_WITH_BEFORE_HOOKS.has(hook.state) ? hook : { ...hook, phase: "after" };
	}
	if (hook.target === "kanban_agent") {
		return STATES_WITH_BEFORE_INSTRUCTIONS.has(hook.state) ? hook : { ...hook, phase: "after" };
	}
	if (hook.state === "in_progress") {
		return { ...hook, phase: "before" };
	}
	if (hook.state === "backlog") {
		return { ...hook, state: "review" };
	}
	return canTaskAgentTake(hook.state, hook.phase) ? hook : { ...hook, phase: "before" };
}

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
	const isInstruction = hook.type === "instruction";
	const isTaskAgentInstruction = isInstruction && hook.target !== "kanban_agent";
	const canRunBefore =
		STATES_WITH_BEFORE_HOOKS.has(hook.state) &&
		!(isInstruction && !isTaskAgentInstruction && hook.state === "in_progress");
	const canRunAfter = !(isTaskAgentInstruction && hook.state === "in_progress");
	// Picking a phase or state the task agent cannot take hands the instruction to the Kanban Agent.
	const changeTiming = (state: RuntimeTaskState, phase: RuntimeTaskStateHookPhase) => {
		const needsKanbanAgent = isTaskAgentInstruction && state !== "in_progress" && !canTaskAgentTake(state, phase);
		onChange(toSupportedHook({ ...hook, state, phase, ...(needsKanbanAgent ? { target: "kanban_agent" } : {}) }));
	};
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
				value={hook.type ?? "command"}
				onChange={(event) => {
					const type = event.target.value as RuntimeTaskStateHookType;
					onChange(toSupportedHook({ ...hook, type, target: hook.target ?? "task_agent" }));
				}}
				disabled={fieldsDisabled}
				aria-label="Hook type"
				style={{ minWidth: 150 }}
			>
				<option value="command">Shell command</option>
				<option value="instruction">LLM instruction</option>
			</NativeSelect>
			{isInstruction ? (
				<NativeSelect
					value={hook.target ?? "task_agent"}
					onChange={(event) =>
						onChange(toSupportedHook({ ...hook, target: event.target.value as RuntimeTaskStateHookTarget }))
					}
					disabled={fieldsDisabled}
					aria-label="Agent that gets the instruction"
					style={{ minWidth: 130 }}
				>
					<option value="task_agent">Task agent</option>
					<option value="kanban_agent">Kanban Agent</option>
				</NativeSelect>
			) : null}
			<NativeSelect
				value={hook.phase}
				onChange={(event) => changeTiming(hook.state, event.target.value as RuntimeTaskStateHookPhase)}
				disabled={fieldsDisabled}
				aria-label="When the hook runs"
				style={{ minWidth: 90 }}
			>
				<option value="before" disabled={!canRunBefore}>
					Before
				</option>
				<option value="after" disabled={!canRunAfter}>
					{isTaskAgentInstruction && hook.state === "done" ? "After (Kanban Agent)" : "After"}
				</option>
			</NativeSelect>
			<NativeSelect
				value={hook.state}
				onChange={(event) => changeTiming(event.target.value as RuntimeTaskState, hook.phase)}
				disabled={fieldsDisabled}
				aria-label="Task state"
				style={{ minWidth: 130 }}
			>
				{TASK_STATE_OPTIONS.map((option) => (
					<option key={option.value} value={option.value}>
						{isTaskAgentInstruction &&
						option.value !== "in_progress" &&
						!canTaskAgentTake(option.value, hook.phase)
							? `${option.label} (Kanban Agent)`
							: option.label}
					</option>
				))}
			</NativeSelect>
			{isInstruction ? (
				<textarea
					value={hook.instruction ?? ""}
					onChange={(event) => onChange({ ...hook, instruction: event.target.value })}
					placeholder="What the agent should do, e.g. Update the changelog for this change."
					disabled={fieldsDisabled}
					rows={2}
					aria-label="Instruction for the agent"
					className="min-h-8 w-full rounded-md border border-border bg-surface-2 px-2 py-1 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40 resize-y"
				/>
			) : (
				<>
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
				</>
			)}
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
				Run a shell command, or send an instruction to an agent, when a task changes state. Commands run in the
				project folder; a failing <em>before</em> command stops the move (not for Backlog). They get{" "}
				<code>KANBAN_TASK_ID</code>, <code>KANBAN_TASK_TITLE</code>, <code>KANBAN_FROM_STATE</code>,{" "}
				<code>KANBAN_TO_STATE</code>, <code>KANBAN_TASK_WORKTREE</code> and <code>KANBAN_PROJECT_PATH</code>.
			</p>
			<p className="text-text-secondary text-[13px] mt-0 mb-2">
				An instruction for the task agent is added to its starting prompt (before In Progress), or sent before or
				after Review, or before Done. Before Review and before Done, the move waits for the agent to work on it; for
				Done, move the task again once it finishes. One for the Kanban Agent is sent if its panel has a running
				session, and never holds a move. Each instruction is sent once per task.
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

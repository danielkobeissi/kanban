import * as RadixSwitch from "@radix-ui/react-switch";
import type React from "react";

import { NativeSelect } from "@/components/ui/native-select";
import type { RuntimeAgentId, RuntimeIndicationCadence, RuntimeIndicationSchedule } from "@/runtime/types";

const AGENT_OPTIONS: ReadonlyArray<{ value: RuntimeAgentId; label: string }> = [
	{ value: "claude", label: "Claude Code" },
	{ value: "cline", label: "Cline" },
	{ value: "codex", label: "OpenAI Codex" },
	{ value: "gemini", label: "Gemini CLI" },
	{ value: "opencode", label: "OpenCode" },
	{ value: "droid", label: "Droid" },
	{ value: "kiro", label: "Kiro" },
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const INPUT_CLASS =
	"rounded-md border border-border bg-surface-2 px-2 h-8 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40";

export function createDefaultSchedule(prompt: string): RuntimeIndicationSchedule {
	return {
		enabled: true,
		cadence: { kind: "daily", time: "03:00", weekdays: [] },
		run: {
			prompt,
			agentId: "claude",
			baseRef: "",
			autoReviewEnabled: false,
			autoReviewMode: "commit",
		},
	};
}

function CadenceFields({
	cadence,
	disabled,
	onChange,
}: {
	cadence: RuntimeIndicationCadence;
	disabled: boolean;
	onChange: (cadence: RuntimeIndicationCadence) => void;
}): React.ReactElement {
	return (
		<div className="flex flex-wrap items-center gap-2">
			<NativeSelect
				size="sm"
				value={cadence.kind}
				disabled={disabled}
				aria-label="Schedule kind"
				onChange={(event) =>
					onChange(
						event.target.value === "interval"
							? { kind: "interval", everyMinutes: 60 }
							: { kind: "daily", time: "03:00", weekdays: [] },
					)
				}
			>
				<option value="daily">At a time of day</option>
				<option value="interval">Every N minutes</option>
			</NativeSelect>
			{cadence.kind === "interval" ? (
				<label className="flex items-center gap-1.5 text-[12px] text-text-secondary">
					every
					<input
						type="number"
						min={5}
						value={cadence.everyMinutes}
						disabled={disabled}
						onChange={(event) =>
							onChange({ kind: "interval", everyMinutes: Math.max(5, Number(event.target.value) || 5) })
						}
						className={`${INPUT_CLASS} w-20`}
					/>
					minutes
				</label>
			) : (
				<>
					<input
						type="time"
						value={cadence.time}
						disabled={disabled}
						aria-label="Run time"
						onChange={(event) => onChange({ ...cadence, time: event.target.value || "03:00" })}
						className={INPUT_CLASS}
					/>
					<div className="flex gap-1" role="group" aria-label="Days">
						{WEEKDAYS.map((label, day) => {
							const active = cadence.weekdays.includes(day);
							return (
								<button
									key={label}
									type="button"
									disabled={disabled}
									aria-pressed={active}
									onClick={() =>
										onChange({
											...cadence,
											weekdays: active
												? cadence.weekdays.filter((candidate) => candidate !== day)
												: [...cadence.weekdays, day].sort(),
										})
									}
									className={`h-7 px-1.5 rounded-sm text-[11px] border ${active ? "border-accent bg-accent/20 text-text-primary" : "border-border text-text-secondary"} disabled:opacity-40`}
								>
									{label}
								</button>
							);
						})}
					</div>
					<span className="text-[11px] text-text-tertiary">No day selected runs every day.</span>
				</>
			)}
		</div>
	);
}

export function IndicationScheduleEditor({
	schedule,
	fallbackPrompt,
	disabled,
	onChange,
}: {
	schedule: RuntimeIndicationSchedule | null;
	fallbackPrompt: string;
	disabled: boolean;
	onChange: (schedule: RuntimeIndicationSchedule | null) => void;
}): React.ReactElement {
	if (!schedule) {
		return (
			<button
				type="button"
				disabled={disabled}
				onClick={() => onChange(createDefaultSchedule(fallbackPrompt))}
				className="text-[12px] text-accent hover:text-accent-hover disabled:opacity-40"
			>
				Run on a schedule…
			</button>
		);
	}
	const run = schedule.run;
	return (
		<div className="rounded-md border border-border bg-surface-1 px-3 py-2 flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2 text-[12px] text-text-primary">
					<RadixSwitch.Root
						checked={schedule.enabled}
						disabled={disabled}
						onCheckedChange={(enabled) => onChange({ ...schedule, enabled })}
						aria-label="Schedule enabled"
						className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
					>
						<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
					</RadixSwitch.Root>
					Scheduled run
				</div>
				<button
					type="button"
					disabled={disabled}
					onClick={() => onChange(null)}
					className="text-[12px] text-text-secondary hover:text-status-red disabled:opacity-40"
				>
					Remove schedule
				</button>
			</div>
			<CadenceFields
				cadence={schedule.cadence}
				disabled={disabled}
				onChange={(cadence) => onChange({ ...schedule, cadence })}
			/>
			<textarea
				value={run.prompt}
				disabled={disabled}
				rows={3}
				spellCheck={false}
				aria-label="Scheduled prompt"
				placeholder="What the agent does on every run, step by step."
				onChange={(event) => onChange({ ...schedule, run: { ...run, prompt: event.target.value } })}
				className="w-full rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px] text-text-primary font-mono placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40 resize-y"
			/>
			<div className="flex flex-wrap items-center gap-2 text-[12px] text-text-secondary">
				<NativeSelect
					size="sm"
					value={run.agentId ?? ""}
					disabled={disabled}
					aria-label="Agent"
					onChange={(event) =>
						onChange({
							...schedule,
							run: { ...run, agentId: (event.target.value || null) as RuntimeAgentId | null },
						})
					}
				>
					<option value="">Project's default agent</option>
					{AGENT_OPTIONS.map((option) => (
						<option key={option.value} value={option.value}>
							{option.label}
						</option>
					))}
				</NativeSelect>
				<input
					value={run.baseRef}
					disabled={disabled}
					placeholder="Base branch (current)"
					aria-label="Base branch"
					onChange={(event) => onChange({ ...schedule, run: { ...run, baseRef: event.target.value } })}
					className={`${INPUT_CLASS} w-44`}
				/>
				<label className="flex items-center gap-1.5">
					<input
						type="checkbox"
						checked={run.autoReviewEnabled}
						disabled={disabled}
						onChange={(event) =>
							onChange({ ...schedule, run: { ...run, autoReviewEnabled: event.target.checked } })
						}
					/>
					Auto
				</label>
				<NativeSelect
					size="sm"
					value={run.autoReviewMode}
					disabled={disabled || !run.autoReviewEnabled}
					aria-label="Auto mode"
					onChange={(event) =>
						onChange({
							...schedule,
							run: { ...run, autoReviewMode: event.target.value === "pr" ? "pr" : "commit" },
						})
					}
				>
					<option value="commit">commit</option>
					<option value="pr">open PR</option>
				</NativeSelect>
			</div>
			<p className="text-[11px] text-text-tertiary m-0">
				Each run starts a new task with exactly these settings and no planner. A run is skipped while the previous
				one is still in Backlog or In Progress.
			</p>
		</div>
	);
}

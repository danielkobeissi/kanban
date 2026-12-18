// Starts scheduled indications. Each run starts a new task from the run definition saved with the
// schedule, never from current settings, so every run of a schedule is started the same way.
// The runtime server runs one scheduler, so a run is never started twice.
import type {
	RuntimeBoardColumnId,
	RuntimeIndicationRunDefinition,
	RuntimeIndicationRunRecord,
	RuntimeProjectIndication,
} from "../core/api-contract";
import { computeNextRunAt } from "./indication-cadence";
import { appendIndicationRun, listProjectIndications, readIndicationRuns } from "./indications-store";

export interface ScheduledWorkspace {
	workspaceId: string;
	repoPath: string;
}

export interface IndicationSchedulerDependencies {
	listWorkspaces: () => Promise<ScheduledWorkspace[]>;
	/** Creates a task from the run definition and starts it. Returns the new task's id. */
	startRunTask: (input: {
		workspace: ScheduledWorkspace;
		title: string;
		run: RuntimeIndicationRunDefinition;
	}) => Promise<string>;
	/** The column a task is in, or null when it no longer exists. */
	getTaskColumn: (workspace: ScheduledWorkspace, taskId: string) => Promise<RuntimeBoardColumnId | null>;
	now?: () => Date;
	warn?: (message: string) => void;
}

const ACTIVE_COLUMNS: ReadonlySet<RuntimeBoardColumnId> = new Set(["backlog", "in_progress"]);
export const INDICATION_SCHEDULER_TICK_MS = 30_000;

function formatRunTitle(indication: RuntimeProjectIndication, at: Date): string {
	const stamp = at.toLocaleString(undefined, {
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
	});
	return `${indication.title}, ${stamp}`;
}

/** The time the next scheduled run is due, counted from the last scheduled run or the schedule's last save. */
export function getNextScheduledRunAt(
	indication: RuntimeProjectIndication,
	runs: RuntimeIndicationRunRecord[],
): Date | null {
	if (!indication.schedule?.enabled) {
		return null;
	}
	const lastScheduled = runs.filter((run) => run.indicationId === indication.id && run.trigger === "schedule").at(-1);
	const anchors = [indication.scheduleUpdatedAt ?? 0];
	if (lastScheduled) {
		anchors.push(Date.parse(lastScheduled.at));
	}
	// Counting from the latest anchor means a run missed while Kanban was closed happens once, not once per miss.
	return computeNextRunAt(indication.schedule.cadence, new Date(Math.max(...anchors)));
}

export function createIndicationScheduler(deps: IndicationSchedulerDependencies) {
	const now = deps.now ?? (() => new Date());
	const running = new Set<string>();
	let timer: ReturnType<typeof setInterval> | null = null;
	let ticking = false;

	async function record(workspace: ScheduledWorkspace, run: RuntimeIndicationRunRecord) {
		await appendIndicationRun(workspace.workspaceId, run);
		return run;
	}

	async function runIndication(
		workspace: ScheduledWorkspace,
		indication: RuntimeProjectIndication,
		trigger: RuntimeIndicationRunRecord["trigger"],
	): Promise<RuntimeIndicationRunRecord> {
		const at = now();
		const base = { at: at.toISOString(), indicationId: indication.id, trigger };
		if (!indication.schedule) {
			return await record(workspace, {
				...base,
				outcome: "failed",
				taskId: null,
				message: "The indication has no run definition.",
			});
		}
		const runKey = `${workspace.workspaceId}:${indication.id}`;
		if (running.has(runKey)) {
			return await record(workspace, { ...base, outcome: "skipped", taskId: null, message: "A run is starting." });
		}
		running.add(runKey);
		try {
			const runs = await readIndicationRuns(workspace.workspaceId);
			const lastStarted = runs
				.filter((run) => run.indicationId === indication.id && run.outcome === "started" && run.taskId)
				.at(-1);
			if (lastStarted?.taskId) {
				const column = await deps.getTaskColumn(workspace, lastStarted.taskId);
				if (column && ACTIVE_COLUMNS.has(column)) {
					return await record(workspace, {
						...base,
						outcome: "skipped",
						taskId: lastStarted.taskId,
						message: "The previous run has not finished.",
					});
				}
			}
			const taskId = await deps.startRunTask({
				workspace,
				title: formatRunTitle(indication, at),
				run: indication.schedule.run,
			});
			return await record(workspace, { ...base, outcome: "started", taskId, message: null });
		} catch (error) {
			return await record(workspace, {
				...base,
				outcome: "failed",
				taskId: null,
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			running.delete(runKey);
		}
	}

	async function tick(): Promise<void> {
		if (ticking) {
			return;
		}
		ticking = true;
		try {
			for (const workspace of await deps.listWorkspaces()) {
				try {
					const [indications, runs] = await Promise.all([
						listProjectIndications(workspace.workspaceId),
						readIndicationRuns(workspace.workspaceId),
					]);
					for (const indication of indications) {
						const nextRunAt = getNextScheduledRunAt(indication, runs);
						if (nextRunAt && nextRunAt.getTime() <= now().getTime()) {
							await runIndication(workspace, indication, "schedule");
						}
					}
				} catch (error) {
					deps.warn?.(
						`Scheduled indications of ${workspace.repoPath} failed: ${error instanceof Error ? error.message : String(error)}`,
					);
				}
			}
		} finally {
			ticking = false;
		}
	}

	return {
		tick,
		/** Starts an indication now, the same way its schedule does. */
		runNow: async (workspace: ScheduledWorkspace, indicationId: string) => {
			const indication = (await listProjectIndications(workspace.workspaceId)).find(
				(candidate) => candidate.id === indicationId,
			);
			if (!indication) {
				throw new Error(`This project has no indication "${indicationId}".`);
			}
			return await runIndication(workspace, indication, "manual");
		},
		start: () => {
			if (timer) {
				return;
			}
			timer = setInterval(() => void tick(), INDICATION_SCHEDULER_TICK_MS);
			timer.unref?.();
			void tick();
		},
		stop: () => {
			if (timer) {
				clearInterval(timer);
				timer = null;
			}
		},
	};
}

export type IndicationScheduler = ReturnType<typeof createIndicationScheduler>;

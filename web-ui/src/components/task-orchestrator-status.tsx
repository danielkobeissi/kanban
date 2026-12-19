import { RotateCw } from "lucide-react";

import { useOrchestrator } from "@/components/orchestrator-context";
import { Button } from "@/components/ui/button";
import type { RuntimeOrchestratorAction, RuntimeOrchestratorActionKind, RuntimeTaskBlockReason } from "@/runtime/types";

const ACTION_LABELS: Record<RuntimeOrchestratorActionKind, string> = {
	push: "told the agent to finish",
	restart: "restarted the agent",
	kanban_agent: "asked the Kanban Agent to help",
};

/** Trying again by itself cannot clear these: the user has to do something first. */
const CLEARED_BY_USER: ReadonlySet<RuntimeTaskBlockReason> = new Set(["approval", "credit_limit", "needs_user"]);

export function describeOrchestratorActions(actions: readonly RuntimeOrchestratorAction[]): string | null {
	const counts = new Map<string, number>();
	for (const action of actions) {
		const label = ACTION_LABELS[action.kind] + (action.ok === false ? " (did not go through)" : "");
		counts.set(label, (counts.get(label) ?? 0) + 1);
	}
	const parts = [...counts].map(([label, count]) => (count > 1 ? `${label} ${count} times` : label));
	return parts.length > 0 ? `Kanban ${parts.join(", ")}.` : null;
}

function withPeriod(text: string): string {
	return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/** Why a card is blocked, what Kanban did about it, and whether it is the user's turn. */
export function TaskOrchestratorStatus({ taskId }: { taskId: string }): React.ReactElement | null {
	const orchestrator = useOrchestrator();
	const task = orchestrator?.state.tasks[taskId];
	if (!orchestrator || !task) {
		return null;
	}
	const tried = describeOrchestratorActions(task.actions);
	const isBlocked = task.status === "acting" || task.status === "needs_user";
	if (!isBlocked && !tried) {
		return null;
	}
	const needsUser = task.status === "needs_user";
	return (
		<div className="mt-1.5 flex flex-col gap-1">
			{isBlocked && task.description ? (
				<p className="m-0 text-[12px] text-status-orange break-words line-clamp-4" title={task.description}>
					<span className="font-semibold">{needsUser ? "Needs you: " : "Blocked: "}</span>
					{withPeriod(task.description)}
				</p>
			) : null}
			{tried ? <p className="m-0 text-[12px] text-text-tertiary">{tried}</p> : null}
			{needsUser && task.reason && !CLEARED_BY_USER.has(task.reason) ? (
				<Button
					size="sm"
					fill
					icon={<RotateCw size={12} />}
					onMouseDown={(event) => event.stopPropagation()}
					onClick={(event) => {
						event.stopPropagation();
						orchestrator.retryTask(taskId);
					}}
				>
					Let Kanban try again
				</Button>
			) : null}
		</div>
	);
}

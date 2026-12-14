// Which instruction hooks can work. A task agent can take an instruction when it starts (In Progress,
// added to its starting prompt), when it stops (before or after Review) and before Done, while it is
// still there. The Kanban Agent is not tied to a task's life, so it can be told after any state
// change, and as a task is about to reach Review or Done.
import type { RuntimeTaskState, RuntimeTaskStateHookPhase, RuntimeTaskStateHookTarget } from "../core/api-contract";

export function isSupportedInstructionHook(
	target: RuntimeTaskStateHookTarget,
	state: RuntimeTaskState,
	phase: RuntimeTaskStateHookPhase,
): boolean {
	if (phase === "after") {
		return target === "kanban_agent" || state === "review";
	}
	return state === "review" || state === "done" || (target === "task_agent" && state === "in_progress");
}

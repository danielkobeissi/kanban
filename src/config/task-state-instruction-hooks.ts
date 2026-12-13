// Which instruction hooks can work. A task agent only has a moment to take an instruction when it
// starts (In Progress, added to its starting prompt) and when it stops for Review. The Kanban Agent
// is not tied to a task's life, so it can be told after any state change.
import type { RuntimeTaskState, RuntimeTaskStateHookPhase, RuntimeTaskStateHookTarget } from "../core/api-contract";

export function isSupportedInstructionHook(
	target: RuntimeTaskStateHookTarget,
	state: RuntimeTaskState,
	phase: RuntimeTaskStateHookPhase,
): boolean {
	if (target === "kanban_agent") {
		return phase === "after";
	}
	return (state === "in_progress" && phase === "before") || (state === "review" && phase === "after");
}

// Lets any board card show a Restart button for a stale in-progress task without
// threading stale state through every board, column and detail panel component.
import type { TaskSessionStaleReason } from "@runtime-task-session-staleness";
import { createContext, type ReactNode, useContext } from "react";

export interface StaleTaskRestartContextValue {
	staleReasonByTaskId: Record<string, TaskSessionStaleReason>;
	restartingTaskIds: ReadonlySet<string>;
	restartTask: (taskId: string) => void;
}

const StaleTaskRestartContext = createContext<StaleTaskRestartContextValue | null>(null);

export function StaleTaskRestartProvider({
	value,
	children,
}: {
	value: StaleTaskRestartContextValue;
	children: ReactNode;
}): React.ReactElement {
	return <StaleTaskRestartContext.Provider value={value}>{children}</StaleTaskRestartContext.Provider>;
}

/** Returns null outside a provider (for example in isolated component tests). */
export function useStaleTaskRestart(): StaleTaskRestartContextValue | null {
	return useContext(StaleTaskRestartContext);
}

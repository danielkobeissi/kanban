// Gives any board card what the project's orchestrator knows about it, without threading that state
// through every board, column and detail panel component.
import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";

import { showAppToast } from "@/components/app-toaster";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeOrchestratorState } from "@/runtime/types";

interface OrchestratorContextValue {
	state: RuntimeOrchestratorState;
	/** Gives a card its automatic attempts back. */
	retryTask: (taskId: string) => void;
}

const OrchestratorContext = createContext<OrchestratorContextValue | null>(null);

export function OrchestratorProvider({
	projectId,
	state,
	children,
}: {
	projectId: string | null;
	/** Undefined while the orchestrator is off for this project. */
	state: RuntimeOrchestratorState | undefined;
	children: ReactNode;
}): React.ReactElement {
	const retryTask = useCallback(
		(taskId: string) => {
			getRuntimeTrpcClient(projectId)
				.runtime.configureOrchestrator.mutate({ retryTaskId: taskId })
				.catch((error: unknown) => {
					showAppToast({
						intent: "danger",
						message: `Could not try again: ${error instanceof Error ? error.message : String(error)}`,
						timeout: 7000,
					});
				});
		},
		[projectId],
	);
	const value = useMemo(() => (state ? { state, retryTask } : null), [retryTask, state]);
	return <OrchestratorContext.Provider value={value}>{children}</OrchestratorContext.Provider>;
}

/** Returns null while the orchestrator is off, and outside a provider. */
export function useOrchestrator(): OrchestratorContextValue | null {
	return useContext(OrchestratorContext);
}

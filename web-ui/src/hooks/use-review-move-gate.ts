import { useCallback, useEffect, useRef, useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";

/**
 * Holds a finished task in In Progress until its before-Review hooks pass. The hooks run once each
 * time the agent stops: after a failure they run again only once the agent has worked and stopped.
 */
export function useReviewMoveGate({ workspaceId, enabled }: { workspaceId: string | null; enabled: boolean }) {
	const verdictByTaskIdRef = useRef<Record<string, "pending" | "passed" | "blocked">>({});
	/** Changes when a verdict arrives, so the board looks at the waiting cards again. */
	const [verdictVersion, setVerdictVersion] = useState(0);

	useEffect(() => {
		verdictByTaskIdRef.current = {};
	}, [workspaceId]);

	const mayMoveToReview = useCallback(
		(taskId: string): boolean => {
			if (!enabled || !workspaceId) {
				return true;
			}
			const verdicts = verdictByTaskIdRef.current;
			if (verdicts[taskId]) {
				return verdicts[taskId] === "passed";
			}
			verdicts[taskId] = "pending";
			void getRuntimeTrpcClient(workspaceId)
				.workspace.runTaskStateBeforeHooks.mutate({ taskId, toState: "review" })
				// Kanban could not reach its runtime; move the card rather than strand it.
				.catch(() => ({ blocked: false, message: undefined, waitingForAgent: false }))
				.then((result) => {
					// Shown even if the agent has already picked up the instruction and started working.
					if (result.blocked) {
						showAppToast({
							intent: result.waitingForAgent ? "warning" : "danger",
							message: result.message ?? "A before-Review hook kept this task in In Progress.",
						});
					}
					// The agent started working again while the hooks ran.
					if (verdicts[taskId] !== "pending") {
						return;
					}
					verdicts[taskId] = result.blocked ? "blocked" : "passed";
					setVerdictVersion((current) => current + 1);
				});
			return false;
		},
		[enabled, workspaceId],
	);

	/** Call while the agent is not waiting for review, so its next stop is checked again. */
	const forgetReviewVerdict = useCallback((taskId: string) => {
		delete verdictByTaskIdRef.current[taskId];
	}, []);

	return { mayMoveToReview, forgetReviewVerdict, verdictVersion };
}

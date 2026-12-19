// The commands waiting for the user to let them use an indication's secrets. The list is read once
// per project and then kept current by the runtime state stream.
import { useCallback, useEffect, useState } from "react";

import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeIndicationApproval } from "@/runtime/types";

export interface UseIndicationApprovalsResult {
	approvals: RuntimeIndicationApproval[];
	decide: (approvalId: string, approved: boolean) => Promise<void>;
	error: string | null;
}

export function useIndicationApprovals(
	workspaceId: string | null,
	streamedApprovals: RuntimeIndicationApproval[] | null,
): UseIndicationApprovalsResult {
	const [loadedApprovals, setLoadedApprovals] = useState<RuntimeIndicationApproval[]>([]);
	const [decidedIds, setDecidedIds] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setLoadedApprovals([]);
		setDecidedIds(new Set());
		setError(null);
		if (!workspaceId) {
			return;
		}
		let cancelled = false;
		void getRuntimeTrpcClient(workspaceId)
			.workspace.listIndicationApprovals.query()
			.then((response) => {
				if (!cancelled) {
					setLoadedApprovals(response.approvals);
				}
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [workspaceId]);

	const decide = useCallback(
		async (approvalId: string, approved: boolean) => {
			if (!workspaceId) {
				return;
			}
			setError(null);
			setDecidedIds((current) => new Set(current).add(approvalId));
			try {
				await getRuntimeTrpcClient(workspaceId).workspace.decideIndicationApproval.mutate({ approvalId, approved });
			} catch (decideError) {
				setDecidedIds((current) => {
					const next = new Set(current);
					next.delete(approvalId);
					return next;
				});
				setError(decideError instanceof Error ? decideError.message : String(decideError));
			}
		},
		[workspaceId],
	);

	const approvals = (streamedApprovals ?? loadedApprovals).filter((approval) => !decidedIds.has(approval.id));
	return { approvals, decide, error };
}

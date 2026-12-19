// Asks the user to allow a command an agent wants to run with an indication's secrets. One request
// is shown at a time, oldest first; closing the dialog leaves the request waiting until it expires.
import { KeyRound } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { useIndicationApprovals } from "@/hooks/use-indication-approvals";
import type { RuntimeIndicationApproval } from "@/runtime/types";

function formatRemaining(expiresAt: number, now: number): string {
	const seconds = Math.max(0, Math.round((expiresAt - now) / 1000));
	const minutes = Math.floor(seconds / 60);
	return minutes > 0 ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

export function IndicationApprovalDialog({
	workspaceId,
	streamedApprovals,
}: {
	workspaceId: string | null;
	streamedApprovals: RuntimeIndicationApproval[] | null;
}): React.ReactElement | null {
	const { approvals, decide, error } = useIndicationApprovals(workspaceId, streamedApprovals);
	const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(new Set());
	const [now, setNow] = useState(() => Date.now());
	const approval = approvals.find((candidate) => !dismissedIds.has(candidate.id)) ?? null;

	useEffect(() => {
		if (!approval) {
			return;
		}
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [approval]);

	if (!approval) {
		return null;
	}
	const waiting = approvals.length - 1;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					setDismissedIds((current) => new Set(current).add(approval.id));
				}
			}}
			contentAriaDescribedBy="indication-approval-description"
		>
			<DialogHeader title="Allow an agent to use secrets?" icon={<KeyRound size={16} />} />
			<DialogBody className="flex flex-col gap-3 text-[13px] text-text-primary">
				<p id="indication-approval-description" className="m-0 text-text-secondary">
					{approval.taskId ? `A task agent (task ${approval.taskId})` : "An agent"} wants to run this command with
					the secrets of <span className="text-text-primary">{approval.indicationTitle}</span>.
				</p>
				<pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-surface-2 px-3 py-2 font-mono text-[12px]">
					{approval.command}
				</pre>
				<p className="m-0 text-[12px] text-text-secondary">
					Secrets: <span className="font-mono">{approval.secretNames.join(", ")}</span>
				</p>
				<p className="m-0 text-[12px] text-text-tertiary">
					Denied automatically in {formatRemaining(approval.expiresAt, now)}.
					{waiting > 0 ? ` ${waiting} more waiting.` : ""}
				</p>
				{error ? <p className="m-0 text-[12px] text-status-red">{error}</p> : null}
			</DialogBody>
			<DialogFooter>
				<Button variant="danger" size="sm" onClick={() => void decide(approval.id, false)}>
					Deny
				</Button>
				<Button variant="primary" size="sm" onClick={() => void decide(approval.id, true)}>
					Allow once
				</Button>
			</DialogFooter>
		</Dialog>
	);
}

// Commands waiting for the user to let them use an indication's secrets. `kanban indications exec`
// asks the runtime and waits; the board shows the request, and the user allows or denies it. A
// request nobody answers is denied when it expires, and so is every request when the runtime stops.
import { randomUUID } from "node:crypto";

import type { RuntimeIndicationApproval, RuntimeIndicationApprovalResult } from "../core/api-contract";

// The CLI waits on one HTTP request, and Node's fetch gives up on a response after 5 minutes.
export const INDICATION_APPROVAL_TIMEOUT_MS = 4 * 60 * 1000;
const MAX_PENDING_APPROVALS_PER_PROJECT = 20;

export interface IndicationApprovalRequestInput {
	workspaceId: string;
	indicationId: string;
	indicationTitle: string;
	taskId: string | null;
	command: string;
	secretNames: string[];
}

interface PendingApproval {
	approval: RuntimeIndicationApproval;
	settle: (result: RuntimeIndicationApprovalResult) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface IndicationApprovalRegistry {
	/** Resolves when the user decides, or with a denial when the request expires. */
	request: (input: IndicationApprovalRequestInput) => Promise<RuntimeIndicationApprovalResult>;
	/** Returns false when no such request is waiting (already decided or expired). */
	decide: (workspaceId: string, approvalId: string, approved: boolean) => boolean;
	list: (workspaceId: string) => RuntimeIndicationApproval[];
	onChange: (listener: (workspaceId: string, approvals: RuntimeIndicationApproval[]) => void) => () => void;
	/** Denies every waiting request. */
	close: () => void;
}

export function createIndicationApprovalRegistry(
	options: { timeoutMs?: number; now?: () => number } = {},
): IndicationApprovalRegistry {
	const timeoutMs = options.timeoutMs ?? INDICATION_APPROVAL_TIMEOUT_MS;
	const now = options.now ?? Date.now;
	const pendingByWorkspaceId = new Map<string, Map<string, PendingApproval>>();
	const listeners = new Set<(workspaceId: string, approvals: RuntimeIndicationApproval[]) => void>();

	const list = (workspaceId: string): RuntimeIndicationApproval[] =>
		[...(pendingByWorkspaceId.get(workspaceId)?.values() ?? [])].map((pending) => ({
			...pending.approval,
			secretNames: [...pending.approval.secretNames],
		}));

	const notify = (workspaceId: string) => {
		const approvals = list(workspaceId);
		for (const listener of listeners) {
			listener(workspaceId, approvals);
		}
	};

	const settle = (workspaceId: string, approvalId: string, result: RuntimeIndicationApprovalResult): boolean => {
		const pending = pendingByWorkspaceId.get(workspaceId)?.get(approvalId);
		if (!pending) {
			return false;
		}
		clearTimeout(pending.timer);
		pendingByWorkspaceId.get(workspaceId)?.delete(approvalId);
		pending.settle(result);
		notify(workspaceId);
		return true;
	};

	return {
		request: (input) => {
			const pending = pendingByWorkspaceId.get(input.workspaceId) ?? new Map<string, PendingApproval>();
			if (pending.size >= MAX_PENDING_APPROVALS_PER_PROJECT) {
				return Promise.resolve({
					approved: false,
					reason: "Too many commands are already waiting for approval in this project.",
				});
			}
			pendingByWorkspaceId.set(input.workspaceId, pending);
			const requestedAt = now();
			const approval: RuntimeIndicationApproval = {
				id: randomUUID(),
				workspaceId: input.workspaceId,
				indicationId: input.indicationId,
				indicationTitle: input.indicationTitle,
				taskId: input.taskId,
				command: input.command,
				secretNames: [...input.secretNames],
				requestedAt,
				expiresAt: requestedAt + timeoutMs,
			};
			const result = new Promise<RuntimeIndicationApprovalResult>((resolve) => {
				const timer = setTimeout(() => {
					settle(input.workspaceId, approval.id, {
						approved: false,
						reason: "Nobody answered the approval request in time.",
					});
				}, timeoutMs);
				timer.unref?.();
				pending.set(approval.id, { approval, settle: resolve, timer });
			});
			notify(input.workspaceId);
			return result;
		},
		decide: (workspaceId, approvalId, approved) =>
			settle(workspaceId, approvalId, {
				approved,
				reason: approved ? null : "The user denied this command.",
			}),
		list,
		onChange: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		close: () => {
			for (const [workspaceId, pending] of [...pendingByWorkspaceId.entries()]) {
				for (const approvalId of [...pending.keys()]) {
					settle(workspaceId, approvalId, { approved: false, reason: "Kanban stopped." });
				}
			}
		},
	};
}

let runtimeRegistry: IndicationApprovalRegistry | null = null;

/** The runtime's one registry. */
export function getIndicationApprovalRegistry(): IndicationApprovalRegistry {
	runtimeRegistry ??= createIndicationApprovalRegistry();
	return runtimeRegistry;
}

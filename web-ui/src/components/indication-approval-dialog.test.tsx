import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RuntimeIndicationApproval } from "@/runtime/types";

const trpc = vi.hoisted(() => ({
	listIndicationApprovals: vi.fn(),
	decideIndicationApproval: vi.fn(),
}));

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		workspace: {
			listIndicationApprovals: { query: trpc.listIndicationApprovals },
			decideIndicationApproval: { mutate: trpc.decideIndicationApproval },
		},
	}),
}));

import { IndicationApprovalDialog } from "@/components/indication-approval-dialog";

const approval: RuntimeIndicationApproval = {
	id: "approval-1",
	workspaceId: "ws1",
	indicationId: "prod",
	indicationTitle: "Production server",
	taskId: "task-1",
	command: "ssh deploy@prod.example.test uptime",
	secretNames: ["PROD_SSH_KEY"],
	requestedAt: Date.now(),
	expiresAt: Date.now() + 60_000,
};

describe("IndicationApprovalDialog", () => {
	afterEach(() => {
		document.body.innerHTML = "";
		vi.clearAllMocks();
	});

	it("shows the waiting command and sends the user's decision", async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		trpc.listIndicationApprovals.mockResolvedValue({ approvals: [] });
		trpc.decideIndicationApproval.mockResolvedValue({ ok: true });
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () => root.render(<IndicationApprovalDialog workspaceId="ws1" streamedApprovals={[approval]} />));

		expect(document.body.textContent).toContain("ssh deploy@prod.example.test uptime");
		expect(document.body.textContent).toContain("PROD_SSH_KEY");
		const allow = [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Allow once");
		await act(async () => allow?.click());
		expect(trpc.decideIndicationApproval).toHaveBeenCalledWith({ approvalId: "approval-1", approved: true });
		expect(document.body.textContent).not.toContain("ssh deploy@prod.example.test uptime");

		await act(async () => root.unmount());
	});
});

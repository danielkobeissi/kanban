import { afterEach, describe, expect, it, vi } from "vitest";

import { createIndicationApprovalRegistry } from "../../../src/indications/indication-approvals";

const request = {
	workspaceId: "ws1",
	indicationId: "prod",
	indicationTitle: "Prod",
	taskId: "task-1",
	command: "ssh deploy@prod uptime",
	secretNames: ["PROD_PASSWORD"],
};

describe("indication approval registry", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("waits for the user's decision and tells listeners", async () => {
		const registry = createIndicationApprovalRegistry();
		const updates: number[] = [];
		registry.onChange((_workspaceId, approvals) => updates.push(approvals.length));
		const result = registry.request(request);
		const [approval] = registry.list("ws1");
		expect(approval).toMatchObject({ command: "ssh deploy@prod uptime", taskId: "task-1" });
		expect(registry.list("other")).toEqual([]);
		expect(registry.decide("ws1", approval?.id ?? "", true)).toBe(true);
		await expect(result).resolves.toEqual({ approved: true, reason: null });
		expect(registry.decide("ws1", approval?.id ?? "", false)).toBe(false);
		expect(updates).toEqual([1, 0]);
	});

	it("denies a request nobody answers", async () => {
		vi.useFakeTimers();
		const registry = createIndicationApprovalRegistry({ timeoutMs: 1000 });
		const result = registry.request(request);
		vi.advanceTimersByTime(1000);
		await expect(result).resolves.toMatchObject({ approved: false });
		expect(registry.list("ws1")).toEqual([]);
	});

	it("denies waiting requests when closed", async () => {
		const registry = createIndicationApprovalRegistry();
		const result = registry.request(request);
		registry.close();
		await expect(result).resolves.toEqual({ approved: false, reason: "Kanban stopped." });
	});

	it("does not decide a request of another project", () => {
		const registry = createIndicationApprovalRegistry();
		void registry.request(request);
		const id = registry.list("ws1")[0]?.id ?? "";
		expect(registry.decide("ws2", id, true)).toBe(false);
		registry.close();
	});
});

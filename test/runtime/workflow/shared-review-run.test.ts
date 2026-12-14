import { describe, expect, it, vi } from "vitest";

import { createSharedRun } from "../../../src/workflow/shared-review-run";

describe("createSharedRun", () => {
	it("runs one review for callers that overlap, and lets only the latest act on it", async () => {
		const shared = createSharedRun<{ verdict: string }>();
		const run = vi.fn(async () => ({ verdict: "approve" }));

		const [first, second] = await Promise.all([shared("t1", run), shared("t1", run)]);

		expect(run).toHaveBeenCalledTimes(1);
		expect(first).toEqual({ verdict: "approve", superseded: true });
		expect(second).toEqual({ verdict: "approve", superseded: false });
	});

	it("reviews again once the earlier run is over, even if it failed", async () => {
		const shared = createSharedRun<{ verdict: string }>();
		const run = vi
			.fn<() => Promise<{ verdict: string }>>()
			.mockRejectedValueOnce(new Error("no"))
			.mockResolvedValue({ verdict: "approve" });

		await expect(shared("t1", run)).rejects.toThrow("no");
		await expect(shared("t1", run)).resolves.toMatchObject({ superseded: false });
		expect(run).toHaveBeenCalledTimes(2);
	});
});

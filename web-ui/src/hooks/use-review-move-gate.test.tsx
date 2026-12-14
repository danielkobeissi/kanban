import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useReviewMoveGate } from "@/hooks/use-review-move-gate";

const mutate = vi.hoisted(() => vi.fn());
const showAppToast = vi.hoisted(() => vi.fn());

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({ workspace: { runTaskStateBeforeHooks: { mutate } } }),
}));
vi.mock("@/components/app-toaster", () => ({ showAppToast }));

let gate: ReturnType<typeof useReviewMoveGate>;

function Harness(): null {
	gate = useReviewMoveGate({ workspaceId: "w1", enabled: true });
	return null;
}

describe("useReviewMoveGate", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		root = createRoot(container);
		await act(async () => root.render(<Harness />));
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		vi.clearAllMocks();
	});

	it("holds a task until its hooks pass", async () => {
		mutate.mockResolvedValue({ blocked: false });

		await act(async () => {
			expect(gate.mayMoveToReview("t1")).toBe(false);
		});

		expect(gate.mayMoveToReview("t1")).toBe(true);
		expect(mutate).toHaveBeenCalledTimes(1);
	});

	it("keeps a blocked task and checks it again only after the agent has worked", async () => {
		mutate.mockResolvedValue({ blocked: true, message: "tests fail" });

		await act(async () => {
			gate.mayMoveToReview("t1");
		});
		expect(gate.mayMoveToReview("t1")).toBe(false);
		expect(mutate).toHaveBeenCalledTimes(1);
		expect(showAppToast).toHaveBeenCalledWith({ intent: "danger", message: "tests fail" });

		await act(async () => {
			gate.forgetReviewVerdict("t1");
			gate.mayMoveToReview("t1");
		});
		expect(mutate).toHaveBeenCalledTimes(2);
	});
});

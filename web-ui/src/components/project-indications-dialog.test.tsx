import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const trpc = vi.hoisted(() => ({ getClient: vi.fn(), getIndications: vi.fn(), saveIndications: vi.fn() }));

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: (workspaceId: string) => {
		trpc.getClient(workspaceId);
		return {
			workspace: {
				getIndications: { query: trpc.getIndications },
				saveIndications: { mutate: trpc.saveIndications },
			},
		};
	},
}));

import { ProjectIndicationsDialog } from "@/components/project-indications-dialog";

function button(text: string): HTMLButtonElement | undefined {
	return [...document.body.querySelectorAll("button")].find((candidate) => candidate.textContent === text);
}

describe("ProjectIndicationsDialog", () => {
	let root: Root;
	const onClose = vi.fn();

	beforeEach(() => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		const container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		document.body.innerHTML = "";
		vi.clearAllMocks();
	});

	const open = async () => {
		await act(async () =>
			root.render(<ProjectIndicationsDialog projectId="p2" projectName="Shop" onClose={onClose} />),
		);
	};

	it("starts a blank indication for that project, which can be scheduled, and asks before losing it", async () => {
		trpc.getIndications.mockResolvedValue({ indications: [], runs: [], keyStore: null });
		await open();
		expect(trpc.getClient).toHaveBeenCalledWith("p2");
		expect(document.body.querySelector('[aria-label="Instructions"]')).not.toBeNull();
		await act(async () => button("Add scheduled instructions")?.click());
		expect(document.body.querySelector('[aria-label="Run time"]')).not.toBeNull();

		await act(async () => button("Close")?.click());
		expect(onClose).not.toHaveBeenCalled();
		await act(async () => button("Discard changes")?.click());
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("does not allow saving over indications that could not be read", async () => {
		trpc.getIndications.mockRejectedValue(new Error("offline"));
		await open();
		expect(document.body.textContent).toContain("offline");
		expect(button("Add indication")?.disabled).toBe(true);
		await act(async () => button("Close")?.click());
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});

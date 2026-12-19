import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrchestratorProvider } from "@/components/orchestrator-context";
import { OrchestratorSettingsSection } from "@/components/shared/orchestrator-settings-section";
import { TaskOrchestratorStatus } from "@/components/task-orchestrator-status";
import type { RuntimeOrchestratorTask } from "@/runtime/types";

const configure = vi.hoisted(() => vi.fn());
const getState = vi.hoisted(() => vi.fn());
vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		runtime: { configureOrchestrator: { mutate: configure }, getOrchestratorState: { query: getState } },
	}),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	configure.mockReset().mockResolvedValue({ enabled: true, tasks: {} });
	getState.mockReset().mockResolvedValue({ enabled: false, tasks: {} });
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

function show(task: Partial<RuntimeOrchestratorTask> | null): string {
	const full: RuntimeOrchestratorTask = {
		status: "clear",
		reason: null,
		description: null,
		since: 0,
		actions: [],
		...task,
	};
	act(() =>
		root.render(
			<OrchestratorProvider projectId="p" state={task ? { enabled: true, tasks: { t: full } } : undefined}>
				<TaskOrchestratorStatus taskId="t" />
			</OrchestratorProvider>,
		),
	);
	return container.textContent ?? "";
}

describe("TaskOrchestratorStatus", () => {
	it("shows nothing while off, or while a block is only being watched", () => {
		expect(show(null)).toBe("");
		expect(show({ status: "waiting", reason: "error", description: "x" })).toBe("");
	});

	it("says what blocks the card and what Kanban did", () => {
		const push = { kind: "push", at: 1, ok: true } as const;
		expect(
			show({
				status: "acting",
				reason: "checks_failed",
				description: "the agent stopped with failing checks",
				actions: [push, push, { kind: "restart", at: 2, ok: false }],
			}),
		).toBe(
			"Blocked: the agent stopped with failing checks.Kanban told the agent to finish 2 times, restarted the agent (did not go through).",
		);
	});

	it("lets the user give the card new attempts, unless only they can clear it", () => {
		expect(show({ status: "needs_user", reason: "needs_user", description: "The API key." })).toBe(
			"Needs you: The API key.",
		);
		show({ status: "needs_user", reason: "error", description: "the agent failed" });
		act(() => container.querySelector("button")?.click());
		expect(configure).toHaveBeenCalledWith({ retryTaskId: "t" });
	});
});

describe("OrchestratorSettingsSection", () => {
	it("starts from the project's setting and applies a change at once", async () => {
		await act(async () => root.render(<OrchestratorSettingsSection workspaceId="p" />));
		const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]');
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		await act(async () => toggle?.click());
		expect(configure).toHaveBeenCalledWith({ enabled: true });
		expect(toggle?.getAttribute("aria-checked")).toBe("true");
	});

	it("puts the switch back when saving fails", async () => {
		configure.mockRejectedValue(new Error("offline"));
		await act(async () => root.render(<OrchestratorSettingsSection workspaceId="p" />));
		const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]');
		await act(async () => toggle?.click());
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(container.textContent).toContain("offline");
	});
});

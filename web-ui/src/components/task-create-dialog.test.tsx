import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskCreateDialog } from "@/components/task-create-dialog";
import { LocalStorageKey } from "@/storage/local-storage-store";

vi.mock("@/components/task-agent-model-picker", () => ({
	TaskAgentModelPicker: () => null,
	useTaskAgentModelPicker: () => ({
		agentOptions: [],
		clineProviderOptions: [],
		clineModelOptions: [],
		effectiveDefaultModelId: null,
		providerModels: [],
		isLoadingProviders: false,
		isLoadingModels: false,
		providerDefaultModels: {},
	}),
}));

vi.mock("@/components/task-prompt-composer", () => ({
	TaskPromptComposer: () => null,
}));

vi.mock("@/components/branch-select-dropdown", () => ({
	BranchSelectDropdown: () => null,
}));

function findCreateButton(): HTMLButtonElement | null {
	return (
		Array.from(document.querySelectorAll("button")).find((button) =>
			/^Create\b(?! more)/u.test(button.textContent?.trim() ?? ""),
		) ?? null
	);
}

function findAutoStartSwitch(): HTMLButtonElement | null {
	const label = Array.from(document.querySelectorAll("label")).find((element) =>
		element.textContent?.includes("Auto-start"),
	);
	return label?.querySelector("button[role='switch']") ?? null;
}

describe("TaskCreateDialog auto-start", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		previousActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		window.localStorage.clear();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.innerHTML = "";
		window.localStorage.clear();
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
	});

	function renderDialog() {
		const onCreate = vi.fn(() => "created");
		const onCreateAndStart = vi.fn(() => "started");
		act(() => {
			root.render(
				<TaskCreateDialog
					open
					onOpenChange={() => {}}
					prompt="Add a multiply helper"
					onPromptChange={() => {}}
					images={[]}
					onImagesChange={() => {}}
					onCreate={onCreate}
					onCreateAndStart={onCreateAndStart}
					onCreateMultiple={() => []}
					onCreateAndStartMultiple={() => []}
					startInPlanMode={false}
					onStartInPlanModeChange={() => {}}
					autoReviewEnabled={false}
					onAutoReviewEnabledChange={() => {}}
					autoReviewMode="commit"
					onAutoReviewModeChange={() => {}}
					workspaceId="workspace-1"
					branchRef="main"
					branchOptions={[]}
					onBranchRefChange={() => {}}
				/>,
			);
		});
		return { onCreate, onCreateAndStart };
	}

	it("creates without starting when auto-start is off (the default)", () => {
		const { onCreate, onCreateAndStart } = renderDialog();
		expect(findAutoStartSwitch()?.getAttribute("aria-checked")).toBe("false");

		act(() => {
			findCreateButton()?.click();
		});

		expect(onCreate).toHaveBeenCalledTimes(1);
		expect(onCreateAndStart).not.toHaveBeenCalled();
	});

	it("starts the task on Create once auto-start is switched on, and remembers the choice", () => {
		const { onCreate, onCreateAndStart } = renderDialog();

		act(() => {
			findAutoStartSwitch()?.click();
		});
		expect(window.localStorage.getItem(LocalStorageKey.TaskCreateAutoStart)).toBe("on");

		act(() => {
			findCreateButton()?.click();
		});

		expect(onCreateAndStart).toHaveBeenCalledTimes(1);
		expect(onCreate).not.toHaveBeenCalled();
	});
});

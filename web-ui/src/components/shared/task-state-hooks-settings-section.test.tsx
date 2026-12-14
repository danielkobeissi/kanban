import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { TaskStateHooksSettingsSection } from "@/components/shared/task-state-hooks-settings-section";

describe("TaskStateHooksSettingsSection", () => {
	it("hands a task agent instruction to the Kanban Agent when Done is picked", async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		const onChange = vi.fn();
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TaskStateHooksSettingsSection
					disabled={false}
					onChange={onChange}
					hooks={[
						{
							id: "h1",
							type: "instruction",
							target: "task_agent",
							state: "review",
							phase: "after",
							command: "",
							instruction: "Update the changelog.",
							enabled: true,
							timeoutSeconds: 60,
						},
					]}
				/>,
			),
		);
		const select = container.querySelector<HTMLSelectElement>('select[aria-label="Task state"]');
		const done = select?.querySelector<HTMLOptionElement>('option[value="done"]');
		expect(done?.disabled).toBe(false);

		await act(async () => {
			if (select) {
				select.value = "done";
				select.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});

		expect(onChange).toHaveBeenCalledWith([
			expect.objectContaining({ state: "done", phase: "after", target: "kanban_agent" }),
		]);
		await act(async () => root.unmount());
	});
});

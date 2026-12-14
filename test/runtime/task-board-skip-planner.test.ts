import { describe, expect, it } from "vitest";

import type { RuntimeBoardData } from "../../src/core/api-contract";
import { addTaskToColumn, updateTask } from "../../src/core/task-board-mutations";

const emptyBoard: RuntimeBoardData = { columns: [{ id: "backlog", title: "Backlog", cards: [] }], dependencies: [] };

describe("skipPlanner", () => {
	it("is stored on a task that asks for it and survives an edit", () => {
		const added = addTaskToColumn(
			emptyBoard,
			"backlog",
			{ prompt: "Small fix", baseRef: "main", skipPlanner: true },
			() => "aaaaaaaa",
		);
		expect(added.task.skipPlanner).toBe(true);

		const updated = updateTask(added.board, added.task.id, { prompt: "Small fix, edited", baseRef: "main" });
		expect(updated.task?.skipPlanner).toBe(true);
	});

	it("is left off other tasks", () => {
		const added = addTaskToColumn(emptyBoard, "backlog", { prompt: "Big one", baseRef: "main" }, () => "bbbbbbbb");
		expect(added.task).not.toHaveProperty("skipPlanner");
	});
});

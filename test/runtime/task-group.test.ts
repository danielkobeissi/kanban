import { describe, expect, it } from "vitest";

import { type RuntimeBoardData, runtimeBoardCardSchema } from "../../src/core/api-contract";
import { addTaskToColumn, createTaskGroup, moveTaskToColumn, updateTask } from "../../src/core/task-board-mutations";

const emptyBoard: RuntimeBoardData = {
	columns: [
		{ id: "backlog", title: "Backlog", cards: [] },
		{ id: "in_progress", title: "In Progress", cards: [] },
	],
	dependencies: [],
};

function addGroupedTask(board: RuntimeBoardData, name?: string) {
	const group = createTaskGroup(board, name, () => globalThis.crypto.randomUUID());
	return addTaskToColumn(board, "backlog", { prompt: "Do it", baseRef: "main", group }, () =>
		globalThis.crypto.randomUUID(),
	);
}

describe("task groups", () => {
	it("stays with the task when it is edited, moved and saved", () => {
		const { board, task } = addGroupedTask(emptyBoard, "  Login work ");
		expect(task.group?.name).toBe("Login work");

		const updated = updateTask(board, task.id, { prompt: "Do it better", baseRef: "main" });
		const moved = moveTaskToColumn(updated.board, task.id, "in_progress");

		expect(runtimeBoardCardSchema.parse(moved.task).group).toEqual(task.group);
	});

	it("names unnamed groups Group 1, Group 2, and so on, skipping names in use", () => {
		const first = addGroupedTask(emptyBoard);
		const second = addGroupedTask(first.board, "   ");

		expect(first.task.group?.name).toBe("Group 1");
		expect(second.task.group?.name).toBe("Group 2");
		expect(second.task.group?.id).not.toBe(first.task.group?.id);
	});

	it("is left off tasks created on their own", () => {
		const { task } = addTaskToColumn(emptyBoard, "backlog", { prompt: "Alone", baseRef: "main" }, () => "aaaaaaaa");
		expect(task).not.toHaveProperty("group");
	});
});

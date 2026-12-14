import type { DropResult } from "@hello-pangea/dnd";
import { describe, expect, it } from "vitest";

import { filterBoard, isCardInChat, toBoardDropResult } from "@/state/kanban-chat-view";
import type { BoardCard, BoardData } from "@/types";

function card(id: string, chatId?: string): BoardCard {
	return { id, title: id, prompt: id, startInPlanMode: false, baseRef: "main", createdAt: 1, updatedAt: 1, chatId };
}

const board: BoardData = {
	columns: [
		{ id: "backlog", title: "Backlog", cards: [card("hidden"), card("a", "c1"), card("x"), card("b", "c1")] },
		{ id: "in_progress", title: "In Progress", cards: [] },
	],
	dependencies: [],
};
const shown = new Set(["a", "b"]);

function drop(draggableId: string, from: number, to: number): DropResult {
	return {
		draggableId,
		type: "CARD",
		reason: "DROP",
		mode: "FLUID",
		combine: null,
		source: { droppableId: "backlog", index: from },
		destination: { droppableId: "backlog", index: to },
	};
}

describe("kanban chat view", () => {
	it("shows only the selected chat's cards", () => {
		expect(filterBoard(board, shown).columns[0]?.cards.map((entry) => entry.id)).toEqual(["a", "b"]);
		expect(isCardInChat(card("old"), "earlier", new Set(["c1"]))).toBe(true);
		expect(isCardInChat(card("a", "c1"), "earlier", new Set(["c1"]))).toBe(false);
	});

	it("maps a drag to positions that include the hidden cards", () => {
		const down = toBoardDropResult(board, shown, drop("a", 0, 1));
		expect([down.source.index, down.destination?.index]).toEqual([1, 3]);
		const up = toBoardDropResult(board, shown, drop("b", 1, 0));
		expect([up.source.index, up.destination?.index]).toEqual([3, 1]);
	});
});

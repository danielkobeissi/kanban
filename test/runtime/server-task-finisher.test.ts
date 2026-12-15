import { describe, expect, it, vi } from "vitest";

import type { RuntimeBoardData, RuntimeTaskSessionSummary } from "../../src/core/api-contract";
import { selectFinisherCandidates } from "../../src/server/task-finisher-port";
import {
	createTaskFinisher,
	FINISHER_MOVE_GRACE_MS,
	FINISHER_NO_PAGE_GRACE_MS,
	FINISHER_REVIEW_GRACE_MS,
	type FinisherCandidate,
	type TaskFinisherPort,
} from "../../src/workflow/server-task-finisher";

const workspace = { workspaceId: "w", workspacePath: "/repo" };
const finished = { state: "awaiting_review", reviewReason: "exit", lastOutputAt: 1 } as RuntimeTaskSessionSummary;

function candidate(overrides: Partial<FinisherCandidate> = {}): FinisherCandidate {
	return {
		workspace,
		taskId: "t",
		title: "Title",
		prompt: "Prompt",
		baseRef: "main",
		columnId: "review",
		summary: finished,
		...overrides,
	};
}

function setup(current: () => FinisherCandidate[], overrides: Partial<TaskFinisherPort> = {}) {
	let time = 0;
	const port = {
		listCandidates: vi.fn(async () => current()),
		hasOpenPage: vi.fn(() => true),
		moveToReview: vi.fn(async () => true),
		review: vi.fn<TaskFinisherPort["review"]>(async () => ({ kind: "approved" })),
		sendFeedback: vi.fn(async () => true),
		commit: vi.fn(async () => true),
		finish: vi.fn(async () => true),
		log: vi.fn(),
		...overrides,
	};
	const finisher = createTaskFinisher(port, () => time);
	const tickAt = async (at: number) => {
		time = at;
		await finisher.tick();
	};
	return { port, tickAt };
}

describe("task finisher", () => {
	it("gives the board page time before moving a finished card to Review", async () => {
		const { port, tickAt } = setup(() => [candidate({ columnId: "in_progress" })]);
		await tickAt(0);
		await tickAt(FINISHER_MOVE_GRACE_MS - 1);
		expect(port.moveToReview).not.toHaveBeenCalled();
		await tickAt(FINISHER_MOVE_GRACE_MS);
		expect(port.moveToReview).toHaveBeenCalledTimes(1);
	});

	it("does not wait when no board page is open", async () => {
		const { port, tickAt } = setup(() => [candidate()], { hasOpenPage: vi.fn(() => false) });
		await tickAt(0);
		await tickAt(FINISHER_NO_PAGE_GRACE_MS);
		expect(port.finish).toHaveBeenCalledTimes(1);
	});

	it("reviews, commits and finishes a card the page left in Review", async () => {
		const { port, tickAt } = setup(() => [candidate()]);
		await tickAt(0);
		await tickAt(FINISHER_REVIEW_GRACE_MS);
		expect(port.review).toHaveBeenCalledTimes(1);
		expect(port.commit).toHaveBeenCalledTimes(1);
		expect(port.finish).toHaveBeenCalledTimes(1);
	});

	it("never finishes a card whose commit did not land", async () => {
		const { port, tickAt } = setup(() => [candidate()], { commit: vi.fn(async () => false) });
		await tickAt(0);
		await tickAt(FINISHER_REVIEW_GRACE_MS);
		expect(port.finish).not.toHaveBeenCalled();
	});

	it("waits before asking to finish again, without reviewing or committing twice", async () => {
		const finish = vi.fn<TaskFinisherPort["finish"]>().mockResolvedValueOnce(false).mockResolvedValue(true);
		const { port, tickAt } = setup(() => [candidate()], { finish });
		await tickAt(0);
		await tickAt(FINISHER_REVIEW_GRACE_MS);
		await tickAt(FINISHER_REVIEW_GRACE_MS + 5_000);
		expect(finish).toHaveBeenCalledTimes(1);
		await tickAt(FINISHER_REVIEW_GRACE_MS * 2 + 60_000);
		expect(finish).toHaveBeenCalledTimes(2);
		expect(port.review).toHaveBeenCalledTimes(1);
		expect(port.commit).toHaveBeenCalledTimes(1);
	});

	it("does nothing while the page's review is running", async () => {
		const { port, tickAt } = setup(() => [candidate()], {
			review: vi.fn<TaskFinisherPort["review"]>(async () => ({ kind: "busy" })),
		});
		await tickAt(0);
		await tickAt(FINISHER_REVIEW_GRACE_MS);
		expect(port.commit).not.toHaveBeenCalled();
	});

	it("sends requested changes to the agent instead of committing", async () => {
		const { port, tickAt } = setup(() => [candidate()], {
			review: vi.fn<TaskFinisherPort["review"]>(async () => ({ kind: "changes", feedback: "fix x", maxRounds: 2 })),
		});
		await tickAt(0);
		await tickAt(FINISHER_REVIEW_GRACE_MS);
		expect(port.sendFeedback).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("fix x"));
		expect(port.commit).not.toHaveBeenCalled();
	});

	it("leaves a task alone while its agent is working or was interrupted", async () => {
		for (const summary of [
			{ state: "running" },
			{ state: "awaiting_review", reviewReason: "interrupted" },
		] as RuntimeTaskSessionSummary[]) {
			const { port, tickAt } = setup(() => [candidate({ summary })]);
			await tickAt(0);
			await tickAt(FINISHER_REVIEW_GRACE_MS * 2);
			expect(port.review).not.toHaveBeenCalled();
		}
	});

	it("only picks up auto-commit cards that no other card is linked to", () => {
		const card = (id: string, autoReviewEnabled: boolean) => ({
			id,
			title: id,
			prompt: id,
			baseRef: "main",
			autoReviewEnabled,
			autoReviewMode: "commit",
		});
		const board = {
			columns: [{ id: "review", cards: [card("a", true), card("b", false), card("c", true)] }],
			dependencies: [{ id: "d", fromTaskId: "c", toTaskId: "z" }],
		} as unknown as RuntimeBoardData;
		expect(selectFinisherCandidates(workspace, board, {}).map((item) => item.taskId)).toEqual(["a"]);
	});
});

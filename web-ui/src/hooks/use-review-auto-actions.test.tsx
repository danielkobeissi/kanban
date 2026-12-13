import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskGitAction } from "@/git-actions/build-task-git-action-prompt";
import {
	type CheckTaskCommitLanded,
	type ReviewAutoActions,
	useReviewAutoActions,
} from "@/hooks/use-review-auto-actions";
import { resetWorkspaceMetadataStore, setTaskWorkspaceSnapshot } from "@/stores/workspace-metadata-store";
import type { BoardColumnId, BoardData, ReviewTaskWorkspaceSnapshot } from "@/types";

function createBoard(autoReviewEnabled: boolean): BoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{ id: "in_progress", title: "In Progress", cards: [] },
			{
				id: "review",
				title: "Review",
				cards: [
					{
						id: "task-1",
						title: "Test task",
						prompt: "Test task",
						startInPlanMode: false,
						autoReviewEnabled,
						autoReviewMode: "commit",
						baseRef: "main",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			{ id: "trash", title: "Done", cards: [] },
		],
		dependencies: [],
	};
}

const workspaceSnapshots: Record<string, ReviewTaskWorkspaceSnapshot> = {
	"task-1": {
		taskId: "task-1",
		path: "/tmp/task-1",
		branch: "task-1",
		isDetached: false,
		headCommit: "abc123",
		changedFiles: 3,
		additions: 10,
		deletions: 2,
	},
};

function HookHarness({
	board,
	runAutoReviewGitAction,
	requestMoveTaskToTrash,
}: {
	board: BoardData;
	runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
	requestMoveTaskToTrash: (taskId: string, fromColumnId: BoardColumnId) => Promise<void>;
}): null {
	setTaskWorkspaceSnapshot(workspaceSnapshots["task-1"] ?? null);
	useReviewAutoActions({
		board,
		taskGitActionLoadingByTaskId: {},
		runAutoReviewGitAction,
		requestMoveTaskToTrash,
	});
	return null;
}

function CommitHarness({
	board,
	snapshot,
	runAutoReviewGitAction,
	requestMoveTaskToTrash,
	checkTaskCommitLanded,
	onActions,
}: {
	board: BoardData;
	snapshot: ReviewTaskWorkspaceSnapshot;
	runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
	requestMoveTaskToTrash: (taskId: string, fromColumnId: BoardColumnId) => Promise<void>;
	checkTaskCommitLanded: CheckTaskCommitLanded;
	onActions: (actions: ReviewAutoActions) => void;
}): null {
	setTaskWorkspaceSnapshot(snapshot);
	onActions(
		useReviewAutoActions({
			board,
			taskGitActionLoadingByTaskId: {},
			runAutoReviewGitAction,
			requestMoveTaskToTrash,
			checkTaskCommitLanded,
		}),
	);
	return null;
}

const dirtySnapshot: ReviewTaskWorkspaceSnapshot = {
	taskId: "task-1",
	path: "/tmp/task-1",
	branch: null,
	isDetached: true,
	headCommit: "abc123",
	changedFiles: 3,
	additions: 10,
	deletions: 2,
};

const committedSnapshot: ReviewTaskWorkspaceSnapshot = {
	...dirtySnapshot,
	headCommit: "def456",
	changedFiles: 0,
	additions: 0,
	deletions: 0,
};

describe("useReviewAutoActions", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		vi.useFakeTimers();
		previousActEnvironment = (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		resetWorkspaceMetadataStore();
		container.remove();
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
		vi.useRealTimers();
	});

	it("cancels a scheduled auto review action when autoReviewEnabled is turned off", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
				/>,
			);
		});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(false)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
				/>,
			);
		});

		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
		expect(requestMoveTaskToTrash).not.toHaveBeenCalled();
	});
	async function renderCommitHarness(input: {
		board: BoardData;
		snapshot: ReviewTaskWorkspaceSnapshot;
		runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
		requestMoveTaskToTrash: (taskId: string, fromColumnId: BoardColumnId) => Promise<void>;
		checkTaskCommitLanded: CheckTaskCommitLanded;
	}): Promise<ReviewAutoActions> {
		let actions: ReviewAutoActions | null = null;
		await act(async () => {
			root.render(
				<CommitHarness
					{...input}
					onActions={(next) => {
						actions = next;
					}}
				/>,
			);
		});
		if (!actions) {
			throw new Error("hook did not render");
		}
		return actions;
	}

	it("moves a card to Done after a manual commit lands on the base branch", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});
		const checkTaskCommitLanded = vi.fn<CheckTaskCommitLanded>(async () => ({
			ok: true,
			landed: true,
			reason: "landed",
		}));
		const props = { runAutoReviewGitAction, requestMoveTaskToTrash, checkTaskCommitLanded };

		const actions = await renderCommitHarness({ ...props, board: createBoard(false), snapshot: dirtySnapshot });
		act(() => {
			actions.trackManualCommit("task-1");
		});
		await renderCommitHarness({ ...props, board: createBoard(false), snapshot: committedSnapshot });
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
		expect(checkTaskCommitLanded).toHaveBeenCalledWith(expect.objectContaining({ id: "task-1" }), "abc123");
		expect(requestMoveTaskToTrash).toHaveBeenCalledWith("task-1", "review", { skipWorkingChangeWarning: true });
	});

	it("keeps a card in Review when its commit did not reach the base branch", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});
		const checkTaskCommitLanded = vi.fn<CheckTaskCommitLanded>(async () => ({
			ok: true,
			landed: false,
			reason: "commits_not_on_base",
		}));
		const props = { runAutoReviewGitAction, requestMoveTaskToTrash, checkTaskCommitLanded };

		const actions = await renderCommitHarness({ ...props, board: createBoard(false), snapshot: dirtySnapshot });
		act(() => {
			actions.trackManualCommit("task-1");
		});
		await renderCommitHarness({ ...props, board: createBoard(false), snapshot: committedSnapshot });
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(checkTaskCommitLanded).toHaveBeenCalledTimes(1);
		expect(requestMoveTaskToTrash).not.toHaveBeenCalled();
	});

	it("checks an auto commit against the base branch before moving the card to Done", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});
		const checkTaskCommitLanded = vi.fn<CheckTaskCommitLanded>(async () => ({
			ok: true,
			landed: true,
			reason: "landed",
		}));
		const props = { runAutoReviewGitAction, requestMoveTaskToTrash, checkTaskCommitLanded };

		await renderCommitHarness({ ...props, board: createBoard(true), snapshot: dirtySnapshot });
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(runAutoReviewGitAction).toHaveBeenCalledWith("task-1", "commit");

		await renderCommitHarness({ ...props, board: createBoard(true), snapshot: committedSnapshot });
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(checkTaskCommitLanded).toHaveBeenCalledWith(expect.objectContaining({ id: "task-1" }), "abc123");
		expect(requestMoveTaskToTrash).toHaveBeenCalledWith("task-1", "review", { skipWorkingChangeWarning: true });
	});
});

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTaskReviewerGate } from "@/hooks/use-task-reviewer-gate";
import type { RuntimeConfigResponse, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardData } from "@/types";

const showAppToastMock = vi.hoisted(() => vi.fn());
const reviewTaskMutateMock = vi.hoisted(() => vi.fn());

vi.mock("@/components/app-toaster", () => ({
	showAppToast: showAppToastMock,
}));

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		runtime: {
			reviewTask: { mutate: reviewTaskMutateMock },
		},
	}),
}));

function createBoard(autoReviewEnabled: boolean): BoardData {
	return {
		columns: [
			{
				id: "review",
				title: "Review",
				cards: [
					{
						id: "task-1",
						title: "Move the button",
						prompt: "Move the button",
						startInPlanMode: false,
						autoReviewEnabled,
						autoReviewMode: "commit",
						baseRef: "main",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
		],
		dependencies: [],
	};
}

function createSession(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "awaiting_review",
		agentId: "cline",
		workspacePath: "/tmp/task-1",
		pid: null,
		startedAt: 1,
		updatedAt: 2,
		lastOutputAt: 2,
		reviewReason: "hook",
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		warningMessage: null,
		...overrides,
	} as RuntimeTaskSessionSummary;
}

function createRuntimeConfig(reviewerEnabled: boolean): RuntimeConfigResponse {
	return {
		selectedAgentId: "cline",
		workflowAgents: {
			planner: { enabled: false, agentId: "claude", model: "" },
			reviewer: { enabled: reviewerEnabled, agentId: "claude", model: "opus", maxRounds: 2 },
		},
	} as RuntimeConfigResponse;
}

type GateInput = Parameters<typeof useTaskReviewerGate>[0];

function HookHarness(props: {
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	reviewerEnabled: boolean;
	runAutoReviewGitAction: GateInput["runAutoReviewGitAction"];
	sendTaskChatMessage: GateInput["sendTaskChatMessage"];
}): null {
	useTaskReviewerGate({
		currentProjectId: "project-1",
		board: props.board,
		sessions: props.sessions,
		runtimeProjectConfig: createRuntimeConfig(props.reviewerEnabled),
		runAutoReviewGitAction: props.runAutoReviewGitAction,
		sendTaskSessionInput: (async () => ({ ok: true })) as unknown as GateInput["sendTaskSessionInput"],
		sendTaskChatMessage: props.sendTaskChatMessage,
	});
	return null;
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("useTaskReviewerGate on tasks without auto commit/PR", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		window.localStorage.clear();
		showAppToastMock.mockReset();
		reviewTaskMutateMock.mockReset();
		previousActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
	});

	function render(input: {
		autoReviewEnabled: boolean;
		reviewerEnabled?: boolean;
		session?: RuntimeTaskSessionSummary;
	}) {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		act(() => {
			root.render(
				<HookHarness
					board={createBoard(input.autoReviewEnabled)}
					sessions={{ "task-1": input.session ?? createSession() }}
					reviewerEnabled={input.reviewerEnabled ?? true}
					runAutoReviewGitAction={runAutoReviewGitAction}
					sendTaskChatMessage={sendTaskChatMessage as unknown as GateInput["sendTaskChatMessage"]}
				/>,
			);
		});
		return { runAutoReviewGitAction, sendTaskChatMessage };
	}

	it("reviews a manual task when its agent stops in Review, and leaves it there on approval", async () => {
		reviewTaskMutateMock.mockResolvedValue({ ok: true, verdict: "approve", feedback: "Looks good." });
		const { runAutoReviewGitAction, sendTaskChatMessage } = render({ autoReviewEnabled: false });
		await flush();

		expect(reviewTaskMutateMock).toHaveBeenCalledTimes(1);
		expect(reviewTaskMutateMock).toHaveBeenCalledWith({
			taskId: "task-1",
			baseRef: "main",
			taskPrompt: "Move the button",
		});
		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
	});

	it("sends the reviewer's feedback to the agent when it requests changes", async () => {
		reviewTaskMutateMock.mockResolvedValue({
			ok: true,
			verdict: "changes_requested",
			feedback: "Add a test.",
		});
		const { sendTaskChatMessage } = render({ autoReviewEnabled: false });
		await flush();

		expect(sendTaskChatMessage).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(sendTaskChatMessage.mock.calls[0])).toContain("Add a test.");
	});

	it("does not review on its own for auto commit/PR tasks or after an interrupted turn", async () => {
		render({ autoReviewEnabled: true });
		await flush();
		render({ autoReviewEnabled: false, session: createSession({ reviewReason: "interrupted" }) });
		await flush();

		expect(reviewTaskMutateMock).not.toHaveBeenCalled();
	});

	it("does nothing while the reviewer is disabled", async () => {
		render({ autoReviewEnabled: false, reviewerEnabled: false });
		await flush();

		expect(reviewTaskMutateMock).not.toHaveBeenCalled();
	});
});

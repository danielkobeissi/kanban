import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	STALE_TASK_NOTIFICATION_PREFIX,
	type UseStaleTaskMonitorResult,
	useStaleTaskMonitor,
} from "@/hooks/use-stale-task-monitor";
import type { RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardData } from "@/types";

vi.mock("@/components/app-toaster", () => ({
	showAppToast: vi.fn(),
}));

const HOME_AGENT_TASK_ID = "__home_agent__:project-1:cline";

function createBoard(): BoardData {
	return {
		columns: [
			{
				id: "in_progress",
				title: "In Progress",
				cards: [
					{
						id: "task-1",
						title: "Move the button",
						prompt: "Move the button",
						startInPlanMode: false,
						baseRef: "main",
						createdAt: Date.now(),
						updatedAt: Date.now(),
					},
				],
			},
		],
		dependencies: [],
	};
}

function createSession(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	const now = Date.now();
	return {
		taskId: "task-1",
		state: "running",
		agentId: "cline",
		workspacePath: "/tmp/task-1",
		pid: null,
		startedAt: now,
		updatedAt: now,
		lastOutputAt: now,
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		...overrides,
	} as RuntimeTaskSessionSummary;
}

type MonitorInput = Parameters<typeof useStaleTaskMonitor>[0];

let latestResult: UseStaleTaskMonitorResult | null = null;

function HookHarness(props: {
	sessions: Record<string, RuntimeTaskSessionSummary>;
	board: BoardData;
	startTaskSession: MonitorInput["startTaskSession"];
	sendTaskChatMessage: MonitorInput["sendTaskChatMessage"];
}): null {
	latestResult = useStaleTaskMonitor({
		currentProjectId: "project-1",
		board: props.board,
		sessions: props.sessions,
		selectedAgentId: "cline",
		startTaskSession: props.startTaskSession,
		sendTaskSessionInput: (async () => ({ ok: true })) as unknown as MonitorInput["sendTaskSessionInput"],
		sendTaskChatMessage: props.sendTaskChatMessage,
	});
	return null;
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("useStaleTaskMonitor", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;
	const board = createBoard();
	const homeAgentSession = createSession({ taskId: HOME_AGENT_TASK_ID });

	beforeEach(() => {
		latestResult = null;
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

	function render(
		sessions: Record<string, RuntimeTaskSessionSummary>,
		mocks: {
			sendTaskChatMessage: ReturnType<typeof vi.fn>;
			startTaskSession: ReturnType<typeof vi.fn>;
		},
	) {
		act(() => {
			root.render(
				<HookHarness
					board={board}
					sessions={sessions}
					startTaskSession={mocks.startTaskSession as unknown as MonitorInput["startTaskSession"]}
					sendTaskChatMessage={mocks.sendTaskChatMessage as unknown as MonitorInput["sendTaskChatMessage"]}
				/>,
			);
		});
	}

	function createMocks() {
		return {
			sendTaskChatMessage: vi.fn(async () => ({ ok: true })),
			startTaskSession: vi.fn(async () => ({ ok: true })),
		};
	}

	it("tells the Kanban Agent once when a healthy task stops", async () => {
		const mocks = createMocks();
		render({ "task-1": createSession(), [HOME_AGENT_TASK_ID]: homeAgentSession }, mocks);
		await flush();
		expect(mocks.sendTaskChatMessage).not.toHaveBeenCalled();

		const failedSessions = {
			"task-1": createSession({ state: "failed", reviewReason: "error" }),
			[HOME_AGENT_TASK_ID]: homeAgentSession,
		};
		render(failedSessions, mocks);
		await flush();
		render({ ...failedSessions }, mocks);
		await flush();

		expect(mocks.sendTaskChatMessage).toHaveBeenCalledTimes(1);
		const [taskId, prompt] = mocks.sendTaskChatMessage.mock.calls[0] as unknown as [string, string];
		expect(taskId).toBe(HOME_AGENT_TASK_ID);
		expect(prompt).toContain(STALE_TASK_NOTIFICATION_PREFIX);
		expect(prompt).toContain("task-1");
		expect(prompt).toContain("task restart --task-id");
		expect(latestResult?.staleReasonByTaskId["task-1"]).toBe("failed");
	});

	it("does not report tasks that were already stuck when the board loaded", async () => {
		const mocks = createMocks();
		render(
			{
				"task-1": createSession({ state: "failed", reviewReason: "error" }),
				[HOME_AGENT_TASK_ID]: homeAgentSession,
			},
			mocks,
		);
		await flush();
		expect(mocks.sendTaskChatMessage).not.toHaveBeenCalled();
		expect(latestResult?.staleReasonByTaskId["task-1"]).toBe("failed");
	});

	it("restarts a stale task with a fresh session", async () => {
		const mocks = createMocks();
		render({ "task-1": createSession({ state: "failed", reviewReason: "error" }) }, mocks);
		act(() => {
			latestResult?.restartTask("task-1");
		});
		await flush();
		expect(mocks.startTaskSession).toHaveBeenCalledWith(expect.objectContaining({ id: "task-1" }), {
			restart: true,
		});
	});
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const prepareAgentLaunchMock = vi.hoisted(() => vi.fn());
const ptySessionSpawnMock = vi.hoisted(() => vi.fn());

vi.mock("../../../src/terminal/agent-session-adapters.js", () => ({
	prepareAgentLaunch: prepareAgentLaunchMock,
}));

vi.mock("../../../src/terminal/pty-session.js", () => ({
	PtySession: {
		spawn: ptySessionSpawnMock,
	},
}));

import type { RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import { TerminalSessionManager } from "../../../src/terminal/session-manager";

interface MockSpawnRequest {
	onData?: (chunk: Buffer) => void;
	onExit?: (event: { exitCode: number | null; signal?: number }) => void;
}

function createMockPtySession(pid: number, request: MockSpawnRequest) {
	return {
		pid,
		write: vi.fn(),
		resize: vi.fn(),
		pause: vi.fn(),
		resume: vi.fn(),
		stop: vi.fn(),
		wasInterrupted: vi.fn(() => false),
		triggerData: (chunk: string) => {
			request.onData?.(Buffer.from(chunk, "utf8"));
		},
		triggerExit: (exitCode: number | null) => {
			request.onExit?.({ exitCode });
		},
	};
}

const START_REQUEST = {
	taskId: "task-1",
	agentId: "claude" as const,
	binary: "claude",
	args: [],
	cwd: "/tmp/task-1",
	prompt: "Fix the bug",
};

describe("TerminalSessionManager restart", () => {
	beforeEach(() => {
		prepareAgentLaunchMock.mockReset();
		ptySessionSpawnMock.mockReset();
		prepareAgentLaunchMock.mockImplementation(async (input: { args: string[]; binary?: string }) => ({
			binary: input.binary,
			args: [...input.args],
			env: {},
		}));
	});

	it("replaces a running session without reporting the old one as exited", async () => {
		const spawnedSessions: Array<ReturnType<typeof createMockPtySession>> = [];
		ptySessionSpawnMock.mockImplementation((request: MockSpawnRequest) => {
			const session = createMockPtySession(spawnedSessions.length === 0 ? 111 : 222, request);
			spawnedSessions.push(session);
			return session;
		});
		const manager = new TerminalSessionManager();
		const summaries: RuntimeTaskSessionSummary[] = [];
		manager.onSummary((summary) => {
			summaries.push(summary);
		});

		await manager.startTaskSession(START_REQUEST);
		expect(manager.getSummary("task-1")?.state).toBe("running");

		manager.discardTaskSessionForRestart("task-1");
		expect(spawnedSessions[0]?.stop).toHaveBeenCalledTimes(1);

		await manager.startTaskSession(START_REQUEST);
		expect(ptySessionSpawnMock).toHaveBeenCalledTimes(2);
		summaries.length = 0;

		// The old process exits and prints late output after the new one took over.
		spawnedSessions[0]?.triggerData("late output");
		spawnedSessions[0]?.triggerExit(143);

		expect(summaries.some((summary) => summary.state !== "running")).toBe(false);
		expect(manager.getSummary("task-1")?.state).toBe("running");
		expect(manager.getSummary("task-1")?.pid).toBe(222);
	});

	it("does nothing when the task has no running session", () => {
		const manager = new TerminalSessionManager();
		expect(() => manager.discardTaskSessionForRestart("missing")).not.toThrow();
	});
});

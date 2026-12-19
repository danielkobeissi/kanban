import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeBoardCard, RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import {
	createTaskOrchestratorPort,
	selectOrchestratorCandidates,
	type TaskOrchestratorPortDependencies,
} from "../../../src/server/task-orchestrator-port";
import { updateAgentInboxState } from "../../../src/state/agent-coordination-store";
import { loadKanbanChats } from "../../../src/state/workspace-state";
import type { DeliverInstruction } from "../../../src/workflow/task-state-hooks";

vi.mock("../../../src/state/workspace-state", () => ({ loadKanbanChats: vi.fn(async () => []) }));

const scope = { workspaceId: "w", workspacePath: "/repo" };
const block = { reason: "error" as const, description: "d", key: "k" };
const card = {
	id: "t",
	title: "T",
	prompt: "Do it",
	chatId: "own",
	startInPlanMode: false,
	baseRef: "main",
	createdAt: 1,
	updatedAt: 1,
} as RuntimeBoardCard;
const board = {
	columns: [
		{ id: "backlog" as const, title: "", cards: [{ ...card, id: "b" }] },
		{ id: "in_progress" as const, title: "", cards: [card] },
		{ id: "trash" as const, title: "", cards: [{ ...card, id: "d" }] },
	],
	dependencies: [],
};

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "kanban-orchestrator-port-"));
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

function setup(deliver: DeliverInstruction, selectedAgentId: "cline" | "claude" = "cline") {
	const sendTaskChatMessage = vi.fn(async () => ({ ok: true, summary: null }));
	const startTaskSession = vi.fn(async () => ({ ok: true, summary: null }));
	const port = createTaskOrchestratorPort({
		listWorkspaces: () => [scope],
		getWorkspaceDirectoryPath: () => directory,
		buildWorkspaceStateSnapshot: async () => ({ board, sessions: {} }),
		listAgentSummaries: () => [],
		getSelectedAgentId: async () => selectedAgentId,
		deliverInstruction: deliver,
		createApis: async () => ({ runtimeApi: { sendTaskChatMessage, startTaskSession } }),
		notifyChanged: () => {},
		log: () => {},
	} as unknown as TaskOrchestratorPortDependencies);
	const [candidate] = selectOrchestratorCandidates(board, {});
	if (!candidate) {
		throw new Error("no candidate");
	}
	return { port, candidate, sendTaskChatMessage, startTaskSession };
}

describe("task orchestrator port", () => {
	it("only looks at started cards", () => {
		expect(selectOrchestratorCandidates(board, {}).map(({ taskId }) => taskId)).toEqual(["t"]);
	});

	it("recognizes approval prompts and any provider's credit error", () => {
		const session = (value: object) => ({ t: value as RuntimeTaskSessionSummary });
		const approval = session({ latestHookActivity: { hookEventName: "PermissionRequest" } });
		expect(selectOrchestratorCandidates(board, approval)[0]?.isAwaitingApproval).toBe(true);
		const credit = session({ reviewReason: "error", latestHookActivity: { finalMessage: "402 payment required" } });
		expect(selectOrchestratorCandidates(board, credit)[0]?.isOutOfCredit).toBe(true);
	});

	it("continues a saved Cline chat when its agent is gone, marked as automation", async () => {
		const { port, candidate, sendTaskChatMessage } = setup(async () => ({ delivered: false, code: "not_running" }));
		expect(await port.push(scope, candidate, block)).toEqual({ ok: true, error: undefined });
		expect(sendTaskChatMessage).toHaveBeenCalledWith(
			scope,
			expect.objectContaining({ taskId: "t", automated: true }),
		);
	});

	it("never gets around an approval prompt or a card that refuses messages", async () => {
		const deliver = vi.fn<DeliverInstruction>(async () => ({
			delivered: false,
			code: "awaiting_approval",
			reason: "waiting",
		}));
		const { port, candidate, sendTaskChatMessage } = setup(deliver);
		expect(await port.push(scope, candidate, block)).toEqual({ ok: false, error: "waiting" });
		await updateAgentInboxState(directory, (state) => ({
			state: { ...state, policies: { t: "hold" } },
			value: undefined,
		}));
		expect((await port.push(scope, candidate, block)).ok).toBe(false);
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
	});

	it("restarts in the same worktree, marked as automation", async () => {
		const { port, candidate, startTaskSession } = setup(async () => ({ delivered: true }));
		await port.restart(scope, candidate);
		expect(startTaskSession).toHaveBeenCalledWith(
			scope,
			expect.objectContaining({ taskId: "t", prompt: "Do it", restart: true, automated: true }),
		);
	});

	it("asks the Kanban Agent only in the chat the task belongs to", async () => {
		vi.mocked(loadKanbanChats).mockResolvedValueOnce([
			{ id: "other", sessionChatId: "other", isActive: true },
			{ id: "own", sessionChatId: "own", isActive: false },
		] as Awaited<ReturnType<typeof loadKanbanChats>>);
		const deliver = vi.fn<DeliverInstruction>(async () => ({ delivered: true }));
		const { port, candidate } = setup(deliver);
		await port.askKanbanAgent(scope, candidate, block, []);
		expect(deliver).toHaveBeenCalledWith(scope, expect.objectContaining({ target: "kanban_agent", chatId: "own" }));
	});

	it("reports a terminal Kanban Agent that is not running", async () => {
		const { port, candidate } = setup(
			async () => ({ delivered: false, code: "not_running", reason: "not running" }),
			"claude",
		);
		expect(await port.askKanbanAgent(scope, candidate, block, ["push"])).toEqual({ ok: false, error: "not running" });
	});
});

// Orchestrates the planner and reviewer stages around a task's executor agent.
//
//   start task ──► planner (read-only, one shot) ──► executor gets task + plan
//   executor done ──► reviewer (read-only, one shot) ──► approve: commit/PR as usual
//                                                    └─► changes: feedback goes back to the executor
//
// The browser drives the review loop (it already owns auto commit/PR), and calls
// runTaskReview; the planner runs inside task session start.
import type {
	RuntimeTaskReviewResponse,
	RuntimeTaskSessionSummary,
	RuntimeWorkflowReviewerSettings,
	RuntimeWorkflowStageSettings,
} from "../core/api-contract";
import { runStageAgent } from "./run-stage-agent";
import { createSharedRun } from "./shared-review-run";
import { changeOnlyAddsTests, collectTaskReviewDiff } from "./task-review-diff";
import { clearTaskPlan, readTaskPlan, writeTaskPlan } from "./task-workflow-artifacts";
import {
	buildExecutorPromptWithPlan,
	buildPlannerPrompt,
	buildReviewerPrompt,
	parseReviewerOutput,
} from "./workflow-prompts";

export interface PlanTaskInput {
	workspaceId: string;
	taskId: string;
	cwd: string;
	taskPrompt: string;
	settings: RuntimeWorkflowStageSettings;
	/** Use the plan already written for this task instead of planning again (task restarts). */
	reuseExistingPlan?: boolean;
	/** The project's rules, which the plan must follow. */
	projectRules?: string;
	/** The project's indications for the planner, already rendered. */
	indicationsSection?: string;
}

/**
 * Runs the planner and returns the prompt the executor should start with.
 * A task with an empty prompt (for example one resumed without new instructions) is left as is.
 */
export async function planTask(input: PlanTaskInput): Promise<string> {
	if (!input.taskPrompt.trim()) {
		return input.taskPrompt;
	}
	if (input.reuseExistingPlan) {
		const existingPlan = await readTaskPlan(input.workspaceId, input.taskId);
		if (existingPlan) {
			return buildExecutorPromptWithPlan(input.taskPrompt, existingPlan);
		}
	}
	await clearTaskPlan(input.workspaceId, input.taskId);
	const plan = await runStageAgent({
		agentId: input.settings.agentId,
		model: input.settings.model,
		cwd: input.cwd,
		prompt: buildPlannerPrompt(input.taskPrompt, input.projectRules, input.indicationsSection),
	});
	await writeTaskPlan(input.workspaceId, input.taskId, plan);
	return buildExecutorPromptWithPlan(input.taskPrompt, plan);
}

/**
 * The session status shown on a task while its planner runs: no agent session exists yet, so
 * without it the card would show nothing for the minutes the planner takes.
 */
export function buildPlanningSessionSummary(input: {
	taskId: string;
	workspacePath: string;
	now?: number;
}): RuntimeTaskSessionSummary {
	const now = input.now ?? Date.now();
	return {
		taskId: input.taskId,
		state: "running",
		mode: null,
		// Not the planner's agent: the board picks the task's chat or terminal view from this id,
		// and the task's own agent is only known once its session starts.
		agentId: null,
		workspacePath: input.workspacePath,
		pid: null,
		startedAt: now,
		updatedAt: now,
		lastOutputAt: null,
		reviewReason: null,
		exitCode: null,
		lastHookAt: now,
		latestHookActivity: {
			activityText: "Planning: the planner agent is writing the implementation plan",
			toolName: null,
			toolInputSummary: null,
			finalMessage: null,
			hookEventName: null,
			notificationType: null,
			source: "kanban-planner",
		},
		warningMessage: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
	};
}

export interface ReviewTaskInput {
	workspaceId: string;
	taskId: string;
	cwd: string;
	baseRef: string;
	taskPrompt: string;
	settings: RuntimeWorkflowReviewerSettings;
	/** The project's rules; the reviewer flags any the change breaks. */
	projectRules?: string;
	/** The project's indications for the reviewer, already rendered. */
	indicationsSection?: string;
}

const shareReviewRun = createSharedRun<RuntimeTaskReviewResponse>();

export async function reviewTask(input: ReviewTaskInput): Promise<RuntimeTaskReviewResponse> {
	if (await changeOnlyAddsTests(input.cwd, input.baseRef)) {
		return { ok: true, verdict: "approve", feedback: "", skipped: true };
	}
	const [diff, plan] = await Promise.all([
		collectTaskReviewDiff(input.cwd, input.baseRef),
		readTaskPlan(input.workspaceId, input.taskId),
	]);
	const prompt = buildReviewerPrompt({
		taskPrompt: input.taskPrompt,
		baseRef: input.baseRef,
		diff,
		plan,
		projectRules: input.projectRules,
		indicationsSection: input.indicationsSection,
	});
	// The prompt holds the task and its diff, so only a review of the same change is shared.
	return await shareReviewRun(`${input.workspaceId}:${input.taskId}:${prompt}`, async () => {
		const output = await runStageAgent({
			agentId: input.settings.agentId,
			model: input.settings.model,
			cwd: input.cwd,
			prompt,
		});
		const parsed = parseReviewerOutput(output);
		return { ok: true, verdict: parsed.verdict, feedback: parsed.feedback };
	});
}

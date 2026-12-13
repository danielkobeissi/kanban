// Stores the planner's plan per task, outside the worktree so it never lands in the task's diff.
// The reviewer reads it back to check the implementation against what was planned.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { KANBAN_RUNTIME_HOME_DIR_NAME, normalizeTaskIdForWorktreePath } from "../workspace/task-worktree-path";

const WORKFLOW_DIR_NAME = "workflow";
const PLAN_FILE_NAME = "plan.md";

function sanitizeWorkspaceId(workspaceId: string): string {
	return workspaceId.replaceAll(/[^A-Za-z0-9._-]/gu, "_");
}

export function getTaskWorkflowDir(workspaceId: string, taskId: string): string {
	return join(
		homedir(),
		KANBAN_RUNTIME_HOME_DIR_NAME,
		WORKFLOW_DIR_NAME,
		sanitizeWorkspaceId(workspaceId),
		normalizeTaskIdForWorktreePath(taskId),
	);
}

export async function writeTaskPlan(workspaceId: string, taskId: string, plan: string): Promise<string> {
	const dir = getTaskWorkflowDir(workspaceId, taskId);
	await mkdir(dir, { recursive: true });
	const planPath = join(dir, PLAN_FILE_NAME);
	await writeFile(planPath, plan, "utf8");
	return planPath;
}

export async function readTaskPlan(workspaceId: string, taskId: string): Promise<string | null> {
	const planPath = join(getTaskWorkflowDir(workspaceId, taskId), PLAN_FILE_NAME);
	const plan = await readFile(planPath, "utf8").catch(() => null);
	return plan?.trim() ? plan : null;
}

export async function clearTaskPlan(workspaceId: string, taskId: string): Promise<void> {
	await rm(getTaskWorkflowDir(workspaceId, taskId), { recursive: true, force: true });
}

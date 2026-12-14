// Builds the one-shot, non-interactive command line for a planner or reviewer stage.
// Stages are read-only advisers: they may inspect the worktree but must never edit it,
// so every invocation pins the agent to its most restrictive non-interactive mode.
import { getRuntimeAgentCatalogEntry } from "../core/agent-catalog";
import type { RuntimeWorkflowStageAgentId } from "../core/api-contract";
import { CLAUDE_LEAN_STAGE_ARGS } from "./claude-stage-options";

export interface StageAgentInvocationInput {
	agentId: RuntimeWorkflowStageAgentId;
	model: string;
	/** File holding the full stage prompt. Used by agents that read the prompt from a file. */
	promptFilePath: string;
	/** File the agent writes its final message to, for agents whose stdout carries progress logs. */
	outputFilePath: string;
	/** Claude Code only: the effort level to run at. */
	effort?: string | null;
}

export interface StageAgentInvocation {
	binary: string;
	args: string[];
	/** When true, the prompt is written to the process stdin. */
	promptViaStdin: boolean;
	/** Where the stage's final answer is read from once the process exits. */
	outputSource: "stdout" | "file";
}

// Claude Code: in print mode, tools that need approval are denied, so the stage can read and
// search but not edit. Pinning the permission mode overrides a user default such as bypass.
const CLAUDE_READ_ONLY_GIT_TOOLS = ["Bash(git diff:*)", "Bash(git log:*)", "Bash(git status:*)", "Bash(git show:*)"];
const CLAUDE_DISALLOWED_TOOLS = ["Edit", "Write", "NotebookEdit", "MultiEdit"];

function resolveBinary(agentId: RuntimeWorkflowStageAgentId): string {
	return getRuntimeAgentCatalogEntry(agentId)?.binary ?? agentId;
}

function modelArgs(flag: string, model: string): string[] {
	const trimmed = model.trim();
	return trimmed ? [flag, trimmed] : [];
}

export function buildStageAgentInvocation(input: StageAgentInvocationInput): StageAgentInvocation {
	const binary = resolveBinary(input.agentId);
	switch (input.agentId) {
		case "claude":
			return {
				binary,
				args: [
					"--print",
					...CLAUDE_LEAN_STAGE_ARGS,
					...(input.effort ? ["--effort", input.effort] : []),
					"--output-format",
					"text",
					"--permission-mode",
					"default",
					"--allowedTools",
					...CLAUDE_READ_ONLY_GIT_TOOLS,
					"--disallowedTools",
					...CLAUDE_DISALLOWED_TOOLS,
					...modelArgs("--model", input.model),
				],
				promptViaStdin: true,
				outputSource: "stdout",
			};
		case "codex":
			return {
				binary,
				args: [
					"exec",
					"--sandbox",
					"read-only",
					"--skip-git-repo-check",
					"--color",
					"never",
					"--output-last-message",
					input.outputFilePath,
					...modelArgs("--model", input.model),
					"-",
				],
				promptViaStdin: true,
				outputSource: "file",
			};
		case "droid":
			// `droid exec` defaults to read-only autonomy when no --auto level is given.
			return {
				binary,
				args: ["exec", "--file", input.promptFilePath, ...modelArgs("--model", input.model)],
				promptViaStdin: false,
				outputSource: "stdout",
			};
	}
}

// The SDK stops a shell command after 30 seconds, which cuts off builds and test suites and leaves
// the agent polling for them. This rebuilds its command tool with a longer limit; a tool passed to
// a session replaces the built-in one of the same name.
import { createKanbanBashExecutor } from "./cline-command-executor";
import { type AgentTool, createClineSdkBuiltinTools } from "./sdk-runtime-boundary";

export const CLINE_COMMAND_TIMEOUT_MS = 10 * 60_000;

export function createKanbanCommandTool(cwd: string, timeoutMs = CLINE_COMMAND_TIMEOUT_MS): AgentTool {
	const tool = createClineSdkBuiltinTools({
		cwd,
		enableReadFiles: false,
		enableSearch: false,
		enableBash: true,
		enableWebFetch: false,
		enableApplyPatch: false,
		enableEditor: false,
		enableSkills: false,
		enableAskQuestion: false,
		enableSubmitAndExit: false,
		bashTimeoutMs: timeoutMs,
		executors: { bash: createKanbanBashExecutor(timeoutMs) },
	}).find((candidate) => candidate.name === "run_commands");
	if (!tool) {
		throw new Error("The Cline SDK did not provide its command tool.");
	}
	return tool;
}

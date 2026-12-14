// Runs one planner or reviewer stage as a direct child process and returns its final answer.
// The prompt never goes through a shell command line: it is passed on stdin or in a temp file,
// which keeps long multi-line prompts intact on every platform (cmd.exe cannot carry newlines).

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeWorkflowStageAgentId } from "../core/api-contract";
import { buildWindowsCmdArgsArray, resolveWindowsComSpec, shouldUseWindowsCmdLaunch } from "../core/windows-cmd-launch";
import { isBinaryAvailableOnPath } from "../terminal/command-discovery";
import { readClaudeUserEffortLevel } from "./claude-stage-options";
import { buildStageAgentInvocation } from "./stage-agent-command";

export const DEFAULT_STAGE_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_CAPTURED_OUTPUT_CHARS = 2_000_000;
const STDERR_TAIL_CHARS = 2_000;

export interface RunStageAgentInput {
	agentId: RuntimeWorkflowStageAgentId;
	model: string;
	cwd: string;
	prompt: string;
	timeoutMs?: number;
}

export class StageAgentError extends Error {}

function appendCapped(current: string, chunk: string): string {
	const next = current + chunk;
	return next.length > MAX_CAPTURED_OUTPUT_CHARS ? next.slice(next.length - MAX_CAPTURED_OUTPUT_CHARS) : next;
}

function resolveLaunch(binary: string, args: string[]): { command: string; args: string[] } {
	if (!shouldUseWindowsCmdLaunch(binary)) {
		return { command: binary, args };
	}
	return { command: resolveWindowsComSpec(), args: buildWindowsCmdArgsArray(binary, args) };
}

export async function runStageAgent(input: RunStageAgentInput): Promise<string> {
	const tempDir = await mkdtemp(join(tmpdir(), "kanban-stage-"));
	const promptFilePath = join(tempDir, "prompt.md");
	const outputFilePath = join(tempDir, "output.md");
	try {
		await writeFile(promptFilePath, input.prompt, "utf8");
		const invocation = buildStageAgentInvocation({
			agentId: input.agentId,
			model: input.model,
			promptFilePath,
			outputFilePath,
			effort: input.agentId === "claude" ? await readClaudeUserEffortLevel() : null,
		});
		if (!isBinaryAvailableOnPath(invocation.binary)) {
			throw new StageAgentError(`"${invocation.binary}" is not installed or not on PATH.`);
		}
		const launch = resolveLaunch(invocation.binary, invocation.args);
		const timeoutMs = input.timeoutMs ?? DEFAULT_STAGE_TIMEOUT_MS;

		const { stdout, stderr, exitCode, timedOut } = await new Promise<{
			stdout: string;
			stderr: string;
			exitCode: number | null;
			timedOut: boolean;
		}>((resolve, reject) => {
			const child = spawn(launch.command, launch.args, {
				cwd: input.cwd,
				env: process.env,
				stdio: ["pipe", "pipe", "pipe"],
				windowsVerbatimArguments: launch.command !== invocation.binary,
			});
			let stdoutText = "";
			let stderrText = "";
			let didTimeOut = false;
			const timer = setTimeout(() => {
				didTimeOut = true;
				child.kill();
			}, timeoutMs);
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				stdoutText = appendCapped(stdoutText, chunk);
			});
			child.stderr.on("data", (chunk: string) => {
				stderrText = appendCapped(stderrText, chunk);
			});
			child.on("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				resolve({ stdout: stdoutText, stderr: stderrText, exitCode: code, timedOut: didTimeOut });
			});
			// A stage that never reads stdin must not fail on EPIPE.
			child.stdin.on("error", () => {});
			child.stdin.end(invocation.promptViaStdin ? input.prompt : "");
		});

		if (timedOut) {
			throw new StageAgentError(`Stage agent timed out after ${Math.round(timeoutMs / 60_000)} minutes.`);
		}
		if (exitCode !== 0) {
			const detail = stderr.trim().slice(-STDERR_TAIL_CHARS) || stdout.trim().slice(-STDERR_TAIL_CHARS);
			throw new StageAgentError(`Stage agent exited with code ${exitCode}.${detail ? `\n${detail}` : ""}`);
		}
		const output =
			invocation.outputSource === "file" ? await readFile(outputFilePath, "utf8").catch(() => "") : stdout;
		const trimmed = output.trim();
		if (!trimmed) {
			throw new StageAgentError("Stage agent finished without producing any output.");
		}
		return trimmed;
	} finally {
		await rm(tempDir, { recursive: true, force: true }).catch(() => {});
	}
}

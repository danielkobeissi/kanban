// The SDK's shell executor reports a failed command with its stderr only, so whatever the command
// printed on stdout (where test runners and check scripts put the reason) never reaches the agent.
// This one runs commands the same way and keeps both.
import { spawn } from "node:child_process";

import treeKill from "tree-kill";

import { type ClineSdkBashExecutor, getClineSdkShellCommand } from "./sdk-runtime-boundary";

const MAX_OUTPUT_LENGTH = 1_000_000;

/** Keeps the end of long output, which is where the outcome is. */
function appendCapped(output: string, chunk: string): string {
	const next = output + chunk;
	return next.length > MAX_OUTPUT_LENGTH ? next.slice(-MAX_OUTPUT_LENGTH) : next;
}

export function createKanbanBashExecutor(timeoutMs: number): ClineSdkBashExecutor {
	return (command, cwd, context) => {
		const { executable, args } =
			typeof command === "string"
				? getClineSdkShellCommand(command)
				: { executable: command.command, args: command.args ?? [] };

		return new Promise((resolve, reject) => {
			const child = spawn(executable, args, {
				cwd,
				stdio: ["ignore", "pipe", "pipe"],
				detached: process.platform !== "win32",
			});
			let stdout = "";
			let stderr = "";
			let settled = false;

			const settle = (finish: () => void) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				context.signal?.removeEventListener("abort", abort);
				finish();
			};
			const stop = (reason: string) => {
				if (child.pid) {
					treeKill(child.pid, "SIGKILL", () => {});
				}
				settle(() => reject(new Error(reason)));
			};
			const abort = () => stop("Command was aborted");
			const timer = setTimeout(() => stop(`Command timed out after ${timeoutMs}ms`), timeoutMs);
			context.signal?.addEventListener("abort", abort);

			child.stdout.on("data", (chunk: Buffer) => {
				stdout = appendCapped(stdout, chunk.toString());
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderr = appendCapped(stderr, chunk.toString());
			});
			child.on("error", (error) => {
				settle(() => reject(new Error(`Failed to execute command: ${error.message}`)));
			});
			child.on("close", (code) => {
				const output = stderr ? `${stdout}\n[stderr]\n${stderr}` : stdout;
				settle(() => {
					if (code === 0) {
						resolve(output);
					} else {
						reject(new Error(`Command exited with code ${code}\n${output}`));
					}
				});
			});
		});
	};
}

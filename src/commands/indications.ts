import type { Command } from "commander";

import { listProjectIndications } from "../indications/indications-store";
import { runWithIndicationSecrets } from "../indications/run-with-indication-secrets";
import { resolveProjectInputPath } from "../projects/project-path";
import { loadWorkspaceContext } from "../state/workspace-state";
import { KANBAN_HOOK_TASK_ID_ENV } from "../terminal/hook-runtime-context";
import { createRuntimeTrpcClient } from "./task";

interface ProjectOptions {
	project?: string;
	projectPath?: string;
}

function toErrorMessage(error: unknown): string {
	return error instanceof Error && error.message.trim() ? error.message : String(error);
}

async function resolveWorkspaceId(options: ProjectOptions): Promise<string> {
	if (options.project?.trim()) {
		return options.project.trim();
	}
	const cwd = options.projectPath ? resolveProjectInputPath(options.projectPath, process.cwd()) : process.cwd();
	return (await loadWorkspaceContext(cwd, { autoCreateIfMissing: false })).workspaceId;
}

export function registerIndicationsCommand(program: Command): void {
	const indications = program
		.command("indications")
		.alias("indication")
		.description("Read a project's indications and run commands with their secrets.");

	indications
		.command("list")
		.description("List the project's indications. Secret values are never shown.")
		.option("--project <id>", "Kanban project id.")
		.option("--project-path <path>", "Project path. Defaults to the current directory's project.")
		.action(async (options: ProjectOptions) => {
			try {
				const workspaceId = await resolveWorkspaceId(options);
				process.stdout.write(
					`${JSON.stringify({ ok: true, indications: await listProjectIndications(workspaceId) }, null, 2)}\n`,
				);
			} catch (error) {
				process.stdout.write(`${JSON.stringify({ ok: false, error: toErrorMessage(error) }, null, 2)}\n`);
				process.exitCode = 1;
			}
		});

	indications
		.command("exec")
		.description(
			"Run a command with an indication's secrets as environment variables. Their values are hidden in its output.",
		)
		.option("--project <id>", "Kanban project id.")
		.option("--project-path <path>", "Project path. Defaults to the current directory's project.")
		.option("--task-id <id>", "The task this command runs for, recorded in the audit log.")
		.argument("<indicationId>", "The indication whose secrets the command needs.")
		.argument("<command...>", "The command to run, after --.")
		.action(async (indicationId: string, command: string[], options: ProjectOptions & { taskId?: string }) => {
			try {
				const workspaceId = await resolveWorkspaceId(options);
				const taskId = options.taskId?.trim() || process.env[KANBAN_HOOK_TASK_ID_ENV]?.trim() || null;
				const runtime = createRuntimeTrpcClient(workspaceId);
				process.exitCode = await runWithIndicationSecrets({
					workspaceId,
					indicationId,
					taskId,
					command,
					requestApproval: async (description) => {
						process.stderr.write("Waiting for approval in Kanban...\n");
						return await runtime.workspace.requestIndicationApproval.mutate({
							indicationId,
							taskId,
							command: description.slice(0, 8_000),
						});
					},
					registerFingerprints: async (fingerprints) => {
						for (let start = 0; start < fingerprints.length; start += 200) {
							await runtime.runtime.registerSecretFingerprints.mutate({
								fingerprints: fingerprints.slice(start, start + 200),
							});
						}
					},
				});
			} catch (error) {
				process.stderr.write(`kanban indications exec: ${toErrorMessage(error)}\n`);
				process.exitCode = 1;
			}
		});
}

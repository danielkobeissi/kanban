// Runs one command with an indication's secrets as environment variables. The values exist only in
// that child process: file secrets are written to a private temporary folder deleted afterwards, and
// every value is replaced with [REDACTED:NAME] in the output the agent reads.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import type { RuntimeIndicationApprovalResult } from "../core/api-contract";
import {
	appendIndicationAuditEntry,
	type IndicationSecretValue,
	listProjectIndications,
	readIndicationSecretValues,
} from "./indications-store";
import { fingerprintSecret, type SecretFingerprint } from "./secret-fingerprints";
import { StreamingSecretRedactor } from "./secret-redactor";
import { getOrCreateSecretsKey } from "./secrets-key";
import { resolveLaunch } from "./vault-references";

export interface RunWithIndicationSecretsInput {
	workspaceId: string;
	indicationId: string;
	taskId: string | null;
	command: string[];
	stdout?: NodeJS.WritableStream;
	stderr?: NodeJS.WritableStream;
	env?: NodeJS.ProcessEnv;
	getKey?: () => Promise<Buffer>;
	resolveVault?: (reference: string) => Promise<string>;
	/**
	 * Asks the user, through the runtime, to allow the command. Needed when the indication asks for
	 * approval; without it such a command is refused.
	 */
	requestApproval?: (command: string) => Promise<RuntimeIndicationApprovalResult>;
	/** Tells the runtime what the values look like, so it can hide them anywhere else they show up. */
	registerFingerprints?: (fingerprints: SecretFingerprint[]) => Promise<void>;
}

/** The command as shown to the user for approval. */
export function describeCommandForApproval(command: string[]): string {
	return command.map((part) => (/^[\w@%+=:,./-]+$/u.test(part) ? part : JSON.stringify(part))).join(" ");
}

async function buildSecretEnvironment(
	secrets: IndicationSecretValue[],
): Promise<{ env: Record<string, string>; cleanup: () => Promise<void> }> {
	const env: Record<string, string> = {};
	const fileSecrets = secrets.filter((secret) => secret.kind === "file");
	const directory = fileSecrets.length > 0 ? await mkdtemp(join(tmpdir(), "kanban-secrets-")) : null;
	for (const secret of secrets) {
		if (secret.kind === "file" && directory) {
			const path = join(directory, secret.name.toLowerCase());
			// ssh refuses a key file others can read; the folder from mkdtemp is private too.
			const contents = secret.value.endsWith("\n") ? secret.value : `${secret.value}\n`;
			await writeFile(path, contents, { encoding: "utf8", mode: 0o600 });
			env[secret.name] = path;
		} else {
			env[secret.name] = secret.value;
		}
	}
	return {
		env,
		cleanup: async () => {
			if (directory) {
				await rm(directory, { recursive: true, force: true });
			}
		},
	};
}

function pipeRedacted(
	source: NodeJS.ReadableStream | null,
	target: NodeJS.WritableStream,
	secrets: IndicationSecretValue[],
): Promise<void> {
	return new Promise((resolve) => {
		if (!source) {
			resolve();
			return;
		}
		const redactor = new StreamingSecretRedactor(secrets);
		source.setEncoding("utf8");
		source.on("data", (chunk: string) => {
			const text = redactor.push(chunk);
			if (text) {
				target.write(text);
			}
		});
		source.on("end", () => {
			const rest = redactor.flush();
			if (rest) {
				target.write(rest);
			}
			resolve();
		});
		source.on("error", () => resolve());
	});
}

/** Returns the command's exit code (1 when it could not start). */
export async function runWithIndicationSecrets(input: RunWithIndicationSecretsInput): Promise<number> {
	const [program, ...args] = input.command;
	if (!program) {
		throw new Error("Give the command to run after --.");
	}
	const stdout = input.stdout ?? process.stdout;
	const stderr = input.stderr ?? process.stderr;
	const indication = (await listProjectIndications(input.workspaceId)).find(
		(candidate) => candidate.id === input.indicationId,
	);
	if (!indication) {
		throw new Error(`This project has no indication "${input.indicationId}".`);
	}
	let approval: "approved" | "denied" | undefined;
	if (indication.requireApproval && indication.secrets.length > 0) {
		if (!input.requestApproval) {
			throw new Error(`"${indication.title}" needs your approval for each use, and Kanban could not be asked.`);
		}
		const decision = await input.requestApproval(describeCommandForApproval(input.command));
		approval = decision.approved ? "approved" : "denied";
		if (!decision.approved) {
			await appendIndicationAuditEntry(input.workspaceId, {
				at: new Date().toISOString(),
				indicationId: input.indicationId,
				secretNames: indication.secrets.map((secret) => secret.name),
				taskId: input.taskId,
				program: basename(program),
				exitCode: null,
				approval,
			}).catch(() => undefined);
			throw new Error(decision.reason ?? "The command was not approved.");
		}
	}
	const secrets =
		indication.secrets.length > 0
			? (
					await readIndicationSecretValues(input.workspaceId, input.indicationId, {
						getKey: input.getKey ?? (() => getOrCreateSecretsKey()),
						resolveVault: input.resolveVault,
					})
				).secrets
			: [];
	if (input.registerFingerprints && secrets.length > 0) {
		// Best effort: the output of this command is redacted here either way.
		await input
			.registerFingerprints(secrets.flatMap((secret) => fingerprintSecret(secret.name, secret.value)))
			.catch(() => undefined);
	}
	const secretEnvironment = await buildSecretEnvironment(secrets);
	let exitCode: number | null = null;
	try {
		exitCode = await new Promise<number | null>((resolve) => {
			const launch = resolveLaunch(program, args);
			const child = spawn(launch.command, launch.args, {
				env: { ...(input.env ?? process.env), ...secretEnvironment.env },
				stdio: ["inherit", "pipe", "pipe"],
				windowsHide: true,
				windowsVerbatimArguments: launch.windowsVerbatimArguments,
			});
			const forwardSignal = (signal: NodeJS.Signals) => child.kill(signal);
			process.once("SIGINT", forwardSignal);
			process.once("SIGTERM", forwardSignal);
			const outputs = Promise.all([
				pipeRedacted(child.stdout, stdout, secrets),
				pipeRedacted(child.stderr, stderr, secrets),
			]);
			child.on("error", (error) => {
				stderr.write(`Could not start ${basename(program)}: ${error.message}\n`);
				process.removeListener("SIGINT", forwardSignal);
				process.removeListener("SIGTERM", forwardSignal);
				resolve(null);
			});
			child.on("close", (code) => {
				process.removeListener("SIGINT", forwardSignal);
				process.removeListener("SIGTERM", forwardSignal);
				void outputs.then(() => resolve(code));
			});
		});
	} finally {
		await secretEnvironment.cleanup();
		await appendIndicationAuditEntry(input.workspaceId, {
			at: new Date().toISOString(),
			indicationId: input.indicationId,
			secretNames: secrets.map((secret) => secret.name),
			taskId: input.taskId,
			program: basename(program),
			exitCode,
			...(approval ? { approval } : {}),
		}).catch(() => undefined);
	}
	return exitCode ?? 1;
}

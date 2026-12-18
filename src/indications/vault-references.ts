// Secrets kept in an external vault. Kanban stores only a reference such as
// azure-keyvault://my-vault/prod-ssh-password and reads the value through the vault's own CLI, signed
// in as the user, each time a command needs it. The value is never written to Kanban's files.
//
//   azure-keyvault://<vault>/<secret>[/<version>]       az keyvault secret show
//   op://<vault>/<item>/<field>                         1Password CLI: op read
//   vault://<path>#<field>                              HashiCorp Vault: vault kv get -field
//   aws-sm://<secret-id>[?region=<region>][#<json key>] AWS Secrets Manager: aws secretsmanager
import { execFile } from "node:child_process";

import { buildWindowsCmdArgsArray, resolveWindowsComSpec, shouldUseWindowsCmdLaunch } from "../core/windows-cmd-launch";

export type VaultProvider = "azure-keyvault" | "1password" | "hashicorp-vault" | "aws-secrets-manager";

export interface VaultCommand {
	provider: VaultProvider;
	binary: string;
	args: string[];
	/** For AWS, a key to read from a JSON secret. */
	jsonKey?: string;
}

export const VAULT_PROVIDER_LABELS: Record<VaultProvider, string> = {
	"azure-keyvault": "Azure Key Vault",
	"1password": "1Password",
	"hashicorp-vault": "HashiCorp Vault",
	"aws-secrets-manager": "AWS Secrets Manager",
};

const AZURE_PATTERN = /^azure-keyvault:\/\/([A-Za-z0-9-]{3,24})\/([A-Za-z0-9-]{1,127})(?:\/([A-Za-z0-9]{32}))?$/u;
// 1Password names may hold spaces; characters a shell or cmd.exe would act on are refused.
const ONE_PASSWORD_PATTERN = /^op:\/\/[^"'`$&|;<>^%!\r\n\\]+$/u;
const HASHICORP_PATTERN = /^vault:\/\/([A-Za-z0-9_./-]+)#([A-Za-z0-9_.-]+)$/u;
const AWS_PATTERN = /^aws-sm:\/\/([A-Za-z0-9/_+=.@:-]+)(?:\?region=([a-z0-9-]+))?(?:#([A-Za-z0-9_.-]+))?$/u;

/** Turns a reference into the CLI call that reads it, or throws when the reference is not valid. */
export function parseVaultReference(reference: string): VaultCommand {
	const ref = reference.trim();
	const azure = AZURE_PATTERN.exec(ref);
	if (azure) {
		const [, vault, name, version] = azure;
		return {
			provider: "azure-keyvault",
			binary: "az",
			args: [
				"keyvault",
				"secret",
				"show",
				"--vault-name",
				vault ?? "",
				"--name",
				name ?? "",
				...(version ? ["--version", version] : []),
				"--query",
				"value",
				"--output",
				"tsv",
			],
		};
	}
	if (ONE_PASSWORD_PATTERN.test(ref)) {
		return { provider: "1password", binary: "op", args: ["read", "--no-newline", ref] };
	}
	const hashicorp = HASHICORP_PATTERN.exec(ref);
	if (hashicorp) {
		const [, path, field] = hashicorp;
		return { provider: "hashicorp-vault", binary: "vault", args: ["kv", "get", `-field=${field}`, path ?? ""] };
	}
	const aws = AWS_PATTERN.exec(ref);
	if (aws) {
		const [, secretId, region, jsonKey] = aws;
		return {
			provider: "aws-secrets-manager",
			binary: "aws",
			args: [
				"secretsmanager",
				"get-secret-value",
				"--secret-id",
				secretId ?? "",
				...(region ? ["--region", region] : []),
				"--query",
				"SecretString",
				"--output",
				"text",
			],
			...(jsonKey ? { jsonKey } : {}),
		};
	}
	throw new Error(
		`"${ref}" is not a vault reference Kanban knows. Use azure-keyvault://vault/secret, op://vault/item/field, vault://path#field or aws-sm://secret-id.`,
	);
}

export type VaultCommandRunner = (binary: string, args: string[]) => Promise<string>;

/** Runs a CLI without a shell. On Windows, .cmd wrappers such as az.cmd go through cmd.exe, escaped. */
export function resolveLaunch(
	binary: string,
	args: string[],
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
	if (shouldUseWindowsCmdLaunch(binary)) {
		return {
			command: resolveWindowsComSpec(),
			args: buildWindowsCmdArgsArray(binary, args),
			windowsVerbatimArguments: true,
		};
	}
	return { command: binary, args, windowsVerbatimArguments: false };
}

/** cmd.exe's exit code for "is not recognized as an internal or external command". */
const WINDOWS_COMMAND_NOT_FOUND_EXIT_CODE = 9009;

export const runVaultCommand: VaultCommandRunner = (binary, args) =>
	new Promise((resolve, reject) => {
		const launch = resolveLaunch(binary, args);
		const child = execFile(
			launch.command,
			launch.args,
			{
				windowsHide: true,
				windowsVerbatimArguments: launch.windowsVerbatimArguments,
				timeout: 60_000,
				maxBuffer: 1024 * 1024,
			},
			(error, stdout, stderr) => {
				if (error) {
					// stderr says why (not signed in, no access); stdout could hold the value, so it is never shown.
					const reason = stderr.toString().trim().split(/\r?\n/u)[0]?.slice(0, 300);
					const code = (error as NodeJS.ErrnoException | { code?: unknown }).code;
					const missing =
						code === "ENOENT" ||
						code === WINDOWS_COMMAND_NOT_FOUND_EXIT_CODE ||
						/is not recognized as an internal or external command/iu.test(stderr.toString());
					reject(
						new Error(
							missing
								? `${binary} is not installed or not on PATH.`
								: `${binary} failed${reason ? `: ${reason}` : "."}`,
						),
					);
					return;
				}
				resolve(stdout.toString());
			},
		);
		// A CLI that prompts (for example to sign in) must fail instead of waiting for input.
		child.stdin?.end();
	});

/** Reads a secret from its vault. */
export async function resolveVaultReference(
	reference: string,
	run: VaultCommandRunner = runVaultCommand,
): Promise<string> {
	const command = parseVaultReference(reference);
	const output = (await run(command.binary, command.args)).replace(/\r?\n$/u, "");
	if (!command.jsonKey) {
		return output;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(output);
	} catch {
		throw new Error(`The AWS secret is not JSON, so it has no key "${command.jsonKey}".`);
	}
	const value =
		parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>)[command.jsonKey] : undefined;
	if (typeof value !== "string") {
		throw new Error(`The AWS secret has no text key "${command.jsonKey}".`);
	}
	return value;
}

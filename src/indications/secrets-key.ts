// The key that encrypts every project's secrets. It is created once, then kept by the operating
// system so the encrypted files alone are useless to anyone who copies them:
// - Windows: protected with DPAPI for the current user, stored as a file only that user can unlock.
// - macOS: a generic password in the login Keychain.
// - Linux: the Secret Service (`secret-tool`) when available.
// - Otherwise: a file readable only by the current user (0600), the weakest option.
// KANBAN_SECRETS_KEY (base64, 32 bytes) overrides all of them, for headless runs and tests.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { getRuntimeHomePath } from "../state/workspace-state";
import { generateSecretsKey, SECRETS_KEY_LENGTH } from "./secret-crypto";

export const KANBAN_SECRETS_KEY_ENV = "KANBAN_SECRETS_KEY";
const KEYCHAIN_SERVICE = "kanban-secrets";
const KEYCHAIN_ACCOUNT = "master-key";

export interface SecretsKeyStore {
	readonly name: string;
	load(): Promise<Buffer | null>;
	save(key: Buffer): Promise<void>;
}

export function getSecretsDirectoryPath(): string {
	return join(getRuntimeHomePath(), "secrets");
}

/** Runs a program with input on stdin, so key material never appears in a process list. */
class KeyStoreCommandError extends Error {
	constructor(
		command: string,
		readonly exitCode: number | null,
	) {
		// The error text can echo stdin on some platforms, so only the program name is kept.
		super(`${command} failed while handling the secrets key.`);
	}
}

function runWithInput(command: string, args: string[], input: string | null): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			command,
			args,
			{ windowsHide: true, maxBuffer: 1024 * 1024, timeout: 30_000 },
			(error, stdout) => {
				if (error) {
					const exitCode = typeof error.code === "number" ? error.code : null;
					reject(new KeyStoreCommandError(command, exitCode));
					return;
				}
				resolve(stdout.toString());
			},
		);
		child.stdin?.end(input ?? "");
	});
}

function decodeKey(encoded: string): Buffer | null {
	const key = Buffer.from(encoded.trim(), "base64");
	return key.length === SECRETS_KEY_LENGTH ? key : null;
}

function isMissingFileError(error: unknown): boolean {
	return error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function readOptionalFile(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (isMissingFileError(error)) {
			return null;
		}
		throw error;
	}
}

async function writePrivateFile(path: string, contents: string): Promise<void> {
	await mkdir(getSecretsDirectoryPath(), { recursive: true, mode: 0o700 });
	await writeFile(path, contents, { encoding: "utf8", mode: 0o600 });
}

const DPAPI_SCRIPT = (operation: "Protect" | "Unprotect") =>
	[
		"$ErrorActionPreference='Stop'",
		"Add-Type -AssemblyName System.Security",
		"$in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
		`$out=[Security.Cryptography.ProtectedData]::${operation}($in,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)`,
		"[Console]::Out.Write([Convert]::ToBase64String($out))",
	].join(";");

export function createWindowsDpapiKeyStore(
	path = join(getSecretsDirectoryPath(), "master-key.dpapi"),
): SecretsKeyStore {
	const runDpapi = (operation: "Protect" | "Unprotect", input: string) =>
		runWithInput(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", DPAPI_SCRIPT(operation)],
			input,
		);
	return {
		name: "Windows DPAPI",
		load: async () => {
			const protectedKey = await readOptionalFile(path);
			if (!protectedKey) {
				return null;
			}
			return decodeKey(await runDpapi("Unprotect", protectedKey));
		},
		save: async (key) => {
			await writePrivateFile(path, await runDpapi("Protect", key.toString("base64")));
		},
	};
}

export function createMacKeychainKeyStore(): SecretsKeyStore {
	return {
		name: "macOS Keychain",
		load: async () => {
			try {
				return decodeKey(
					await runWithInput(
						"security",
						["find-generic-password", "-a", KEYCHAIN_ACCOUNT, "-s", KEYCHAIN_SERVICE, "-w"],
						null,
					),
				);
			} catch (error) {
				// 44 is errSecItemNotFound: no key yet. Anything else (a locked keychain) is a real failure.
				if (error instanceof KeyStoreCommandError && error.exitCode === 44) {
					return null;
				}
				throw error;
			}
		},
		save: async (key) => {
			// `security -i` reads the command from stdin, keeping the key out of the process list.
			await runWithInput(
				"security",
				["-i"],
				`add-generic-password -U -a ${KEYCHAIN_ACCOUNT} -s ${KEYCHAIN_SERVICE} -w ${key.toString("base64")}\n`,
			);
		},
	};
}

export function createSecretServiceKeyStore(): SecretsKeyStore {
	return {
		name: "Secret Service",
		load: async () => {
			try {
				return decodeKey(
					await runWithInput(
						"secret-tool",
						["lookup", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT],
						null,
					),
				);
			} catch (error) {
				// secret-tool exits 1 with no output when nothing is stored; a missing program is not a key.
				if (error instanceof KeyStoreCommandError && error.exitCode === 1) {
					return null;
				}
				throw error;
			}
		},
		save: async (key) => {
			await runWithInput(
				"secret-tool",
				["store", "--label=Kanban secrets key", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT],
				key.toString("base64"),
			);
		},
	};
}

export function createFileKeyStore(path = join(getSecretsDirectoryPath(), "master-key")): SecretsKeyStore {
	return {
		name: "private file",
		load: async () => {
			const encoded = await readOptionalFile(path);
			return encoded ? decodeKey(encoded) : null;
		},
		save: async (key) => {
			await writePrivateFile(path, key.toString("base64"));
		},
	};
}

export function createEnvironmentKeyStore(env: NodeJS.ProcessEnv = process.env): SecretsKeyStore | null {
	const encoded = env[KANBAN_SECRETS_KEY_ENV]?.trim();
	if (!encoded) {
		return null;
	}
	const key = decodeKey(encoded);
	if (!key) {
		throw new Error(`${KANBAN_SECRETS_KEY_ENV} must be ${SECRETS_KEY_LENGTH} bytes, base64 encoded.`);
	}
	return {
		name: KANBAN_SECRETS_KEY_ENV,
		load: async () => key,
		save: async () => {
			throw new Error(`The secrets key comes from ${KANBAN_SECRETS_KEY_ENV} and cannot be replaced.`);
		},
	};
}

/** The key stores to try, best first. Only the first one that can save a key is written to. */
export function getDefaultSecretsKeyStores(platform: NodeJS.Platform = process.platform): SecretsKeyStore[] {
	const environmentStore = createEnvironmentKeyStore();
	if (environmentStore) {
		return [environmentStore];
	}
	if (platform === "win32") {
		return [createWindowsDpapiKeyStore()];
	}
	if (platform === "darwin") {
		return [createMacKeychainKeyStore(), createFileKeyStore()];
	}
	return [createSecretServiceKeyStore(), createFileKeyStore()];
}

function getKeyMarkerPath(): string {
	return join(getSecretsDirectoryPath(), "key-store");
}

/** Where the key was created, for example "Windows DPAPI", or null before the first secret is saved. */
export async function readSecretsKeyStoreName(markerPath: string = getKeyMarkerPath()): Promise<string | null> {
	return (await readOptionalFile(markerPath))?.trim() || null;
}

/**
 * Loads the key from the first store that has one, or creates it in the first store that accepts it.
 * Once a key was created, a marker file records where. If that key later cannot be read (a locked
 * keychain, a failing PowerShell), this throws instead of creating a new key, which would make every
 * saved secret unreadable.
 */
export async function getOrCreateSecretsKey(
	stores: SecretsKeyStore[] = getDefaultSecretsKeyStores(),
	markerPath: string | null = getKeyMarkerPath(),
): Promise<Buffer> {
	const failures: string[] = [];
	for (const store of stores) {
		try {
			const key = await store.load();
			if (key) {
				return key;
			}
		} catch {
			failures.push(store.name);
		}
	}
	const createdIn = markerPath ? (await readOptionalFile(markerPath))?.trim() : null;
	if (createdIn) {
		throw new Error(
			`The secrets key kept in ${createdIn} could not be read${failures.length > 0 ? ` (${failures.join(", ")} failed)` : ""}. Saved secrets stay encrypted until it can be read again.`,
		);
	}
	// No key was ever created, so a store that failed to read (for example a missing secret-tool)
	// holds nothing: skip it and create the key in the next one.
	const key = generateSecretsKey();
	for (const store of stores) {
		if (failures.includes(store.name)) {
			continue;
		}
		try {
			await store.save(key);
			const saved = await store.load();
			if (saved?.equals(key)) {
				if (markerPath) {
					await mkdir(dirname(markerPath), { recursive: true, mode: 0o700 });
					await writeFile(markerPath, store.name, { encoding: "utf8", mode: 0o600 });
				}
				return key;
			}
		} catch {
			// Try the next store.
		}
	}
	throw new Error("No place to keep the secrets key was available on this computer.");
}

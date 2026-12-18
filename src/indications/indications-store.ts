// A project's indications: instructions agents use in given scenarios, with optional secrets.
// They are kept in the project's Kanban state folder (~/.cline/kanban/workspaces/<id>/), never in
// the repository, so they cannot be committed. Secret values are encrypted with the key from
// secrets-key.ts and never leave this module in clear except to `kanban indications exec`.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type {
	RuntimeIndicationAudience,
	RuntimeIndicationRunRecord,
	RuntimeIndicationSecretKind,
	RuntimeProjectIndication,
	RuntimeProjectIndicationInput,
} from "../core/api-contract";
import {
	runtimeIndicationAudienceSchema,
	runtimeIndicationRunRecordSchema,
	runtimeIndicationScheduleSchema,
	runtimeIndicationSecretKindSchema,
} from "../core/api-contract";
import { lockedFileSystem } from "../fs/locked-file-system";
import { getWorkspaceDirectoryPath } from "../state/workspace-state";
import { decryptSecret, type EncryptedSecret, encryptedSecretSchema, encryptSecret } from "./secret-crypto";
import { parseVaultReference, resolveVaultReference } from "./vault-references";

const INDICATIONS_FILENAME = "indications.json";
const AUDIT_LOG_FILENAME = "indications-audit.log";

export const INDICATION_TEXT_MAX_LENGTH = 20_000;
export const INDICATION_SECRET_MAX_LENGTH = 64_000;
const INDICATION_TITLE_MAX_LENGTH = 120;

/** Secret names become environment variable names in `kanban indications exec`. */
const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/u;
/** Names a secret must not take over: the child process needs them, or they change how it runs. */
const RESERVED_SECRET_NAMES = new Set([
	"PATH",
	"PATHEXT",
	"HOME",
	"USERPROFILE",
	"SYSTEMROOT",
	"COMSPEC",
	"TEMP",
	"TMP",
	"TMPDIR",
	"SHELL",
	"NODE_OPTIONS",
	"LD_PRELOAD",
	"LD_LIBRARY_PATH",
	"DYLD_INSERT_LIBRARIES",
]);

// A secret holds either an encrypted value (local) or a vault reference (vault), never both.
const storedSecretSchema = z
	.object({
		name: z.string(),
		description: z.string(),
		kind: runtimeIndicationSecretKindSchema,
		value: encryptedSecretSchema.optional(),
		ref: z.string().optional(),
		updatedAt: z.number(),
	})
	.refine((secret) => (secret.value === undefined) !== (secret.ref === undefined), {
		message: "A secret needs exactly one of a value or a vault reference.",
	});
type StoredSecret = z.infer<typeof storedSecretSchema>;

const storedIndicationSchema = z.object({
	id: z.string(),
	title: z.string(),
	whenToUse: z.string(),
	instructions: z.string(),
	audience: runtimeIndicationAudienceSchema,
	requireApproval: z.boolean().default(false),
	secrets: z.array(storedSecretSchema),
	schedule: runtimeIndicationScheduleSchema.nullable().default(null),
	scheduleUpdatedAt: z.number().nullable().default(null),
	updatedAt: z.number(),
});
type StoredIndication = z.infer<typeof storedIndicationSchema>;

const indicationsFileSchema = z.object({
	version: z.literal(1),
	indications: z.array(storedIndicationSchema),
});
type IndicationsFile = z.infer<typeof indicationsFileSchema>;

export interface IndicationSecretValue {
	name: string;
	kind: RuntimeIndicationSecretKind;
	value: string;
}

export function getIndicationsPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), INDICATIONS_FILENAME);
}

export function getIndicationsAuditLogPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), AUDIT_LOG_FILENAME);
}

function secretAssociatedData(workspaceId: string, indicationId: string, secretName: string): string {
	return `kanban-indication-secret\u0000${workspaceId}\u0000${indicationId}\u0000${secretName}`;
}

function parseIndicationsFile(raw: string): IndicationsFile {
	return indicationsFileSchema.parse(JSON.parse(raw));
}

function emptyFile(): IndicationsFile {
	return { version: 1, indications: [] };
}

async function readIndicationsFile(workspaceId: string): Promise<IndicationsFile> {
	try {
		return parseIndicationsFile(await readFile(getIndicationsPath(workspaceId), "utf8"));
	} catch (error) {
		if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
			return emptyFile();
		}
		throw error;
	}
}

function readIndicationsFileSync(workspaceId: string): IndicationsFile {
	try {
		return parseIndicationsFile(readFileSync(getIndicationsPath(workspaceId), "utf8"));
	} catch {
		return emptyFile();
	}
}

function toPublicIndication(indication: StoredIndication): RuntimeProjectIndication {
	return {
		id: indication.id,
		title: indication.title,
		whenToUse: indication.whenToUse,
		instructions: indication.instructions,
		audience: { ...indication.audience },
		requireApproval: indication.requireApproval,
		secrets: indication.secrets.map((secret) => ({
			name: secret.name,
			description: secret.description,
			kind: secret.kind,
			source: secret.ref ? ("vault" as const) : ("local" as const),
			ref: secret.ref ?? null,
			updatedAt: secret.updatedAt,
		})),
		schedule: indication.schedule,
		scheduleUpdatedAt: indication.scheduleUpdatedAt,
		updatedAt: indication.updatedAt,
	};
}

/** The project's indications without any secret material: safe for the browser and for prompts. */
export async function listProjectIndications(workspaceId: string): Promise<RuntimeProjectIndication[]> {
	return (await readIndicationsFile(workspaceId)).indications.map(toPublicIndication);
}

/** Synchronous variant for agent launch code that builds its system prompt synchronously. */
export function listProjectIndicationsSync(workspaceId: string): RuntimeProjectIndication[] {
	return readIndicationsFileSync(workspaceId).indications.map(toPublicIndication);
}

function normalizeText(value: string, maxLength: number): string {
	return value.replace(/\r\n/gu, "\n").trim().slice(0, maxLength);
}

export function validateSecretName(name: string): string | null {
	if (!SECRET_NAME_PATTERN.test(name)) {
		return `Secret name "${name}" must use capital letters, digits and underscores, and not start with a digit.`;
	}
	if (RESERVED_SECRET_NAMES.has(name) || name.startsWith("KANBAN_")) {
		return `Secret name "${name}" is reserved.`;
	}
	return null;
}

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u;
const INLINE_CREDENTIAL_PATTERN =
	/\b(password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key)\b\s*[:=]\s*["']?[^\s"'$]{4,}/iu;

/**
 * Instructions are sent to agents and their model provider in clear, so a credential written in
 * them is not protected. A private key is refused; other credential-looking text gets a warning.
 */
export function findCredentialsInInstructions(text: string): { blocking: boolean; message: string } | null {
	if (PRIVATE_KEY_PATTERN.test(text)) {
		return { blocking: true, message: "contains a private key. Save it as a secret of kind file instead." };
	}
	if (INLINE_CREDENTIAL_PATTERN.test(text)) {
		return {
			blocking: false,
			message: "looks like it contains a password or token. Agents see instructions in clear: use a secret instead.",
		};
	}
	return null;
}

function createIndicationId(title: string, takenIds: Set<string>): string {
	const slug =
		title
			.toLowerCase()
			.replace(/[^a-z0-9]+/gu, "-")
			.replace(/^-+|-+$/gu, "")
			.slice(0, 32) || "indication";
	let id = slug;
	while (takenIds.has(id)) {
		id = `${slug}-${randomBytes(3).toString("hex")}`;
	}
	return id;
}

export interface SaveProjectIndicationsResult {
	indications: RuntimeProjectIndication[];
	warnings: string[];
}

/**
 * Replaces the project's indications. A secret given without a value keeps the value saved under
 * the same indication and name; `getKey` is only called when a new value has to be encrypted.
 */
export async function saveProjectIndications(
	workspaceId: string,
	inputs: RuntimeProjectIndicationInput[],
	getKey: () => Promise<Buffer>,
	now: number = Date.now(),
): Promise<SaveProjectIndicationsResult> {
	const current = await readIndicationsFile(workspaceId);
	const currentById = new Map(current.indications.map((indication) => [indication.id, indication]));
	const takenIds = new Set<string>();
	const warnings: string[] = [];
	let key: Buffer | null = null;
	const next: StoredIndication[] = [];

	for (const input of inputs) {
		const title = normalizeText(input.title, INDICATION_TITLE_MAX_LENGTH);
		if (!title) {
			throw new Error("Every indication needs a title.");
		}
		const existing = input.id ? currentById.get(input.id) : undefined;
		const id = existing?.id ?? createIndicationId(title, new Set([...takenIds, ...currentById.keys()]));
		if (takenIds.has(id)) {
			throw new Error(`Indication "${title}" is listed twice.`);
		}
		takenIds.add(id);

		const whenToUse = normalizeText(input.whenToUse, INDICATION_TEXT_MAX_LENGTH);
		const instructions = normalizeText(input.instructions, INDICATION_TEXT_MAX_LENGTH);
		const credentialFinding = findCredentialsInInstructions(`${whenToUse}\n${instructions}`);
		if (credentialFinding?.blocking) {
			throw new Error(`Indication "${title}" ${credentialFinding.message}`);
		}
		if (credentialFinding) {
			warnings.push(`Indication "${title}" ${credentialFinding.message}`);
		}

		const existingSecrets = new Map(existing?.secrets.map((secret) => [secret.name, secret]) ?? []);
		const secretNames = new Set<string>();
		const secrets: StoredSecret[] = [];
		for (const secretInput of input.secrets) {
			const name = secretInput.name.trim();
			const nameError = validateSecretName(name);
			if (nameError) {
				throw new Error(nameError);
			}
			if (secretNames.has(name)) {
				throw new Error(`Indication "${title}" has two secrets named ${name}.`);
			}
			secretNames.add(name);
			const description = normalizeText(secretInput.description, 500);
			const kind = secretInput.kind;
			const previous = existingSecrets.get(name);
			const ref = secretInput.ref?.trim();
			if (ref) {
				// Validates the reference; the value stays in the vault.
				parseVaultReference(ref);
				const unchanged = previous?.ref === ref;
				secrets.push({ name, description, kind, ref, updatedAt: unchanged ? previous.updatedAt : now });
				continue;
			}
			let value: EncryptedSecret;
			let updatedAt: number;
			if (secretInput.value !== undefined && secretInput.value.length > 0) {
				if (secretInput.value.length > INDICATION_SECRET_MAX_LENGTH) {
					throw new Error(`Secret ${name} is too long.`);
				}
				key ??= await getKey();
				value = encryptSecret(key, secretInput.value, secretAssociatedData(workspaceId, id, name));
				updatedAt = now;
			} else if (previous?.value) {
				value = previous.value;
				updatedAt = previous.updatedAt;
			} else {
				throw new Error(`Secret ${name} in "${title}" needs a value or a vault reference.`);
			}
			secrets.push({ name, description, kind, value, updatedAt });
		}

		const schedule = input.schedule
			? {
					...input.schedule,
					run: {
						...input.schedule.run,
						prompt: normalizeText(input.schedule.run.prompt, INDICATION_TEXT_MAX_LENGTH),
					},
				}
			: null;
		if (schedule?.enabled && !schedule.run.prompt) {
			throw new Error(`The schedule of "${title}" needs a prompt to run.`);
		}
		if (schedule) {
			const promptFinding = findCredentialsInInstructions(schedule.run.prompt);
			if (promptFinding?.blocking) {
				throw new Error(`The scheduled prompt of "${title}" ${promptFinding.message}`);
			}
			if (promptFinding) {
				warnings.push(`The scheduled prompt of "${title}" ${promptFinding.message}`);
			}
		}
		const scheduleChanged = JSON.stringify(existing?.schedule ?? null) !== JSON.stringify(schedule);
		const scheduleUpdatedAt = schedule ? (scheduleChanged ? now : (existing?.scheduleUpdatedAt ?? now)) : null;

		const changed =
			!existing ||
			scheduleChanged ||
			existing.title !== title ||
			existing.whenToUse !== whenToUse ||
			existing.instructions !== instructions ||
			existing.requireApproval !== input.requireApproval ||
			JSON.stringify(existing.audience) !== JSON.stringify(input.audience) ||
			JSON.stringify(existing.secrets) !== JSON.stringify(secrets);
		next.push({
			id,
			title,
			whenToUse,
			instructions,
			audience: { ...input.audience },
			requireApproval: input.requireApproval,
			secrets,
			schedule,
			scheduleUpdatedAt,
			updatedAt: changed ? now : existing.updatedAt,
		});
	}

	const path = getIndicationsPath(workspaceId);
	await mkdir(getWorkspaceDirectoryPath(workspaceId), { recursive: true });
	await lockedFileSystem.writeJsonFileAtomic(path, { version: 1, indications: next } satisfies IndicationsFile);
	// Only the owner may read the file. Windows ignores the mode; the profile folder's ACL applies there.
	await chmod(path, 0o600).catch(() => undefined);
	return { indications: next.map(toPublicIndication), warnings };
}

/** Whether `audience` lets an agent run commands with the indication's secrets. */
export function audienceCanUseSecrets(audience: RuntimeIndicationAudience): boolean {
	return audience.taskAgent || audience.kanbanAgent;
}

export interface SecretValueSources {
	/** Called only when a secret is stored locally. */
	getKey: () => Promise<Buffer>;
	resolveVault?: (reference: string) => Promise<string>;
}

async function readStoredSecretValue(
	workspaceId: string,
	indicationId: string,
	secret: StoredSecret,
	sources: SecretValueSources,
): Promise<string> {
	if (secret.ref) {
		try {
			return await (sources.resolveVault ?? resolveVaultReference)(secret.ref);
		} catch (error) {
			throw new Error(`Secret ${secret.name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (!secret.value) {
		throw new Error(`Secret ${secret.name} has no value.`);
	}
	return decryptSecret(
		await sources.getKey(),
		secret.value,
		secretAssociatedData(workspaceId, indicationId, secret.name),
	);
}

async function findStoredIndication(workspaceId: string, indicationId: string): Promise<StoredIndication> {
	const indication = (await readIndicationsFile(workspaceId)).indications.find(
		(candidate) => candidate.id === indicationId,
	);
	if (!indication) {
		throw new Error(`This project has no indication "${indicationId}".`);
	}
	return indication;
}

/** Reads an indication's secret values from Kanban's store or their vaults, for `kanban indications exec` only. */
export async function readIndicationSecretValues(
	workspaceId: string,
	indicationId: string,
	sources: SecretValueSources,
): Promise<{ indication: RuntimeProjectIndication; secrets: IndicationSecretValue[] }> {
	const indication = await findStoredIndication(workspaceId, indicationId);
	if (!audienceCanUseSecrets(indication.audience)) {
		throw new Error(`Indication "${indicationId}" does not allow agents to use its secrets.`);
	}
	// The key is read at most once, and only if a secret is stored locally.
	let key: Promise<Buffer> | null = null;
	const cachedSources: SecretValueSources = {
		...sources,
		getKey: () => {
			key ??= sources.getKey();
			return key;
		},
	};
	const secrets: IndicationSecretValue[] = [];
	for (const secret of indication.secrets) {
		secrets.push({
			name: secret.name,
			kind: secret.kind,
			value: await readStoredSecretValue(workspaceId, indication.id, secret, cachedSources),
		});
	}
	return { indication: toPublicIndication(indication), secrets };
}

/** Checks that a saved secret can be read (vault signed in, key available) without returning it. */
export async function checkIndicationSecret(
	workspaceId: string,
	indicationId: string,
	name: string,
	sources: SecretValueSources,
): Promise<void> {
	const indication = await findStoredIndication(workspaceId, indicationId);
	const secret = indication.secrets.find((candidate) => candidate.name === name);
	if (!secret) {
		throw new Error(`Indication "${indicationId}" has no saved secret ${name}. Save it first.`);
	}
	const value = await readStoredSecretValue(workspaceId, indication.id, secret, sources);
	if (!value) {
		throw new Error(`Secret ${name} is empty.`);
	}
}

export interface IndicationAuditEntry {
	at: string;
	indicationId: string;
	secretNames: string[];
	taskId: string | null;
	program: string;
	exitCode: number | null;
	/** Set when the indication asks for approval: whether the user allowed this run. */
	approval?: "approved" | "denied";
}

/** Records a use of an indication's secrets. Values and full command lines are never written. */
export async function appendIndicationAuditEntry(workspaceId: string, entry: IndicationAuditEntry): Promise<void> {
	const path = getIndicationsAuditLogPath(workspaceId);
	await mkdir(getWorkspaceDirectoryPath(workspaceId), { recursive: true });
	await appendFile(path, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
}

const RUNS_FILENAME = "indication-runs.jsonl";
/** Only the latest runs are kept, so the file stays small. */
const MAX_KEPT_RUNS = 500;

export function getIndicationRunsPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), RUNS_FILENAME);
}

/** The project's runs, oldest first. Lines that do not parse are skipped. */
export async function readIndicationRuns(workspaceId: string): Promise<RuntimeIndicationRunRecord[]> {
	let raw: string;
	try {
		raw = await readFile(getIndicationRunsPath(workspaceId), "utf8");
	} catch (error) {
		if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
			return [];
		}
		throw error;
	}
	const runs: RuntimeIndicationRunRecord[] = [];
	for (const line of raw.split("\n")) {
		if (!line.trim()) {
			continue;
		}
		try {
			const parsed = runtimeIndicationRunRecordSchema.safeParse(JSON.parse(line));
			if (parsed.success) {
				runs.push(parsed.data);
			}
		} catch {
			// A torn last line from a crash; the next write rewrites the file.
		}
	}
	return runs;
}

export async function appendIndicationRun(workspaceId: string, run: RuntimeIndicationRunRecord): Promise<void> {
	const runs = [...(await readIndicationRuns(workspaceId)), run].slice(-MAX_KEPT_RUNS);
	await mkdir(getWorkspaceDirectoryPath(workspaceId), { recursive: true });
	await lockedFileSystem.writeTextFileAtomic(
		getIndicationRunsPath(workspaceId),
		`${runs.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
	);
}

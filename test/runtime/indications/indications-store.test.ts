import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeProjectIndicationInput } from "../../../src/core/api-contract";

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("../../../src/state/workspace-state", () => ({
	getWorkspaceDirectoryPath: (workspaceId: string) => `${state.root}/${workspaceId}`,
}));

import {
	checkIndicationSecret,
	findCredentialsInInstructions,
	getIndicationsPath,
	listProjectIndications,
	readIndicationSecretValues,
	saveProjectIndications,
} from "../../../src/indications/indications-store";
import { generateSecretsKey } from "../../../src/indications/secret-crypto";

const audience = { taskAgent: true, kanbanAgent: false, planner: true, reviewer: false };

function indication(overrides: Partial<RuntimeProjectIndicationInput> = {}): RuntimeProjectIndicationInput {
	return {
		title: "Production server",
		whenToUse: "Deploying or debugging production",
		instructions: "Connect with ssh as deploy@prod.example.test.",
		audience,
		requireApproval: false,
		secrets: [{ name: "PROD_SSH_PASSWORD", description: "deploy user", kind: "text", value: "pa55-w0rd-xyz" }],
		schedule: null,
		...overrides,
	};
}

describe("project indications store", () => {
	const key = generateSecretsKey();
	const getKey = vi.fn(async () => key);

	beforeEach(async () => {
		state.root = await mkdtemp(join(tmpdir(), "kanban-indications-"));
		getKey.mockClear();
	});

	afterEach(async () => {
		await rm(state.root, { recursive: true, force: true });
	});

	it("encrypts secret values and never returns them", async () => {
		const saved = await saveProjectIndications("ws1", [indication()], getKey, 1000);
		expect(saved.indications[0]?.id).toBe("production-server");
		expect(JSON.stringify(saved)).not.toContain("pa55-w0rd-xyz");
		expect(await readFile(getIndicationsPath("ws1"), "utf8")).not.toContain("pa55-w0rd-xyz");
		expect(JSON.stringify(await listProjectIndications("ws1"))).not.toContain("pa55-w0rd-xyz");

		const { secrets } = await readIndicationSecretValues("ws1", "production-server", { getKey: async () => key });
		expect(secrets).toEqual([{ name: "PROD_SSH_PASSWORD", kind: "text", value: "pa55-w0rd-xyz" }]);
	});

	it("keeps a saved value when the secret is sent again without one", async () => {
		await saveProjectIndications("ws1", [indication()], getKey, 1000);
		getKey.mockClear();
		await saveProjectIndications(
			"ws1",
			[
				indication({
					id: "production-server",
					secrets: [{ name: "PROD_SSH_PASSWORD", description: "", kind: "text" }],
				}),
			],
			getKey,
			2000,
		);
		expect(getKey).not.toHaveBeenCalled();
		const { secrets } = await readIndicationSecretValues("ws1", "production-server", { getKey: async () => key });
		expect(secrets[0]?.value).toBe("pa55-w0rd-xyz");
	});

	it("deletes secrets and indications left out of the list", async () => {
		await saveProjectIndications("ws1", [indication()], getKey, 1000);
		await saveProjectIndications("ws1", [indication({ id: "production-server", secrets: [] })], getKey, 2000);
		expect((await listProjectIndications("ws1"))[0]?.secrets).toEqual([]);
		await saveProjectIndications("ws1", [], getKey, 3000);
		expect(await listProjectIndications("ws1")).toEqual([]);
	});

	it("refuses a new secret without a value, bad names and reserved names", async () => {
		await expect(
			saveProjectIndications(
				"ws1",
				[indication({ secrets: [{ name: "NEW", description: "", kind: "text" }] })],
				getKey,
			),
		).rejects.toThrow(/needs a value/u);
		await expect(
			saveProjectIndications(
				"ws1",
				[indication({ secrets: [{ name: "bad-name", description: "", kind: "text", value: "x" }] })],
				getKey,
			),
		).rejects.toThrow(/capital letters/u);
		await expect(
			saveProjectIndications(
				"ws1",
				[indication({ secrets: [{ name: "PATH", description: "", kind: "text", value: "x" }] })],
				getKey,
			),
		).rejects.toThrow(/reserved/u);
	});

	it("refuses a private key in instructions and warns about inline passwords", async () => {
		await expect(
			saveProjectIndications(
				"ws1",
				[indication({ instructions: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc" })],
				getKey,
			),
		).rejects.toThrow(/private key/u);
		const saved = await saveProjectIndications("ws1", [indication({ instructions: "password: hunter22" })], getKey);
		expect(saved.warnings).toHaveLength(1);
		expect(findCredentialsInInstructions("Use the PROD_SSH_PASSWORD secret.")).toBeNull();
	});

	it("does not let agents use secrets of an indication only the planner or reviewer sees", async () => {
		await saveProjectIndications(
			"ws1",
			[indication({ audience: { taskAgent: false, kanbanAgent: false, planner: true, reviewer: true } })],
			getKey,
		);
		await expect(readIndicationSecretValues("ws1", "production-server", { getKey: async () => key })).rejects.toThrow(
			/does not allow/u,
		);
	});

	it("records when the schedule changes", async () => {
		const schedule = {
			enabled: true,
			cadence: { kind: "interval" as const, everyMinutes: 60 },
			run: {
				prompt: "Check prod health",
				agentId: null,
				baseRef: "",
				autoReviewEnabled: false,
				autoReviewMode: "commit" as const,
			},
		};
		await saveProjectIndications("ws1", [indication({ schedule })], getKey, 1000);
		await saveProjectIndications(
			"ws1",
			[
				indication({
					id: "production-server",
					schedule,
					secrets: [{ name: "PROD_SSH_PASSWORD", description: "", kind: "text" }],
				}),
			],
			getKey,
			2000,
		);
		expect((await listProjectIndications("ws1"))[0]?.scheduleUpdatedAt).toBe(1000);
		await expect(
			saveProjectIndications(
				"ws1",
				[indication({ schedule: { ...schedule, run: { ...schedule.run, prompt: " " } } })],
				getKey,
			),
		).rejects.toThrow(/needs a prompt/u);
	});
});

describe("vault-backed secrets", () => {
	const key = generateSecretsKey();

	beforeEach(async () => {
		state.root = await mkdtemp(join(tmpdir(), "kanban-indications-vault-"));
	});

	afterEach(async () => {
		await rm(state.root, { recursive: true, force: true });
	});

	it("stores only the reference and reads the value from the vault when used", async () => {
		const getKey = vi.fn(async () => key);
		const saved = await saveProjectIndications(
			"ws1",
			[
				indication({
					secrets: [
						{
							name: "PROD_SSH_PASSWORD",
							description: "",
							kind: "text",
							ref: "azure-keyvault://prod-vault/ssh-password",
						},
					],
				}),
			],
			getKey,
		);
		expect(getKey).not.toHaveBeenCalled();
		expect(saved.indications[0]?.secrets[0]).toMatchObject({
			source: "vault",
			ref: "azure-keyvault://prod-vault/ssh-password",
		});

		const resolveVault = vi.fn(async () => "from-the-vault");
		const { secrets } = await readIndicationSecretValues("ws1", "production-server", { getKey, resolveVault });
		expect(resolveVault).toHaveBeenCalledWith("azure-keyvault://prod-vault/ssh-password");
		expect(getKey).not.toHaveBeenCalled();
		expect(secrets[0]?.value).toBe("from-the-vault");
		expect(await readFile(getIndicationsPath("ws1"), "utf8")).not.toContain("from-the-vault");
	});

	it("refuses a reference Kanban cannot read", async () => {
		await expect(
			saveProjectIndications(
				"ws1",
				[
					indication({
						secrets: [{ name: "X_SECRET", description: "", kind: "text", ref: "https://example.test" }],
					}),
				],
				async () => key,
			),
		).rejects.toThrow(/not a vault reference/u);
	});

	it("checks a secret without returning it, naming the secret when the vault fails", async () => {
		await saveProjectIndications(
			"ws1",
			[
				indication({
					secrets: [{ name: "PROD_SSH_PASSWORD", description: "", kind: "text", ref: "op://Prod/ssh/password" }],
				}),
			],
			async () => key,
		);
		await expect(
			checkIndicationSecret("ws1", "production-server", "PROD_SSH_PASSWORD", {
				getKey: async () => key,
				resolveVault: async () => "ok-value",
			}),
		).resolves.toBeUndefined();
		await expect(
			checkIndicationSecret("ws1", "production-server", "PROD_SSH_PASSWORD", {
				getKey: async () => key,
				resolveVault: async () => {
					throw new Error("op failed: not signed in");
				},
			}),
		).rejects.toThrow("Secret PROD_SSH_PASSWORD: op failed: not signed in");
	});
});

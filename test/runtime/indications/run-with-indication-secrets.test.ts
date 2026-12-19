import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("../../../src/state/workspace-state", () => ({
	getWorkspaceDirectoryPath: (workspaceId: string) => `${state.root}/${workspaceId}`,
}));

import { getIndicationsAuditLogPath, saveProjectIndications } from "../../../src/indications/indications-store";
import { runWithIndicationSecrets } from "../../../src/indications/run-with-indication-secrets";
import { generateSecretsKey } from "../../../src/indications/secret-crypto";
import type { SecretFingerprint } from "../../../src/indications/secret-fingerprints";

function collect(stream: PassThrough): () => string {
	let text = "";
	stream.on("data", (chunk: Buffer) => {
		text += chunk.toString();
	});
	return () => text;
}

describe("runWithIndicationSecrets", () => {
	const key = generateSecretsKey();

	beforeEach(async () => {
		state.root = await mkdtemp(join(tmpdir(), "kanban-indications-exec-"));
		await saveProjectIndications(
			"ws1",
			[
				{
					title: "Prod",
					whenToUse: "",
					instructions: "",
					audience: { taskAgent: true, kanbanAgent: false, planner: false, reviewer: false },
					requireApproval: false,
					secrets: [
						{ name: "PROD_PASSWORD", description: "", kind: "text", value: "very-secret-value" },
						{ name: "PROD_KEY", description: "", kind: "file", value: "KEY-FILE-CONTENTS-0123456789" },
					],
					schedule: null,
				},
			],
			async () => key,
		);
	});

	afterEach(async () => {
		await rm(state.root, { recursive: true, force: true });
	});

	it("gives the command the secrets and hides them in its output", async () => {
		const stdout = new PassThrough();
		const read = collect(stdout);
		const exitCode = await runWithIndicationSecrets({
			workspaceId: "ws1",
			indicationId: "prod",
			taskId: "task-1",
			command: [
				process.execPath,
				"-e",
				"const fs=require('fs');console.log(process.env.PROD_PASSWORD);console.log(fs.readFileSync(process.env.PROD_KEY,'utf8').trim());console.log('KEYPATH='+process.env.PROD_KEY);process.exit(3)",
			],
			stdout,
			stderr: new PassThrough(),
			getKey: async () => key,
		});
		expect(exitCode).toBe(3);
		const output = read();
		expect(output).toContain("[REDACTED:PROD_PASSWORD]");
		expect(output).toContain("[REDACTED:PROD_KEY]");
		expect(output).not.toContain("very-secret-value");
		expect(output).not.toContain("KEY-FILE-CONTENTS");
		const keyPath = /KEYPATH=(.+)/u.exec(output)?.[1]?.trim() ?? "";
		expect(keyPath).not.toBe("");
		expect(existsSync(keyPath)).toBe(false);

		const audit = await readFile(getIndicationsAuditLogPath("ws1"), "utf8");
		expect(audit).not.toContain("very-secret-value");
		expect(JSON.parse(audit.trim())).toMatchObject({
			indicationId: "prod",
			secretNames: ["PROD_PASSWORD", "PROD_KEY"],
			taskId: "task-1",
			exitCode: 3,
		});
	});

	it("fails for an unknown indication", async () => {
		await expect(
			runWithIndicationSecrets({ workspaceId: "ws1", indicationId: "nope", taskId: null, command: ["node"] }),
		).rejects.toThrow(/no indication/u);
	});
	describe("when each use needs approval", () => {
		beforeEach(async () => {
			await saveProjectIndications(
				"ws1",
				[
					{
						id: "prod",
						title: "Prod",
						whenToUse: "",
						instructions: "",
						audience: { taskAgent: true, kanbanAgent: false, planner: false, reviewer: false },
						requireApproval: true,
						secrets: [{ name: "PROD_PASSWORD", description: "", kind: "text" }],
						schedule: null,
					},
				],
				async () => key,
			);
		});

		it("does not read secrets or run the command when the user denies it", async () => {
			const getKey = vi.fn(async () => key);
			const requestApproval = vi.fn(async () => ({ approved: false, reason: "The user denied this command." }));
			await expect(
				runWithIndicationSecrets({
					workspaceId: "ws1",
					indicationId: "prod",
					taskId: "task-1",
					command: [process.execPath, "-e", "require('fs').writeFileSync('ran','x')"],
					stdout: new PassThrough(),
					stderr: new PassThrough(),
					getKey,
					requestApproval,
				}),
			).rejects.toThrow("The user denied this command.");
			expect(requestApproval).toHaveBeenCalledWith(expect.stringContaining("-e"));
			expect(getKey).not.toHaveBeenCalled();
			const audit = await readFile(getIndicationsAuditLogPath("ws1"), "utf8");
			expect(JSON.parse(audit.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
				approval: "denied",
				exitCode: null,
			});
		});

		it("refuses when Kanban cannot be asked", async () => {
			await expect(
				runWithIndicationSecrets({
					workspaceId: "ws1",
					indicationId: "prod",
					taskId: null,
					command: [process.execPath, "-e", "0"],
					stdout: new PassThrough(),
					stderr: new PassThrough(),
					getKey: async () => key,
				}),
			).rejects.toThrow("needs your approval");
		});

		it("runs once approved and tells the runtime the values' fingerprints", async () => {
			const registerFingerprints = vi.fn(async (_fingerprints: SecretFingerprint[]) => undefined);
			const exitCode = await runWithIndicationSecrets({
				workspaceId: "ws1",
				indicationId: "prod",
				taskId: null,
				command: [process.execPath, "-e", "process.exit(process.env.PROD_PASSWORD ? 0 : 5)"],
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				getKey: async () => key,
				requestApproval: async () => ({ approved: true, reason: null }),
				registerFingerprints,
			});
			expect(exitCode).toBe(0);
			const fingerprints = registerFingerprints.mock.calls[0]?.[0] ?? [];
			expect(fingerprints.length).toBeGreaterThan(0);
			expect(JSON.stringify(fingerprints)).not.toContain("very-secret-value");
		});
	});
});

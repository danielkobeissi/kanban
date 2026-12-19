import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { parseVaultReference, resolveVaultReference, runVaultCommand } from "../../../src/indications/vault-references";

describe("parseVaultReference", () => {
	it("reads Azure Key Vault references", () => {
		expect(parseVaultReference("azure-keyvault://prod-vault/ssh-password")).toEqual({
			provider: "azure-keyvault",
			binary: "az",
			args: [
				"keyvault",
				"secret",
				"show",
				"--vault-name",
				"prod-vault",
				"--name",
				"ssh-password",
				"--query",
				"value",
				"--output",
				"tsv",
			],
		});
	});

	it("reads 1Password, HashiCorp Vault and AWS references", () => {
		expect(parseVaultReference("op://Prod Servers/web 1/password").args).toEqual([
			"read",
			"--no-newline",
			"op://Prod Servers/web 1/password",
		]);
		expect(parseVaultReference("vault://secret/prod/ssh#password").args).toEqual([
			"kv",
			"get",
			"-field=password",
			"secret/prod/ssh",
		]);
		expect(parseVaultReference("aws-sm://prod/ssh?region=eu-west-1#password")).toMatchObject({
			binary: "aws",
			jsonKey: "password",
		});
	});

	it("refuses unknown references and shell characters", () => {
		expect(() => parseVaultReference("https://vault.example.test/x")).toThrow(/not a vault reference/u);
		expect(() => parseVaultReference("op://vault/item/field & calc")).toThrow(/not a vault reference/u);
		expect(() => parseVaultReference("azure-keyvault://v/name;rm")).toThrow(/not a vault reference/u);
	});
});

describe("resolveVaultReference", () => {
	it("returns the CLI output without its trailing newline", async () => {
		const run = vi.fn(async () => "s3cret\r\n");
		await expect(resolveVaultReference("azure-keyvault://prod-vault/ssh-password", run)).resolves.toBe("s3cret");
		expect(run).toHaveBeenCalledWith("az", expect.arrayContaining(["--vault-name", "prod-vault"]));
	});

	it("reads one key of a JSON AWS secret", async () => {
		const run = async () => '{"password":"p4ss","user":"deploy"}\n';
		await expect(resolveVaultReference("aws-sm://prod/ssh#password", run)).resolves.toBe("p4ss");
		await expect(resolveVaultReference("aws-sm://prod/ssh#missing", run)).rejects.toThrow(/no text key/u);
	});
});

describe("runVaultCommand", () => {
	it("says when the vault CLI is not installed", async () => {
		await expect(runVaultCommand("kanban-no-such-vault-cli", ["read"])).rejects.toThrow(
			/not installed or not on PATH/u,
		);
	});

	it.runIf(process.platform === "win32")("runs a .cmd wrapper such as az.cmd with its arguments intact", async () => {
		const directory = await mkdtemp(join(tmpdir(), "kanban-vault-cmd-"));
		try {
			const script = join(directory, "fake-vault.cmd");
			await writeFile(script, "@echo off\r\necho %~1\r\n");
			await expect(runVaultCommand(script, ["Prod Servers/web 1/password"])).resolves.toBe(
				"Prod Servers/web 1/password\r\n",
			);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});

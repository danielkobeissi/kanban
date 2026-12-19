import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateSecretsKey } from "../../../src/indications/secret-crypto";
import {
	createEnvironmentKeyStore,
	createFileKeyStore,
	getOrCreateSecretsKey,
	type SecretsKeyStore,
} from "../../../src/indications/secrets-key";

function failingStore(name: string): SecretsKeyStore {
	return {
		name,
		load: async () => {
			throw new Error("locked");
		},
		save: async () => {
			throw new Error("locked");
		},
	};
}

describe("getOrCreateSecretsKey", () => {
	let directory: string;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "kanban-secrets-key-"));
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("creates the key once and loads the same key afterwards", async () => {
		const store = createFileKeyStore(join(directory, "master-key"));
		const marker = join(directory, "marker");
		const first = await getOrCreateSecretsKey([store], marker);
		const second = await getOrCreateSecretsKey([store], marker);
		expect(second.equals(first)).toBe(true);
	});

	it("skips a store that fails before any key exists", async () => {
		const fileStore = createFileKeyStore(join(directory, "master-key"));
		const key = await getOrCreateSecretsKey([failingStore("keychain"), fileStore], join(directory, "marker"));
		expect((await fileStore.load())?.equals(key)).toBe(true);
	});

	it("never replaces a key that exists but cannot be read", async () => {
		const marker = join(directory, "marker");
		await getOrCreateSecretsKey([createFileKeyStore(join(directory, "master-key"))], marker);
		await expect(getOrCreateSecretsKey([failingStore("keychain")], marker)).rejects.toThrow(/could not be read/u);
	});

	it("uses KANBAN_SECRETS_KEY when it is set", async () => {
		const key = generateSecretsKey();
		const store = createEnvironmentKeyStore({ KANBAN_SECRETS_KEY: key.toString("base64") });
		expect(store).not.toBeNull();
		expect((await getOrCreateSecretsKey(store ? [store] : [], null)).equals(key)).toBe(true);
		expect(() => createEnvironmentKeyStore({ KANBAN_SECRETS_KEY: "short" })).toThrow(/32 bytes/u);
	});
});

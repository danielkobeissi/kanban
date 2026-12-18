import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createWindowsDpapiKeyStore, getOrCreateSecretsKey } from "../../../src/indications/secrets-key";

it.runIf(process.platform === "win32")(
	"keeps the secrets key with Windows DPAPI",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "kanban-dpapi-"));
		try {
			const store = createWindowsDpapiKeyStore(join(dir, "master-key.dpapi"));
			const key = await getOrCreateSecretsKey([store], join(dir, "marker"));
			const again = await getOrCreateSecretsKey([store], join(dir, "marker"));
			expect(again.equals(key)).toBe(true);
			expect(await readFile(join(dir, "master-key.dpapi"), "utf8")).not.toContain(key.toString("base64"));
			expect(await readFile(join(dir, "marker"), "utf8")).toBe("Windows DPAPI");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
	60_000,
);

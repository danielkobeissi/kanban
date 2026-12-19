import { describe, expect, it } from "vitest";

import { decryptSecret, encryptSecret, generateSecretsKey } from "../../../src/indications/secret-crypto";

describe("secret crypto", () => {
	it("round-trips a value and never stores it in clear", () => {
		const key = generateSecretsKey();
		const encrypted = encryptSecret(key, "hunter2-prod", "ws\0ind\0PASSWORD");
		expect(JSON.stringify(encrypted)).not.toContain("hunter2-prod");
		expect(decryptSecret(key, encrypted, "ws\0ind\0PASSWORD")).toBe("hunter2-prod");
	});

	it("refuses a value moved to another secret slot", () => {
		const key = generateSecretsKey();
		const encrypted = encryptSecret(key, "hunter2-prod", "ws\0ind\0PASSWORD");
		expect(() => decryptSecret(key, encrypted, "ws\0ind\0OTHER")).toThrow(/could not be decrypted/u);
	});

	it("refuses another key and changed data", () => {
		const key = generateSecretsKey();
		const encrypted = encryptSecret(key, "hunter2-prod", "aad");
		expect(() => decryptSecret(generateSecretsKey(), encrypted, "aad")).toThrow(/could not be decrypted/u);
		const tampered = { ...encrypted, data: Buffer.from("tampered").toString("base64") };
		expect(() => decryptSecret(key, tampered, "aad")).toThrow(/could not be decrypted/u);
	});
});

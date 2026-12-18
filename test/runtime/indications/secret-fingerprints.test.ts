import { describe, expect, it } from "vitest";

import { fingerprintSecret, SecretFingerprintSet } from "../../../src/indications/secret-fingerprints";

function setOf(secrets: Record<string, string>): SecretFingerprintSet {
	const set = new SecretFingerprintSet();
	for (const [name, value] of Object.entries(secrets)) {
		for (const fingerprint of fingerprintSecret(name, value)) {
			set.add(fingerprint);
		}
	}
	return set;
}

describe("secret fingerprints", () => {
	it("keeps no part of the value", () => {
		const fingerprints = fingerprintSecret("DB_PASSWORD", "correct-horse-battery");
		expect(JSON.stringify(fingerprints)).not.toContain("correct-horse");
		expect(fingerprints[0]).toMatchObject({ name: "DB_PASSWORD", length: 21 });
	});

	it("hides every occurrence of a value", () => {
		const set = setOf({ DB_PASSWORD: "correct-horse-battery" });
		expect(set.redactText("pw=correct-horse-battery; again correct-horse-battery.")).toBe(
			"pw=[REDACTED:DB_PASSWORD]; again [REDACTED:DB_PASSWORD].",
		);
	});

	it("returns text without a secret unchanged, and the same buffer", () => {
		const set = setOf({ DB_PASSWORD: "correct-horse-battery" });
		const buffer = Buffer.from("nothing to hide here, correct-horse-batter");
		expect(set.redactBuffer(buffer)).toBe(buffer);
		expect(set.redactText("short")).toBe("short");
	});

	it("hides a whole multi-line key, or a single line of it", () => {
		const key = [
			"-----BEGIN OPENSSH PRIVATE KEY-----",
			"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ",
			"AAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACB0",
			"-----END OPENSSH PRIVATE KEY-----",
		].join("\n");
		const set = setOf({ SSH_KEY: key });
		expect(set.redactText(`key:\n${key}\nend`)).toBe("key:\n[REDACTED:SSH_KEY]\nend");
		expect(set.redactText("cat: AAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACB0")).toBe("cat: [REDACTED:SSH_KEY]");
	});

	it("handles values next to multi-byte characters", () => {
		const set = setOf({ TOKEN: "tök€n-🔑-value" });
		expect(set.redactText("é tök€n-🔑-value é")).toBe("é [REDACTED:TOKEN] é");
	});
});

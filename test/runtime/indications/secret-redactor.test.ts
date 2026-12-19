import { describe, expect, it } from "vitest";

import { redactSecrets, StreamingSecretRedactor } from "../../../src/indications/secret-redactor";

const secrets = [{ name: "PROD_PASSWORD", value: "s3cr3t-value" }];

describe("redactSecrets", () => {
	it("replaces every occurrence with the secret's name", () => {
		expect(redactSecrets("login s3cr3t-value then s3cr3t-value", secrets)).toBe(
			"login [REDACTED:PROD_PASSWORD] then [REDACTED:PROD_PASSWORD]",
		);
	});

	it("leaves very short values alone", () => {
		expect(redactSecrets("a b c", [{ name: "X", value: "b" }])).toBe("a b c");
	});

	it("redacts the lines of a multi-line key on their own", () => {
		const key = "-----BEGIN KEY-----\nAAAAB3NzaC1yc2EAAAADAQABAAABAQ\n-----END KEY-----";
		expect(redactSecrets("line AAAAB3NzaC1yc2EAAAADAQABAAABAQ", [{ name: "SSH_KEY", value: key }])).toBe(
			"line [REDACTED:SSH_KEY]",
		);
	});
});

describe("StreamingSecretRedactor", () => {
	it("redacts a value split across chunks", () => {
		const redactor = new StreamingSecretRedactor(secrets);
		const output =
			["pass=s3cr", "3t-va", "lue done"].map((chunk) => redactor.push(chunk)).join("") + redactor.flush();
		expect(output).toBe("pass=[REDACTED:PROD_PASSWORD] done");
	});
});

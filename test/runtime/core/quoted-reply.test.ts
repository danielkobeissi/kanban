import { describe, expect, it } from "vitest";
import { isClineClearSlashCommand } from "../../../src/cline-sdk/cline-slash-commands";
import { formatQuotedReply, MAX_QUOTED_TEXT_LENGTH, parseQuotedReply } from "../../../src/core/quoted-reply";

describe("quoted replies", () => {
	it("puts the reply first and the quote in a delimited block", () => {
		expect(formatQuotedReply(" why? ", { role: "assistant", text: "Use Redis.\n" })).toBe(
			'why?\n\n<replying_to role="assistant">\nUse Redis.\n</replying_to>',
		);
	});

	it.each([
		["plain text", "Use Redis."],
		["several lines", "a\n\n  b\n```ts\nconst x = 1 && 2;\n```"],
		["its own tags", '<replying_to role="user">\nx\n</replying_to>\nafter'],
		["already escaped tags", "<\\replying_to a> <\\\\/replying_to> &lt;"],
	])("round-trips a quote with %s", (_name, text) => {
		const quote = { role: "user" as const, text };
		expect(parseQuotedReply(formatQuotedReply("reply", quote))).toEqual({ text: "reply", quote });
	});

	it("keeps tags the user typed in the reply itself", () => {
		const text = 'what is <replying_to role="user">\n?';
		const quote = { role: "assistant" as const, text: "q" };
		expect(parseQuotedReply(formatQuotedReply(text, quote))).toEqual({ text, quote });
	});

	it("supports a reply without text", () => {
		const quote = { role: "assistant" as const, text: "q" };
		expect(parseQuotedReply(formatQuotedReply("", quote))).toEqual({ text: "", quote });
	});

	it("leaves ordinary messages untouched", () => {
		for (const content of ["hello\n", "ends with\n</replying_to>", '<replying_to role="user">\nunclosed']) {
			expect(parseQuotedReply(content)).toEqual({ text: content, quote: null });
		}
	});

	it("cuts long quotes", () => {
		const { quote } = parseQuotedReply(formatQuotedReply("r", { role: "user", text: "x".repeat(5000) }));
		expect(quote?.text).toBe(`${"x".repeat(MAX_QUOTED_TEXT_LENGTH)}…`);
	});

	it("still recognizes /clear sent as a reply", () => {
		expect(isClineClearSlashCommand(formatQuotedReply("/clear", { role: "user", text: "q" }))).toBe(true);
		expect(isClineClearSlashCommand(formatQuotedReply("hi", { role: "user", text: "/clear" }))).toBe(false);
	});
});

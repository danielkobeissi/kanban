// The text format of a chat message that replies to an earlier one. The quote travels inside the message,
// so it survives reloads and session resume and the agent sees what the user saw. The reply leads because
// slash commands must start the text and chats are titled after its first line.

export type QuotedMessageRole = "user" | "assistant";

export interface QuotedMessage {
	role: QuotedMessageRole;
	text: string;
}

export interface ParsedQuotedReply {
	text: string;
	quote: QuotedMessage | null;
}

export const MAX_QUOTED_TEXT_LENGTH = 2000;

const CLOSING_TAG = "\n</replying_to>";
const OPENING_TAG_PATTERN = /^<replying_to role="(user|assistant)">\n/;

function escapeTags(text: string): string {
	return text.replace(/<(?=\\*\/?replying_to)/g, "<\\");
}

function unescapeTags(text: string): string {
	return text.replace(/<\\(?=\\*\/?replying_to)/g, "<");
}

function truncateQuote(text: string): string {
	const characters = Array.from(text);
	return characters.length > MAX_QUOTED_TEXT_LENGTH
		? `${characters.slice(0, MAX_QUOTED_TEXT_LENGTH).join("").trimEnd()}…`
		: text;
}

export function formatQuotedReply(text: string, quote: QuotedMessage): string {
	const quoted = escapeTags(truncateQuote(quote.text.trim()));
	return `${text.trim()}\n\n<replying_to role="${quote.role}">\n${quoted}${CLOSING_TAG}`.trimStart();
}

export function parseQuotedReply(content: string): ParsedQuotedReply {
	const trimmed = content.trimEnd();
	// The tag is escaped inside the quote, so the last one is always the real one.
	const start = trimmed.lastIndexOf("<replying_to ");
	const opening = start >= 0 && trimmed.endsWith(CLOSING_TAG) ? OPENING_TAG_PATTERN.exec(trimmed.slice(start)) : null;
	if (!opening) {
		return { text: content, quote: null };
	}
	const role: QuotedMessageRole = opening[1] === "user" ? "user" : "assistant";
	const quoted = trimmed.slice(start + opening[0].length, -CLOSING_TAG.length);
	return { text: trimmed.slice(0, start).trimEnd(), quote: { role, text: unescapeTags(quoted) } };
}

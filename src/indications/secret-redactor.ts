// Replaces secret values in text with [REDACTED:NAME], so a command an agent runs with secrets
// cannot echo them back into the agent's transcript.

export interface RedactableSecret {
	name: string;
	value: string;
}

/** Values shorter than this are not redacted: they would match ordinary output everywhere. */
export const MIN_REDACTED_VALUE_LENGTH = 4;
/** Lines of a multi-line secret (a private key) at least this long are redacted on their own too. */
const MIN_REDACTED_LINE_LENGTH = 16;

interface RedactionPattern {
	value: string;
	replacement: string;
}

function buildPatterns(secrets: RedactableSecret[]): RedactionPattern[] {
	const patterns = new Map<string, string>();
	for (const secret of secrets) {
		const replacement = `[REDACTED:${secret.name}]`;
		const value = secret.value.replace(/\r\n/gu, "\n");
		const candidates = [value, value.trim(), ...value.split("\n").map((line) => line.trim())];
		for (const candidate of candidates) {
			const isWholeValue = candidate === value || candidate === value.trim();
			const minimum = isWholeValue ? MIN_REDACTED_VALUE_LENGTH : MIN_REDACTED_LINE_LENGTH;
			if (candidate.length >= minimum && !patterns.has(candidate)) {
				patterns.set(candidate, replacement);
			}
		}
	}
	// Longest first, so a whole key is replaced before any of its lines.
	return [...patterns.entries()]
		.map(([value, replacement]) => ({ value, replacement }))
		.sort((left, right) => right.value.length - left.value.length);
}

function applyPatterns(text: string, patterns: RedactionPattern[]): string {
	let redacted = text;
	for (const pattern of patterns) {
		redacted = redacted.split(pattern.value).join(pattern.replacement);
	}
	return redacted;
}

export function redactSecrets(text: string, secrets: RedactableSecret[]): string {
	return applyPatterns(text, buildPatterns(secrets));
}

/**
 * Redacts a stream that arrives in chunks. A value can be split across two chunks, so the last
 * (longest value - 1) characters are held back until the next chunk or the end of the stream.
 */
export class StreamingSecretRedactor {
	private readonly patterns: RedactionPattern[];
	private readonly holdBack: number;
	private pending = "";

	constructor(secrets: RedactableSecret[]) {
		this.patterns = buildPatterns(secrets);
		this.holdBack = Math.max(0, ...this.patterns.map((pattern) => pattern.value.length - 1));
	}

	push(chunk: string): string {
		this.pending += chunk;
		const redacted = this.redact(this.pending);
		if (redacted.length <= this.holdBack) {
			this.pending = redacted;
			return "";
		}
		const cut = redacted.length - this.holdBack;
		this.pending = redacted.slice(cut);
		return redacted.slice(0, cut);
	}

	flush(): string {
		const rest = this.redact(this.pending);
		this.pending = "";
		return rest;
	}

	private redact(text: string): string {
		return applyPatterns(text, this.patterns);
	}
}

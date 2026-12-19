// Finds secret values in agent output without keeping the values. For each secret the runtime keeps a
// salted SHA-256 digest and a weak rolling hash. Output is scanned with the rolling hash, and only a
// window whose rolling hash matches is digested and compared. So the long-running server can hide a
// leaked value (for example one an agent copied into a file and printed later) while holding nothing
// that reveals it: a vault secret's value never reaches the server at all, only its fingerprint.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { MIN_REDACTED_VALUE_LENGTH } from "./secret-redactor";

const ROLLING_BASE = 257;
const ROLLING_MODULUS = 2_147_483_647;
/** Lines of a multi-line secret (a private key) at least this long are found on their own too. */
const MIN_FINGERPRINTED_LINE_LENGTH = 16;
const MAX_FINGERPRINTED_LENGTH = 64_000;

export interface SecretFingerprint {
	name: string;
	length: number;
	rolling: number;
	salt: string;
	digest: string;
}

function rollingHash(bytes: Buffer, start: number, length: number): number {
	let hash = 0;
	for (let index = start; index < start + length; index += 1) {
		hash = (hash * ROLLING_BASE + (bytes[index] ?? 0)) % ROLLING_MODULUS;
	}
	return hash;
}

function powerMod(exponent: number): number {
	let result = 1;
	for (let index = 0; index < exponent; index += 1) {
		result = (result * ROLLING_BASE) % ROLLING_MODULUS;
	}
	return result;
}

function digest(salt: Buffer, bytes: Buffer): Buffer {
	return createHash("sha256").update(salt).update(bytes).digest();
}

/** The fingerprints of one secret: its whole value, and each long line of a multi-line value. */
export function fingerprintSecret(name: string, value: string): SecretFingerprint[] {
	const normalized = value.replace(/\r\n/gu, "\n");
	const candidates = new Set<string>();
	for (const whole of [normalized, normalized.trim()]) {
		if (whole.length >= MIN_REDACTED_VALUE_LENGTH) {
			candidates.add(whole);
		}
	}
	for (const line of normalized.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length >= MIN_FINGERPRINTED_LINE_LENGTH) {
			candidates.add(trimmed);
		}
	}
	return [...candidates]
		.map((candidate) => Buffer.from(candidate, "utf8"))
		.filter((bytes) => bytes.length <= MAX_FINGERPRINTED_LENGTH)
		.map((bytes) => {
			const salt = randomBytes(16);
			return {
				name,
				length: bytes.length,
				rolling: rollingHash(bytes, 0, bytes.length),
				salt: salt.toString("base64"),
				digest: digest(salt, bytes).toString("base64"),
			};
		});
}

interface Match {
	start: number;
	end: number;
	name: string;
}

interface LengthGroup {
	length: number;
	power: number;
	byRolling: Map<number, { name: string; salt: Buffer; digest: Buffer }[]>;
}

/** A set of fingerprints that can be searched for in output. */
export class SecretFingerprintSet {
	private readonly groups = new Map<number, LengthGroup>();
	private readonly keys = new Set<string>();

	get size(): number {
		return this.keys.size;
	}

	add(fingerprint: SecretFingerprint): void {
		const key = `${fingerprint.name}:${fingerprint.salt}:${fingerprint.digest}`;
		if (this.keys.has(key) || fingerprint.length < MIN_REDACTED_VALUE_LENGTH) {
			return;
		}
		this.keys.add(key);
		let group = this.groups.get(fingerprint.length);
		if (!group) {
			group = { length: fingerprint.length, power: powerMod(fingerprint.length - 1), byRolling: new Map() };
			this.groups.set(fingerprint.length, group);
		}
		const entries = group.byRolling.get(fingerprint.rolling) ?? [];
		entries.push({
			name: fingerprint.name,
			salt: Buffer.from(fingerprint.salt, "base64"),
			digest: Buffer.from(fingerprint.digest, "base64"),
		});
		group.byRolling.set(fingerprint.rolling, entries);
	}

	private findMatches(bytes: Buffer): Match[] {
		const matches: Match[] = [];
		for (const group of this.groups.values()) {
			if (bytes.length < group.length) {
				continue;
			}
			let hash = rollingHash(bytes, 0, group.length);
			for (let start = 0; ; start += 1) {
				const candidates = group.byRolling.get(hash);
				if (candidates) {
					const window = bytes.subarray(start, start + group.length);
					for (const candidate of candidates) {
						if (timingSafeEqual(digest(candidate.salt, window), candidate.digest)) {
							matches.push({ start, end: start + group.length, name: candidate.name });
							break;
						}
					}
				}
				const next = start + group.length;
				if (next >= bytes.length) {
					break;
				}
				const outgoing = ((bytes[start] ?? 0) * group.power) % ROLLING_MODULUS;
				hash =
					(((hash - outgoing + ROLLING_MODULUS) % ROLLING_MODULUS) * ROLLING_BASE + (bytes[next] ?? 0)) %
					ROLLING_MODULUS;
			}
		}
		return matches;
	}

	/** Replaces every fingerprinted value in `bytes` with [REDACTED:NAME]. Returns the input when none is found. */
	redactBuffer(bytes: Buffer): Buffer {
		if (this.groups.size === 0) {
			return bytes;
		}
		const matches = this.findMatches(bytes);
		if (matches.length === 0) {
			return bytes;
		}
		// Longest first, then left to right; overlapping shorter matches (lines of a key) are dropped.
		matches.sort((left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start);
		const kept: Match[] = [];
		for (const match of matches) {
			if (!kept.some((other) => match.start < other.end && other.start < match.end)) {
				kept.push(match);
			}
		}
		kept.sort((left, right) => left.start - right.start);
		const parts: Buffer[] = [];
		let cursor = 0;
		for (const match of kept) {
			parts.push(bytes.subarray(cursor, match.start), Buffer.from(`[REDACTED:${match.name}]`, "utf8"));
			cursor = match.end;
		}
		parts.push(bytes.subarray(cursor));
		return Buffer.concat(parts);
	}

	redactText(text: string): string {
		if (this.groups.size === 0 || text.length < MIN_REDACTED_VALUE_LENGTH) {
			return text;
		}
		const bytes = Buffer.from(text, "utf8");
		const redacted = this.redactBuffer(bytes);
		return redacted === bytes ? text : redacted.toString("utf8");
	}
}

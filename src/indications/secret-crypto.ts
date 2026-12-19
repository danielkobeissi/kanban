// Encrypts and decrypts one secret value with AES-256-GCM.
// The associated data binds each ciphertext to the project, indication and secret it belongs to,
// so a blob copied to another slot fails to decrypt instead of leaking under another name.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { z } from "zod";

const ALGORITHM = "aes-256-gcm";
export const SECRETS_KEY_LENGTH = 32;
const IV_LENGTH = 12;

export const encryptedSecretSchema = z.object({
	v: z.literal(1),
	iv: z.string().min(1),
	tag: z.string().min(1),
	data: z.string(),
});

export type EncryptedSecret = z.infer<typeof encryptedSecretSchema>;

function assertKey(key: Buffer): void {
	if (key.length !== SECRETS_KEY_LENGTH) {
		throw new Error(`The secrets key must be ${SECRETS_KEY_LENGTH} bytes.`);
	}
}

export function encryptSecret(key: Buffer, plaintext: string, associatedData: string): EncryptedSecret {
	assertKey(key);
	const iv = randomBytes(IV_LENGTH);
	const cipher = createCipheriv(ALGORITHM, key, iv);
	cipher.setAAD(Buffer.from(associatedData, "utf8"));
	const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	return {
		v: 1,
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		data: data.toString("base64"),
	};
}

export function decryptSecret(key: Buffer, secret: EncryptedSecret, associatedData: string): string {
	assertKey(key);
	try {
		const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, "base64"));
		decipher.setAAD(Buffer.from(associatedData, "utf8"));
		decipher.setAuthTag(Buffer.from(secret.tag, "base64"));
		return Buffer.concat([decipher.update(Buffer.from(secret.data, "base64")), decipher.final()]).toString("utf8");
	} catch {
		// Never surface crypto internals: they can hint at the key or the value.
		throw new Error("A secret could not be decrypted. It was saved with another key, or the file was changed.");
	}
}

export function generateSecretsKey(): Buffer {
	return randomBytes(SECRETS_KEY_LENGTH);
}

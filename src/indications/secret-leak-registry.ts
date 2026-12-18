// The runtime's fingerprints of every secret it knows about, across projects. Agent output is
// checked against them before it reaches the browser, so a value an agent leaked outside
// `kanban indications exec` is still hidden. Only fingerprints are held, never values.
import { audienceCanUseSecrets, listProjectIndications, readIndicationSecretValues } from "./indications-store";
import { fingerprintSecret, type SecretFingerprint, SecretFingerprintSet } from "./secret-fingerprints";
import { getOrCreateSecretsKey, readSecretsKeyStoreName } from "./secrets-key";

const fingerprints = new SecretFingerprintSet();

export function registerSecretFingerprints(entries: SecretFingerprint[]): void {
	for (const entry of entries) {
		fingerprints.add(entry);
	}
}

export function registerSecretValues(secrets: { name: string; value: string }[]): void {
	for (const secret of secrets) {
		registerSecretFingerprints(fingerprintSecret(secret.name, secret.value));
	}
}

export function redactKnownSecretsInBuffer(chunk: Buffer): Buffer {
	return fingerprints.redactBuffer(chunk);
}

export function redactKnownSecretsInText(text: string): string {
	return fingerprints.redactText(text);
}

/**
 * Fingerprints the secrets Kanban stores itself, so leaks are hidden from the start. Vault secrets are
 * not read here (that would call every vault at startup); they are fingerprinted when first used.
 * Does nothing before the first secret was saved, so it never creates a key.
 */
export async function preloadLocalSecretFingerprints(
	workspaceIds: string[],
	warn?: (message: string) => void,
): Promise<void> {
	if (!(await readSecretsKeyStoreName())) {
		return;
	}
	for (const workspaceId of workspaceIds) {
		try {
			for (const indication of await listProjectIndications(workspaceId)) {
				const localSecrets = indication.secrets.filter((secret) => secret.source === "local");
				if (localSecrets.length === 0 || !audienceCanUseSecrets(indication.audience)) {
					continue;
				}
				const { secrets } = await readIndicationSecretValues(workspaceId, indication.id, {
					getKey: () => getOrCreateSecretsKey(),
					// Only local secrets are wanted here.
					resolveVault: async () => "",
				});
				registerSecretValues(secrets.filter((secret) => secret.value));
			}
		} catch (error) {
			warn?.(`Could not prepare secret redaction: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

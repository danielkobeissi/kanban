import { beforeEach, describe, expect, it, vi } from "vitest";

const providerSettingsMocks = vi.hoisted(() => ({
	settingsByProviderId: new Map<string, Record<string, unknown>>(),
	lastUsedProviderId: null as string | null,
	saveProviderSettings: vi.fn(),
	getValidClineCredentials: vi.fn(),
	getLocalProviderModels: vi.fn(),
}));

vi.mock("@clinebot/core", () => ({
	addLocalProvider: vi.fn(),
	ensureCustomProvidersLoaded: vi.fn(),
	getLocalProviderModels: providerSettingsMocks.getLocalProviderModels,
	getValidClineCredentials: providerSettingsMocks.getValidClineCredentials,
	getValidOcaCredentials: vi.fn(),
	getValidOpenAICodexCredentials: vi.fn(),
	loginClineOAuth: vi.fn(),
	loginOcaOAuth: vi.fn(),
	loginOpenAICodex: vi.fn(),
	resolveClineDataDir: vi.fn(() => "/tmp/cline"),
	ClineAccountService: class {},
	ProviderSettingsManager: class {
		saveProviderSettings = providerSettingsMocks.saveProviderSettings;
		getProviderSettings = vi.fn((providerId: string) => providerSettingsMocks.settingsByProviderId.get(providerId));
		getLastUsedProviderSettings = vi.fn(() =>
			providerSettingsMocks.lastUsedProviderId
				? providerSettingsMocks.settingsByProviderId.get(providerSettingsMocks.lastUsedProviderId)
				: undefined,
		);
		getProviderConfig = vi.fn(() => undefined);
		getFilePath = vi.fn(() => "/tmp/provider-settings.json");
		read = vi.fn(() => ({ providers: {} }));
		write = vi.fn();
	},
	Llms: {
		getAllProviders: vi.fn(async () => []),
		resolveProviderModelCatalogKeys: vi.fn(() => []),
	},
	resolveProviderConfig: vi.fn(async () => undefined),
	InMemoryMcpManager: class {},
	createMcpTools: vi.fn(async () => []),
	DEFAULT_EXTERNAL_IDCS_CLIENT_ID: "",
	DEFAULT_EXTERNAL_IDCS_SCOPES: "",
	DEFAULT_EXTERNAL_IDCS_URL: "",
	DEFAULT_INTERNAL_IDCS_CLIENT_ID: "",
	DEFAULT_INTERNAL_IDCS_SCOPES: "",
	DEFAULT_INTERNAL_IDCS_URL: "",
}));

vi.mock("../../../src/server/browser.js", () => ({
	openInBrowser: vi.fn(),
}));

import {
	CLINE_PASS_MODELS,
	findClinePassEquivalentModelId,
	isClinePassModelId,
	resolveClinePassRouting,
} from "../../../src/cline-sdk/cline-pass";
import { createClineProviderService } from "../../../src/cline-sdk/cline-provider-service";

const SIGNED_IN_CLINE_SETTINGS = {
	provider: "cline",
	model: "anthropic/claude-sonnet-4.6",
	auth: {
		accessToken: "workos:cline-access",
		refreshToken: "cline-refresh",
		accountId: "account-1",
		expiresAt: Date.now() + 60 * 60 * 1000,
	},
};

function configureProviders(input: { lastUsedProviderId: string; settings: Record<string, unknown>[] }): void {
	providerSettingsMocks.settingsByProviderId.clear();
	for (const settings of input.settings) {
		providerSettingsMocks.settingsByProviderId.set(String(settings.provider), settings);
	}
	providerSettingsMocks.lastUsedProviderId = input.lastUsedProviderId;
}

describe("ClinePass model matching", () => {
	it("recognizes ClinePass model ids", () => {
		expect(isClinePassModelId("cline-pass/glm-5.3")).toBe(true);
		expect(isClinePassModelId(" Cline-Pass/glm-5.3 ")).toBe(true);
		expect(isClinePassModelId("z-ai/glm-5.3")).toBe(false);
		expect(isClinePassModelId(null)).toBe(false);
	});

	it("maps open-weight model ids from other providers to their ClinePass equivalent", () => {
		expect(findClinePassEquivalentModelId("deepseek/deepseek-v4-pro")).toBe("cline-pass/deepseek-v4-pro");
		expect(findClinePassEquivalentModelId("deepseek-v4-pro")).toBe("cline-pass/deepseek-v4-pro");
		expect(findClinePassEquivalentModelId("moonshotai/kimi-k3:free")).toBe("cline-pass/kimi-k3");
		expect(findClinePassEquivalentModelId("accounts/fireworks/models/glm-5p3")).toBe("cline-pass/glm-5.3");
		expect(findClinePassEquivalentModelId("qwen/qwen3.8-max")).toBe("cline-pass/qwen3.8-max");
	});

	it("does not swap in a different variant or a closed model", () => {
		expect(findClinePassEquivalentModelId("deepseek/deepseek-v4-flash")).toBeNull();
		expect(findClinePassEquivalentModelId("moonshotai/kimi-k2.6")).toBeNull();
		expect(findClinePassEquivalentModelId("anthropic/claude-sonnet-4.6")).toBeNull();
		expect(findClinePassEquivalentModelId("")).toBeNull();
	});

	it("routes explicit ClinePass models even when automatic routing is off", () => {
		expect(resolveClinePassRouting({ modelId: "cline-pass/glm-5.3", routeOpenWeightModels: false })).toEqual({
			modelId: "cline-pass/glm-5.3",
			reason: "explicit",
		});
		expect(resolveClinePassRouting({ modelId: "z-ai/glm-5.3", routeOpenWeightModels: false })).toBeNull();
		expect(resolveClinePassRouting({ modelId: "z-ai/glm-5.3", routeOpenWeightModels: true })).toEqual({
			modelId: "cline-pass/glm-5.3",
			reason: "open-weight-equivalent",
		});
	});
});

describe("ClinePass in the provider service", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		providerSettingsMocks.getValidClineCredentials.mockResolvedValue({
			access: "cline-access",
			refresh: "cline-refresh",
			expires: Date.now() + 60 * 60 * 1000,
			accountId: "account-1",
		});
		providerSettingsMocks.getLocalProviderModels.mockResolvedValue({ providerId: "cline", models: [] });
	});

	it("lists ClinePass models under the Cline provider", async () => {
		configureProviders({ lastUsedProviderId: "cline", settings: [SIGNED_IN_CLINE_SETTINGS] });

		const result = await createClineProviderService().getProviderModels("cline");

		const clinePassModels = result.models.filter((model) => isClinePassModelId(model.id));
		expect(clinePassModels).toHaveLength(CLINE_PASS_MODELS.length);
		expect(clinePassModels.find((model) => model.id === "cline-pass/glm-5.3")?.name).toBe("ClinePass · GLM 5.3");
	});

	it("does not list ClinePass models under other providers", async () => {
		configureProviders({ lastUsedProviderId: "deepseek", settings: [{ provider: "deepseek", apiKey: "sk-ds" }] });

		const result = await createClineProviderService().getProviderModels("deepseek");

		expect(result.models.some((model) => isClinePassModelId(model.id))).toBe(false);
	});

	it("leaves open-weight launches alone when routing is off", async () => {
		configureProviders({
			lastUsedProviderId: "cline",
			settings: [{ ...SIGNED_IN_CLINE_SETTINGS, model: "deepseek/deepseek-v4-pro" }],
		});

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => false,
		}).resolveLaunchConfig();

		expect(config.providerId).toBe("cline");
		expect(config.modelId).toBe("deepseek/deepseek-v4-pro");
	});

	it("swaps a Cline open-weight model to its ClinePass equivalent when routing is on", async () => {
		configureProviders({
			lastUsedProviderId: "cline",
			settings: [{ ...SIGNED_IN_CLINE_SETTINGS, model: "deepseek/deepseek-v4-pro" }],
		});

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => true,
		}).resolveLaunchConfig();

		expect(config).toMatchObject({
			providerId: "cline",
			modelId: "cline-pass/deepseek-v4-pro",
			apiKey: "workos:cline-access",
		});
	});

	it("moves another provider's open-weight model onto Cline credentials when routing is on", async () => {
		configureProviders({
			lastUsedProviderId: "deepseek",
			settings: [{ provider: "deepseek", model: "deepseek-v4-pro", apiKey: "sk-ds" }, SIGNED_IN_CLINE_SETTINGS],
		});

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => true,
		}).resolveLaunchConfig();

		expect(config).toMatchObject({
			providerId: "cline",
			modelId: "cline-pass/deepseek-v4-pro",
			apiKey: "workos:cline-access",
			baseUrl: null,
		});
	});

	it("keeps the original provider when routing is on but nobody is signed in to Cline", async () => {
		configureProviders({
			lastUsedProviderId: "deepseek",
			settings: [{ provider: "deepseek", model: "deepseek-v4-pro", apiKey: "sk-ds" }],
		});
		vi.stubEnv("CLINE_API_KEY", "");

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => true,
		}).resolveLaunchConfig();

		expect(config).toMatchObject({ providerId: "deepseek", modelId: "deepseek-v4-pro", apiKey: "sk-ds" });
		vi.unstubAllEnvs();
	});

	it("keeps closed models on their provider when routing is on", async () => {
		configureProviders({ lastUsedProviderId: "cline", settings: [SIGNED_IN_CLINE_SETTINGS] });

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => true,
		}).resolveLaunchConfig();

		expect(config.modelId).toBe("anthropic/claude-sonnet-4.6");
	});

	it("treats a failing preference read as routing off", async () => {
		configureProviders({
			lastUsedProviderId: "cline",
			settings: [{ ...SIGNED_IN_CLINE_SETTINGS, model: "deepseek/deepseek-v4-pro" }],
		});

		const config = await createClineProviderService({
			isClinePassRoutingEnabled: async () => {
				throw new Error("config unreadable");
			},
		}).resolveLaunchConfig();

		expect(config.modelId).toBe("deepseek/deepseek-v4-pro");
	});

	it("explains that an explicit ClinePass model needs a Cline sign-in", async () => {
		configureProviders({ lastUsedProviderId: "deepseek", settings: [{ provider: "deepseek", apiKey: "sk-ds" }] });
		vi.stubEnv("CLINE_API_KEY", "");

		await expect(
			createClineProviderService().resolveLaunchConfig({
				providerIdOverride: "deepseek",
				modelIdOverride: "cline-pass/glm-5.3",
			}),
		).rejects.toThrow(/ClinePass models use your Cline account/);
		vi.unstubAllEnvs();
	});
});

// ClinePass is Cline's flat-rate subscription for hosted open-weight models.
// It is served by the same OpenAI-compatible Cline API (api.cline.bot) and the
// same Cline account sign-in as the regular "cline" provider; only the model id
// namespace differs ("cline-pass/<model>"). Requests for those ids are billed
// against the ClinePass quota instead of per-token Cline credits.
//
// The SDK model catalog does not list ClinePass models yet, so Kanban keeps a
// curated list here. Source: https://docs.cline.bot/getting-started/clinepass

export const CLINE_PASS_PROVIDER_ID = "cline";
export const CLINE_PASS_MODEL_ID_PREFIX = "cline-pass/";
export const CLINE_PASS_MODEL_NAME_PREFIX = "ClinePass · ";

export interface ClinePassModel {
	id: string;
	name: string;
}

export const CLINE_PASS_MODELS: readonly ClinePassModel[] = [
	{ id: "cline-pass/deepseek-v4-pro", name: "DeepSeek V4 Pro" },
	{ id: "cline-pass/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
	{ id: "cline-pass/deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash (1017)" },
	{ id: "cline-pass/glm-5.3", name: "GLM 5.3" },
	{ id: "cline-pass/glm-5.3-flash", name: "GLM 5.3 Flash" },
	{ id: "cline-pass/kimi-k3", name: "Kimi K3" },
	{ id: "cline-pass/kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
	{ id: "cline-pass/minimax-m3", name: "MiniMax M3" },
	{ id: "cline-pass/minimax-m3.1-flash", name: "MiniMax M3.1 Flash" },
	{ id: "cline-pass/mimo-v2.6-pro", name: "MiMo V2.6 Pro" },
	{ id: "cline-pass/mimo-v2.6-flash", name: "MiMo V2.6 Flash" },
	{ id: "cline-pass/qwen3.7-max", name: "Qwen3.7 Max" },
	{ id: "cline-pass/qwen3.7-plus", name: "Qwen3.7 Plus" },
	{ id: "cline-pass/qwen3.8-max", name: "Qwen3.8 Max" },
	{ id: "cline-pass/muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor" },
];

const CLINE_PASS_MODEL_ID_BY_BASE_NAME: ReadonlyMap<string, string> = new Map(
	CLINE_PASS_MODELS.map((model) => [model.id.slice(CLINE_PASS_MODEL_ID_PREFIX.length), model.id] as const),
);

export function isClinePassModelId(modelId: string | null | undefined): boolean {
	return (modelId?.trim().toLowerCase() ?? "").startsWith(CLINE_PASS_MODEL_ID_PREFIX);
}

// Reduces a provider-specific open-weight model id to the bare name ClinePass
// uses, e.g. "deepseek/deepseek-v4-pro", "deepseek-v4-pro:free" and
// "accounts/fireworks/models/glm-5p3" become "deepseek-v4-pro" / "glm-5.3".
function toOpenWeightBaseName(modelId: string): string {
	const lastSegment = modelId.trim().toLowerCase().split("/").pop() ?? "";
	return lastSegment
		.replace(/:.*$/, "")
		.replace(/_/g, "-")
		.replace(/(\d)p(\d)/g, "$1.$2");
}

// Returns the ClinePass model that serves the same open-weight model, or null
// when ClinePass does not offer it. Matching is exact on the normalized name so
// a different size or variant is never silently swapped in.
export function findClinePassEquivalentModelId(modelId: string | null | undefined): string | null {
	const normalizedModelId = modelId?.trim() ?? "";
	if (!normalizedModelId) {
		return null;
	}
	if (isClinePassModelId(normalizedModelId)) {
		return normalizedModelId.toLowerCase();
	}
	return CLINE_PASS_MODEL_ID_BY_BASE_NAME.get(toOpenWeightBaseName(normalizedModelId)) ?? null;
}

export interface ClinePassRoutingDecision {
	modelId: string;
	reason: "explicit" | "open-weight-equivalent";
}

// Decides whether a launch should go to ClinePass. An explicit "cline-pass/..."
// model always does; another open-weight model does only when the user turned
// on routing and ClinePass serves the same model.
export function resolveClinePassRouting(input: {
	modelId: string | null | undefined;
	routeOpenWeightModels: boolean;
}): ClinePassRoutingDecision | null {
	if (isClinePassModelId(input.modelId)) {
		return { modelId: (input.modelId ?? "").trim().toLowerCase(), reason: "explicit" };
	}
	if (!input.routeOpenWeightModels) {
		return null;
	}
	const equivalentModelId = findClinePassEquivalentModelId(input.modelId);
	return equivalentModelId ? { modelId: equivalentModelId, reason: "open-weight-equivalent" } : null;
}

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RuntimeProjectIndication } from "@/runtime/types";

const trpc = vi.hoisted(() => ({
	getIndications: vi.fn(),
	saveIndications: vi.fn(),
	runIndicationNow: vi.fn(),
	checkIndicationSecret: vi.fn(),
}));

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		workspace: {
			getIndications: { query: trpc.getIndications },
			saveIndications: { mutate: trpc.saveIndications },
			runIndicationNow: { mutate: trpc.runIndicationNow },
			checkIndicationSecret: { mutate: trpc.checkIndicationSecret },
		},
	}),
}));

import { ProjectIndicationsSettingsSection } from "@/components/shared/project-indications-settings-section";

const saved: RuntimeProjectIndication = {
	id: "prod",
	title: "Production server",
	whenToUse: "Deploying",
	instructions: "ssh deploy@prod",
	audience: { taskAgent: true, kanbanAgent: false, planner: false, reviewer: false },
	requireApproval: false,
	secrets: [{ name: "PROD_SSH_PASSWORD", description: "", kind: "text", source: "local", ref: null, updatedAt: 1 }],
	schedule: null,
	scheduleUpdatedAt: null,
	updatedAt: 1,
};

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ProjectIndicationsSettingsSection", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("never shows a saved secret and only sends a value the user typed", async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		trpc.getIndications.mockResolvedValue({ indications: [saved], runs: [], keyStore: "Windows DPAPI" });
		trpc.saveIndications.mockResolvedValue({
			ok: true,
			indications: [saved],
			keyStore: "Windows DPAPI",
			warnings: [],
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () => root.render(<ProjectIndicationsSettingsSection open workspaceId="ws1" disabled={false} />));

		const secretInput = container.querySelector<HTMLInputElement>('input[aria-label="Secret value"]');
		expect(secretInput?.type).toBe("password");
		expect(secretInput?.value).toBe("");
		expect(secretInput?.placeholder).toBe("Saved. Type to replace.");
		expect(container.textContent).toContain("Windows DPAPI");

		const title = container.querySelector<HTMLInputElement>('input[aria-label="Indication title"]');
		await act(async () => {
			if (title) {
				setInputValue(title, "Production");
			}
		});
		const findSaveButton = () =>
			[...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Save indications"));
		await act(async () => findSaveButton()?.click());
		expect(trpc.saveIndications).toHaveBeenCalledTimes(1);
		const request = trpc.saveIndications.mock.calls[0]?.[0];
		expect(request.indications[0].title).toBe("Production");
		expect(request.indications[0].secrets[0]).toEqual({
			name: "PROD_SSH_PASSWORD",
			description: "",
			kind: "text",
		});

		const freshSecretInput = container.querySelector<HTMLInputElement>('input[aria-label="Secret value"]');
		await act(async () => {
			if (freshSecretInput) {
				setInputValue(freshSecretInput, "new-pass-123");
			}
		});
		await act(async () => findSaveButton()?.click());
		expect(trpc.saveIndications.mock.calls[1]?.[0].indications[0].secrets[0].value).toBe("new-pass-123");
		// After saving, the typed value is gone from the form.
		expect(container.querySelector<HTMLInputElement>('input[aria-label="Secret value"]')?.value).toBe("");

		await act(async () => root.unmount());
		container.remove();
	});
	it("sends a vault reference instead of a value and checks a saved secret", async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		trpc.getIndications.mockResolvedValue({ indications: [saved], runs: [], keyStore: null });
		trpc.saveIndications.mockResolvedValue({ ok: true, indications: [saved], keyStore: null, warnings: [] });
		trpc.checkIndicationSecret.mockResolvedValue({
			ok: false,
			error: "Secret PROD_SSH_PASSWORD: az failed: run az login",
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () => root.render(<ProjectIndicationsSettingsSection open workspaceId="ws1" disabled={false} />));

		const checkButton = [...container.querySelectorAll("button")].find((button) => button.textContent === "Check");
		await act(async () => checkButton?.click());
		expect(trpc.checkIndicationSecret).toHaveBeenCalledWith({ indicationId: "prod", name: "PROD_SSH_PASSWORD" });
		expect(container.textContent).toContain("run az login");

		const source = container.querySelector<HTMLSelectElement>('select[aria-label="Secret source"]');
		await act(async () => {
			if (source) {
				source.value = "vault";
				source.dispatchEvent(new Event("change", { bubbles: true }));
			}
		});
		const reference = container.querySelector<HTMLInputElement>('input[aria-label="Vault reference"]');
		expect(container.querySelector('input[aria-label="Secret value"]')).toBeNull();
		await act(async () => {
			if (reference) {
				setInputValue(reference, "azure-keyvault://prod-vault/ssh-password");
			}
		});
		const saveButton = [...container.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Save indications"),
		);
		await act(async () => saveButton?.click());
		expect(trpc.saveIndications.mock.calls[0]?.[0].indications[0].secrets[0]).toEqual({
			name: "PROD_SSH_PASSWORD",
			description: "",
			kind: "text",
			ref: "azure-keyvault://prod-vault/ssh-password",
		});

		await act(async () => root.unmount());
		container.remove();
	});
});

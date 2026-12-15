import { afterEach, describe, expect, it, vi } from "vitest";

import { createModelRequestStallGuard } from "../../../src/cline-sdk/model-request-stall-guard";

const MODEL_URL = "https://api.example.com/v1/chat";
const post = { method: "POST", body: "{}" } as const;

function neverAnswers(signal: AbortSignal | null | undefined): Promise<Response> {
	return new Promise((_resolve, reject) => {
		signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
	});
}

describe("createModelRequestStallGuard", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends a request again once when no response arrives in time", async () => {
		vi.useFakeTimers();
		const baseFetch = vi
			.fn<typeof fetch>()
			.mockImplementationOnce((_input, init) => neverAnswers(init?.signal))
			.mockResolvedValueOnce(new Response("ok"));
		const guarded = createModelRequestStallGuard(baseFetch, { firstResponseTimeoutMs: 1000, idleTimeoutMs: 1000 });
		const pending = guarded(MODEL_URL, post);
		await vi.advanceTimersByTimeAsync(1000);
		const response = await pending;
		expect(baseFetch).toHaveBeenCalledTimes(2);
		expect(await response.text()).toBe("ok");
	});

	it("gives up after the second silent attempt", async () => {
		vi.useFakeTimers();
		const baseFetch = vi.fn<typeof fetch>((_input, init) => neverAnswers(init?.signal));
		const guarded = createModelRequestStallGuard(baseFetch, { firstResponseTimeoutMs: 1000, idleTimeoutMs: 1000 });
		const pending = guarded(MODEL_URL, post);
		const outcome = expect(pending).rejects.toThrow("did not answer");
		await vi.advanceTimersByTimeAsync(2000);
		await outcome;
		expect(baseFetch).toHaveBeenCalledTimes(2);
	});

	it("fails a response that stops sending data", async () => {
		vi.useFakeTimers();
		const baseFetch = vi.fn<typeof fetch>(async (_input, init) => {
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("a"));
					init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
				},
			});
			return new Response(stream);
		});
		const guarded = createModelRequestStallGuard(baseFetch, { firstResponseTimeoutMs: 1000, idleTimeoutMs: 1000 });
		const response = await guarded(MODEL_URL, post);
		const reader = response.body?.getReader();
		expect((await reader?.read())?.done).toBe(false);
		const next = expect(reader?.read()).rejects.toThrow("stopped sending data");
		await vi.advanceTimersByTimeAsync(1000);
		await next;
		expect(baseFetch).toHaveBeenCalledTimes(1);
	});

	it("passes through a normal streamed answer untouched", async () => {
		const baseFetch = vi.fn<typeof fetch>(async () => new Response("hello world"));
		const guarded = createModelRequestStallGuard(baseFetch);
		const response = await guarded(MODEL_URL, post);
		expect(await response.text()).toBe("hello world");
	});

	it("leaves other requests alone", async () => {
		const baseFetch = vi.fn<typeof fetch>(async () => new Response("x"));
		const guarded = createModelRequestStallGuard(baseFetch);
		await guarded(MODEL_URL);
		await guarded("http://127.0.0.1:3484/api", post);
		expect(baseFetch.mock.calls[0]?.[1]).toBeUndefined();
		expect(baseFetch.mock.calls[1]?.[1]).toBe(post);
	});

	it("does not retry when the caller cancels", async () => {
		const baseFetch = vi.fn<typeof fetch>((_input, init) => neverAnswers(init?.signal));
		const guarded = createModelRequestStallGuard(baseFetch);
		const caller = new AbortController();
		const pending = guarded(MODEL_URL, { ...post, signal: caller.signal });
		caller.abort(new Error("cancelled"));
		await expect(pending).rejects.toThrow("cancelled");
		expect(baseFetch).toHaveBeenCalledTimes(1);
	});
});

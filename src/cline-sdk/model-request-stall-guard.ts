// A model request that goes quiet used to leave a task waiting for minutes: one call stalled for over
// five minutes in a timed run. This wraps the process-wide `fetch` for model-style requests (a POST with
// a text body to a remote host) so that a request with no response headers, or a response that stops
// sending data, is cut off. A request that never got a response is sent again once.

export const MODEL_REQUEST_FIRST_RESPONSE_TIMEOUT_MS = 120_000;
export const MODEL_REQUEST_IDLE_TIMEOUT_MS = 90_000;

type FetchFunction = typeof fetch;

export interface ModelRequestStallGuardOptions {
	firstResponseTimeoutMs?: number;
	idleTimeoutMs?: number;
}

const GUARDED_MARK = Symbol.for("kanban.modelRequestStallGuard");

function getRequestUrl(input: Parameters<FetchFunction>[0]): URL | null {
	try {
		if (typeof input === "string") {
			return new URL(input);
		}
		return new URL(input instanceof URL ? input.href : input.url);
	} catch {
		return null;
	}
}

function isLocalHost(hostname: string): boolean {
	return (
		hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost")
	);
}

function shouldGuard(input: Parameters<FetchFunction>[0], init: RequestInit | undefined): boolean {
	if (init?.method?.toUpperCase() !== "POST" || typeof init.body !== "string") {
		return false;
	}
	const url = getRequestUrl(input);
	return url !== null && (url.protocol === "https:" || url.protocol === "http:") && !isLocalHost(url.hostname);
}

function guardResponseBody(
	response: Response,
	controller: AbortController,
	idleTimeoutMs: number,
	stalledMessage: string,
): Response {
	if (!response.body) {
		return response;
	}
	const reader = response.body.getReader();
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	const clearIdle = () => {
		if (idleTimer) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
	};
	const body = new ReadableStream<Uint8Array>({
		async pull(streamController) {
			clearIdle();
			idleTimer = setTimeout(() => controller.abort(new Error(stalledMessage)), idleTimeoutMs);
			try {
				const { done, value } = await reader.read();
				clearIdle();
				if (done) {
					streamController.close();
					return;
				}
				streamController.enqueue(value);
			} catch (error) {
				clearIdle();
				streamController.error(controller.signal.reason ?? error);
			}
		},
		async cancel(reason) {
			clearIdle();
			await reader.cancel(reason);
		},
	});
	return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function createModelRequestStallGuard(
	baseFetch: FetchFunction,
	options: ModelRequestStallGuardOptions = {},
): FetchFunction {
	const firstResponseTimeoutMs = options.firstResponseTimeoutMs ?? MODEL_REQUEST_FIRST_RESPONSE_TIMEOUT_MS;
	const idleTimeoutMs = options.idleTimeoutMs ?? MODEL_REQUEST_IDLE_TIMEOUT_MS;

	const guarded = async (input: Parameters<FetchFunction>[0], init?: RequestInit): Promise<Response> => {
		if (!shouldGuard(input, init)) {
			return baseFetch(input, init);
		}
		const callerSignal = init?.signal ?? null;
		for (let attempt = 1; ; attempt += 1) {
			const controller = new AbortController();
			const forwardCallerAbort = () => controller.abort(callerSignal?.reason);
			if (callerSignal?.aborted) {
				forwardCallerAbort();
			} else {
				callerSignal?.addEventListener("abort", forwardCallerAbort, { once: true });
			}
			const stalledBeforeResponse = new Error(
				`The model did not answer within ${Math.round(firstResponseTimeoutMs / 1000)} seconds.`,
			);
			const firstResponseTimer = setTimeout(() => controller.abort(stalledBeforeResponse), firstResponseTimeoutMs);
			try {
				const response = await baseFetch(input, { ...init, signal: controller.signal });
				clearTimeout(firstResponseTimer);
				callerSignal?.removeEventListener("abort", forwardCallerAbort);
				return guardResponseBody(
					response,
					controller,
					idleTimeoutMs,
					`The model stopped sending data for ${Math.round(idleTimeoutMs / 1000)} seconds.`,
				);
			} catch (error) {
				clearTimeout(firstResponseTimer);
				callerSignal?.removeEventListener("abort", forwardCallerAbort);
				if (callerSignal?.aborted) {
					throw error;
				}
				if (controller.signal.reason === stalledBeforeResponse) {
					if (attempt < 2) {
						continue;
					}
					throw stalledBeforeResponse;
				}
				throw error;
			}
		}
	};
	return Object.assign(guarded, { [GUARDED_MARK]: true }) as FetchFunction;
}

/** Wraps the global `fetch` once; later calls do nothing. */
export function installModelRequestStallGuard(options?: ModelRequestStallGuardOptions): void {
	if ((globalThis.fetch as unknown as Record<symbol, unknown>)[GUARDED_MARK]) {
		return;
	}
	globalThis.fetch = createModelRequestStallGuard(globalThis.fetch.bind(globalThis), options);
}

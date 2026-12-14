// Every open Kanban tab drives the reviewer, so the same review used to run once per tab. Callers
// asking for a review that is already running now share it, and only the latest of them is told to
// act on the verdict: after a reload that is the page that is still there.
interface SharedRun<T> {
	result: Promise<T>;
	latestCaller: number;
}

export function createSharedRun<T>(): (key: string, run: () => Promise<T>) => Promise<T & { superseded: boolean }> {
	const running = new Map<string, SharedRun<T>>();
	return async (key, run) => {
		let shared = running.get(key);
		if (!shared) {
			const result = run().finally(() => running.delete(key));
			shared = { result, latestCaller: 0 };
			running.set(key, shared);
		}
		shared.latestCaller += 1;
		const caller = shared.latestCaller;
		const value = await shared.result;
		return { ...value, superseded: caller !== shared.latestCaller };
	};
}

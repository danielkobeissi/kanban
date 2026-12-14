// Review rounds used per task. Kept in localStorage so the round limit survives a reload and is
// shared by every open tab, whichever of them acts on a review.
const STORAGE_KEY_PREFIX = "kanban.reviewer-rounds.";

function readRounds(projectId: string): Record<string, number> {
	try {
		const parsed: unknown = JSON.parse(window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${projectId}`) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
	} catch {
		return {};
	}
}

export function getReviewerRounds(projectId: string, taskId: string): number {
	return readRounds(projectId)[taskId] ?? 0;
}

/** Zero forgets the task. */
export function setReviewerRounds(projectId: string, taskId: string, rounds: number): void {
	const next = readRounds(projectId);
	if (rounds > 0) {
		next[taskId] = rounds;
	} else {
		delete next[taskId];
	}
	try {
		window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${projectId}`, JSON.stringify(next));
	} catch {
		// Storage can be full or blocked; the limit then only holds until the next reload.
	}
}

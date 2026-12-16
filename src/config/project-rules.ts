// A project's rules: Markdown that every agent working on the project must follow (the planner,
// the task agent, the reviewer and the Kanban Agent). They live in the project, next to its
// Kanban config, so they can be edited from Settings, by hand, or committed with the repo.
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { lockedFileSystem } from "../fs/locked-file-system";

const PROJECT_RULES_RELATIVE_PATH = [".cline", "kanban", "rules.md"] as const;
/** Rules longer than this are cut, so a stray huge file cannot flood every prompt. */
export const PROJECT_RULES_MAX_LENGTH = 20_000;

export function getProjectRulesPath(projectPath: string): string {
	return join(resolve(projectPath), ...PROJECT_RULES_RELATIVE_PATH);
}

export function normalizeProjectRules(rules: string | null | undefined): string {
	if (typeof rules !== "string") {
		return "";
	}
	return rules.replace(/\r\n/gu, "\n").trim().slice(0, PROJECT_RULES_MAX_LENGTH);
}

function isMissingFileError(error: unknown): boolean {
	return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Returns the project's rules, or "" when it has none. */
export async function readProjectRules(projectPath: string): Promise<string> {
	try {
		return normalizeProjectRules(await readFile(getProjectRulesPath(projectPath), "utf8"));
	} catch (error) {
		if (isMissingFileError(error)) {
			return "";
		}
		throw error;
	}
}

/** Synchronous read, for agent launch code that builds its system prompt synchronously. */
export function readProjectRulesSync(projectPath: string): string {
	try {
		return normalizeProjectRules(readFileSync(getProjectRulesPath(projectPath), "utf8"));
	} catch {
		return "";
	}
}

/** Saves the rules; empty rules remove the file. */
export async function writeProjectRules(projectPath: string, rules: string): Promise<void> {
	const rulesPath = getProjectRulesPath(projectPath);
	const normalized = normalizeProjectRules(rules);
	if (!normalized) {
		await rm(rulesPath, { force: true });
		return;
	}
	await mkdir(dirname(rulesPath), { recursive: true });
	await lockedFileSystem.writeTextFileAtomic(rulesPath, `${normalized}\n`, { lock: null });
}

/**
 * The block added to an agent's prompt. `role` says what following the rules means for that agent.
 */
export function buildProjectRulesPromptSection(rules: string, role: string): string {
	const normalized = normalizeProjectRules(rules);
	if (!normalized) {
		return "";
	}
	return `<project_rules>
The project owner set these rules for every agent working on this project. ${role.trim()}

${normalized}

If a check these rules ask for still does not pass when you stop, end your final reply with exactly: CHECKS FAILED
Kanban then leaves the change uncommitted for the owner.
</project_rules>`;
}

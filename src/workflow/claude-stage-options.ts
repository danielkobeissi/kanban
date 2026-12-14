// Planner and reviewer runs only read code, so Claude Code starts them without the user's plugins,
// hooks, skills and connectors: that setup was most of the context each step re-sent. Project
// settings and CLAUDE.md still load.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const CLAUDE_LEAN_STAGE_ARGS = [
	"--setting-sources",
	"project,local",
	"--strict-mcp-config",
	"--disable-slash-commands",
	"--tools",
	"Read,Grep,Glob,Bash",
];

/** Skipping user settings would also drop the user's chosen effort level, so it is passed on. */
export async function readClaudeUserEffortLevel(
	configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
): Promise<string | null> {
	try {
		const settings: unknown = JSON.parse(await readFile(join(configDir, "settings.json"), "utf8"));
		const effort = settings && typeof settings === "object" && "effortLevel" in settings && settings.effortLevel;
		return typeof effort === "string" && /^[a-z]+$/.test(effort) ? effort : null;
	} catch {
		return null;
	}
}

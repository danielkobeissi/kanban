import { accessSync, constants, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";

function canAccessPath(path: string): boolean {
	try {
		accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function getWindowsExecutableCandidates(binary: string): string[] {
	const pathext = process.env.PATHEXT?.split(";").filter(Boolean) ?? [".COM", ".EXE", ".BAT", ".CMD"];
	const lowerBinary = binary.toLowerCase();
	if (pathext.some((extension) => lowerBinary.endsWith(extension.toLowerCase()))) {
		return [binary];
	}
	return [binary, ...pathext.map((extension) => `${binary}${extension}`)];
}

// On Windows a failed file check costs about 0.5 ms, and looking for every agent makes hundreds of
// them, which froze the runtime for 300 ms each time the settings were loaded. Listing the
// folders once takes about 10 ms. Kept just long enough to serve one round of lookups, so that a
// newly installed agent shows up right away.
const WINDOWS_PATH_LISTING_TTL_MS = 1_000;

interface WindowsPathListing {
	path: string;
	expiresAt: number;
	fileNames: Set<string>;
	/** Folders that exist but cannot be listed: their files are checked one by one. */
	unlistedDirectories: string[];
}

let windowsPathListing: WindowsPathListing | null = null;

function getWindowsPathListing(path: string): WindowsPathListing {
	if (windowsPathListing && windowsPathListing.path === path && Date.now() < windowsPathListing.expiresAt) {
		return windowsPathListing;
	}
	const fileNames = new Set<string>();
	const unlistedDirectories: string[] = [];
	for (const directory of new Set(path.split(delimiter).filter(Boolean))) {
		try {
			for (const fileName of readdirSync(directory)) {
				fileNames.add(fileName.toLowerCase());
			}
		} catch {
			if (canAccessPath(directory)) {
				unlistedDirectories.push(directory);
			}
		}
	}
	windowsPathListing = { path, expiresAt: Date.now() + WINDOWS_PATH_LISTING_TTL_MS, fileNames, unlistedDirectories };
	return windowsPathListing;
}

// Intentionally perform PATH inspection in-process instead of spawning `which`, `where`,
// `command -v`, or an interactive shell.
//
// Why this exists:
// Kanban is launched from the user's shell and inherits that shell's environment, including
// PATH and exported variables. For agent detection and other startup-time capability checks,
// the question we care about is "can the current Kanban process directly execute this binary
// from its inherited environment?" A direct PATH scan answers exactly that question.
//
// Why we do not delegate to shell commands:
// 1. Spawning helper commands like `which` or `where` adds unnecessary subprocess overhead
//    to hot paths such as loading runtime config.
// 2. Falling back to `zsh -ic 'command -v ...'` or similar is much worse because it can
//    trigger full interactive shell startup. On machines with heavy shell init like `conda`
//    or `nvm`, doing that repeatedly per task or per config read can freeze the runtime and
//    even make new terminal windows feel hung while the machine is saturated.
// 3. Depending on external lookup commands is also less robust than inspecting PATH directly.
//    For example, detection should not depend on `which` itself being available on PATH.
//
// Why this is acceptable:
// If a binary is only available after re-running shell init files, Kanban should treat it as
// unavailable for task-agent startup. That keeps behavior predictable and aligned with the
// environment the Kanban process already has, instead of silently relying on hidden shell
// side effects.
export function isBinaryAvailableOnPath(binary: string): boolean {
	const trimmed = binary.trim();
	if (!trimmed) {
		return false;
	}
	if (trimmed.includes("/") || trimmed.includes("\\")) {
		return canAccessPath(trimmed);
	}

	const pathEntries = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
	if (pathEntries.length === 0) {
		return false;
	}

	if (process.platform === "win32") {
		const candidates = getWindowsExecutableCandidates(trimmed);
		const { fileNames, unlistedDirectories } = getWindowsPathListing(process.env.PATH ?? "");
		return (
			candidates.some((candidate) => fileNames.has(candidate.toLowerCase())) ||
			unlistedDirectories.some((directory) =>
				candidates.some((candidate) => canAccessPath(join(directory, candidate))),
			)
		);
	}

	for (const entry of pathEntries) {
		if (canAccessPath(join(entry, trimmed))) {
			return true;
		}
	}
	return false;
}

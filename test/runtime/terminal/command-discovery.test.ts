import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isBinaryAvailableOnPath } from "../../../src/terminal/command-discovery";
import { createTempDir } from "../../utilities/temp-dir";

const BINARY = "kanban-test-agent";

function installBinary(directory: string): void {
	const filePath = join(directory, process.platform === "win32" ? `${BINARY}.CMD` : BINARY);
	writeFileSync(filePath, "");
	chmodSync(filePath, 0o755);
}

describe("isBinaryAvailableOnPath", () => {
	let directory: ReturnType<typeof createTempDir>;

	beforeEach(() => {
		directory = createTempDir("kanban-path-");
		vi.stubEnv("PATH", [join(directory.path, "missing"), directory.path].join(delimiter));
		vi.stubEnv("PATHEXT", ".COM;.EXE;.BAT;.CMD");
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		directory.cleanup();
	});

	it("finds a binary in a PATH folder", () => {
		installBinary(directory.path);

		expect(isBinaryAvailableOnPath(BINARY)).toBe(true);
		expect(isBinaryAvailableOnPath(`${BINARY}-other`)).toBe(false);
	});

	it("sees a newly installed binary shortly after a failed lookup", () => {
		vi.useFakeTimers();
		expect(isBinaryAvailableOnPath(BINARY)).toBe(false);

		installBinary(directory.path);
		vi.advanceTimersByTime(1_001);

		expect(isBinaryAvailableOnPath(BINARY)).toBe(true);
	});

	it("looks again when PATH changes", () => {
		const other = createTempDir("kanban-path-");
		try {
			installBinary(other.path);
			expect(isBinaryAvailableOnPath(BINARY)).toBe(false);

			vi.stubEnv("PATH", other.path);

			expect(isBinaryAvailableOnPath(BINARY)).toBe(true);
		} finally {
			other.cleanup();
		}
	});
});

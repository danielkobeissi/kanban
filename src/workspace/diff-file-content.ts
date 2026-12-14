// Diff views send whole file contents to the browser. Binary and very large files are replaced
// with a one-line note: a folder of videos otherwise made every "changes" request hundreds of MB.
import { readFile, stat } from "node:fs/promises";

const MAX_DIFF_FILE_BYTES = 1024 * 1024;
const BINARY_SNIFF_LENGTH = 8_000;

export interface DiffFileContent {
	text: string;
	/** True when `text` is a note standing in for the file's contents. */
	omitted: boolean;
}

function omittedContent(kind: "Binary" | "Large", bytes: number): DiffFileContent {
	const size = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
	return { text: `${kind} file (${size}), contents not shown.`, omitted: true };
}

export function toDiffFileContent(text: string): DiffFileContent {
	const bytes = Buffer.byteLength(text, "utf8");
	if (text.slice(0, BINARY_SNIFF_LENGTH).includes("\u0000")) {
		return omittedContent("Binary", bytes);
	}
	return bytes > MAX_DIFF_FILE_BYTES ? omittedContent("Large", bytes) : { text, omitted: false };
}

/** Reads a working tree file for a diff, without loading one that is too large to show. */
export async function readDiffFileContent(path: string): Promise<DiffFileContent | null> {
	try {
		const { size } = await stat(path);
		if (size > MAX_DIFF_FILE_BYTES) {
			return omittedContent("Large", size);
		}
		return toDiffFileContent(await readFile(path, "utf8"));
	} catch {
		return null;
	}
}

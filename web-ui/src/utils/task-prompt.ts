export interface InlineSuffixClampOptions {
	maxWidthPx: number;
	maxLines: number;
	suffix: string;
	measureText: (value: string) => number;
}

export interface InlineSuffixClampResult {
	text: string;
	isTruncated: boolean;
}

export const DEFAULT_TASK_PROMPT_LABEL_MAX_CHARS = 100;
const INITIAL_MEASURED_PIECE_LENGTH = 64;

export function normalizePromptForDisplay(prompt: string): string {
	return prompt.replaceAll(/\s+/g, " ").trim();
}

function stripOuterXmlTag(text: string): string {
	return text
		.replace(/^<[^>]+>/u, "")
		.replace(/<\/[^>]+>$/u, "")
		.trim();
}

export function getTaskPromptDescription(prompt: string, title: string): string {
	const normalizedPrompt = stripOuterXmlTag(normalizePromptForDisplay(prompt));
	const normalizedTitle = normalizePromptForDisplay(title);
	if (!normalizedPrompt) {
		return "";
	}
	if (!normalizedTitle) {
		return normalizedPrompt;
	}
	if (normalizedPrompt === normalizedTitle) {
		return "";
	}
	if (normalizedPrompt.startsWith(normalizedTitle)) {
		const remainder = normalizedPrompt
			.slice(normalizedTitle.length)
			.replace(/^[\s:;,.!?-]+/u, "")
			.trim();
		if (remainder.length > 0) {
			return remainder;
		}
	}
	return normalizedPrompt;
}

/** Wraps text into lines, stopping after `lineLimit` of them: a long prompt has far more than a card shows. */
function wrapTextByWidth(
	text: string,
	options: Pick<InlineSuffixClampOptions, "maxWidthPx" | "measureText">,
	lineLimit: number,
): string[] {
	const normalizedText = normalizePromptForDisplay(text);
	if (!normalizedText) {
		return [];
	}
	const maxWidth = Math.max(0, options.maxWidthPx);
	if (maxWidth <= 0) {
		return [normalizedText];
	}

	const lines: string[] = [];
	let startIndex = 0;

	while (startIndex < normalizedText.length && lines.length < lineLimit) {
		let low = startIndex + 1;
		// Widen from a short piece: measuring the whole rest of the text for every line is slow.
		let pieceLength = INITIAL_MEASURED_PIECE_LENGTH;
		while (
			startIndex + pieceLength < normalizedText.length &&
			options.measureText(normalizedText.slice(startIndex, startIndex + pieceLength)) <= maxWidth
		) {
			low = startIndex + pieceLength;
			pieceLength *= 2;
		}
		let high = Math.min(normalizedText.length, startIndex + pieceLength);
		let fitIndex = low;

		while (low <= high) {
			const middle = Math.floor((low + high) / 2);
			const candidate = normalizedText.slice(startIndex, middle);
			if (options.measureText(candidate) <= maxWidth) {
				fitIndex = middle;
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}

		let endIndex = fitIndex;
		if (endIndex < normalizedText.length) {
			const lastSpaceIndex = normalizedText.lastIndexOf(" ", endIndex - 1);
			if (lastSpaceIndex >= startIndex) {
				endIndex = lastSpaceIndex;
			}
		}

		const line = normalizedText.slice(startIndex, endIndex).trim();
		if (!line) {
			startIndex += 1;
			continue;
		}

		lines.push(line);
		startIndex = endIndex;
		while (normalizedText[startIndex] === " ") {
			startIndex += 1;
		}
	}

	return lines;
}

export function truncateTaskPromptLabel(prompt: string, maxChars = DEFAULT_TASK_PROMPT_LABEL_MAX_CHARS): string {
	if (maxChars <= 0) {
		return "";
	}
	const normalized = normalizePromptForDisplay(prompt);
	if (normalized.length <= maxChars) {
		return normalized;
	}
	const truncated = normalized.slice(0, maxChars).trimEnd();
	return `${truncated}…`;
}

export function clampTextWithInlineSuffix(text: string, options: InlineSuffixClampOptions): InlineSuffixClampResult {
	const normalizedText = normalizePromptForDisplay(text);
	if (!normalizedText) {
		return {
			text: "",
			isTruncated: false,
		};
	}

	if (options.maxLines <= 0 || options.maxWidthPx <= 0) {
		return {
			text: normalizedText,
			isTruncated: false,
		};
	}

	const lineLimit = options.maxLines + 1;
	const wrappedLines = wrapTextByWidth(normalizedText, options, lineLimit);
	if (wrappedLines.length <= options.maxLines) {
		return {
			text: normalizedText,
			isTruncated: false,
		};
	}

	// Text past the first line that does not fit cannot fit either. A line break drops at most one space.
	const wrappedLength = wrappedLines.reduce((total, line) => total + line.length + 1, 0);
	let low = 0;
	let high = Math.min(normalizedText.length, wrappedLength);
	let bestFitIndex = 0;

	while (low <= high) {
		const middle = Math.floor((low + high) / 2);
		const candidate = normalizedText.slice(0, middle).trimEnd();
		const lines = wrapTextByWidth(`${candidate}${options.suffix}`, options, lineLimit);
		if (lines.length <= options.maxLines) {
			bestFitIndex = middle;
			low = middle + 1;
		} else {
			high = middle - 1;
		}
	}

	let truncatedText = normalizedText.slice(0, bestFitIndex).trimEnd();
	if (bestFitIndex < normalizedText.length && normalizedText[bestFitIndex] !== " ") {
		const lastSpaceIndex = truncatedText.lastIndexOf(" ");
		if (lastSpaceIndex > 0) {
			truncatedText = truncatedText.slice(0, lastSpaceIndex).trimEnd();
		}
	}

	return {
		text: truncatedText,
		isTruncated: true,
	};
}

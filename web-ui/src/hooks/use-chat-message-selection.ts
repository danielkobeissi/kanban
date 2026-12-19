// Tracks text the user selected inside a single chat message, so a surface can offer to reply to it.
import type { QuotedMessage } from "@runtime-quoted-reply";
import { type RefObject, useCallback, useEffect, useState } from "react";

export interface ChatMessageSelection {
	quote: QuotedMessage;
	/** Viewport position of the top center of the selected text. */
	top: number;
	left: number;
}

const MESSAGE_SELECTOR = "[data-chat-message-role]";

function withoutWhitespace(text: string): string {
	return text.replace(/\s+/g, "");
}

function readSelection(container: HTMLElement | null): ChatMessageSelection | null {
	const selection = window.getSelection();
	if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
		return null;
	}
	const text = selection.toString().trim();
	const range = selection.getRangeAt(0);
	const startElement =
		range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
	const message = startElement?.closest<HTMLElement>(MESSAGE_SELECTOR);
	const role = message?.dataset.chatMessageRole;
	if (!text || !message || !container.contains(message) || (role !== "user" && role !== "assistant")) {
		return null;
	}
	const rangeInMessage = range.cloneRange();
	if (!message.contains(range.endContainer)) {
		// Triple-clicking a last paragraph ends the range at the start of the next message, which is fine.
		// Real text from another message is not: the quote names one author.
		rangeInMessage.setEnd(message, message.childNodes.length);
		if (withoutWhitespace(rangeInMessage.toString()) !== withoutWhitespace(range.toString())) {
			return null;
		}
	}
	const rect = rangeInMessage.getBoundingClientRect();
	return { quote: { role, text }, top: rect.top, left: rect.left + rect.width / 2 };
}

export function useChatMessageSelection(containerRef: RefObject<HTMLElement | null>): {
	selection: ChatMessageSelection | null;
	clearSelection: () => void;
} {
	const [selection, setSelection] = useState<ChatMessageSelection | null>(null);

	useEffect(() => {
		// Wait for the mouse button to come up, so nothing appears under the pointer mid-drag.
		let isPointerDown = false;
		const update = () => setSelection(readSelection(containerRef.current));
		const handlePointerDown = () => {
			isPointerDown = true;
		};
		const handlePointerUp = () => {
			isPointerDown = false;
			update();
		};
		const handleSelectionChange = () => {
			if (!isPointerDown) {
				update();
			}
		};
		const handleScroll = () => setSelection(null);
		document.addEventListener("pointerdown", handlePointerDown);
		document.addEventListener("pointerup", handlePointerUp);
		document.addEventListener("pointercancel", handlePointerUp);
		document.addEventListener("selectionchange", handleSelectionChange);
		document.addEventListener("scroll", handleScroll, true);
		return () => {
			document.removeEventListener("pointerdown", handlePointerDown);
			document.removeEventListener("pointerup", handlePointerUp);
			document.removeEventListener("pointercancel", handlePointerUp);
			document.removeEventListener("selectionchange", handleSelectionChange);
			document.removeEventListener("scroll", handleScroll, true);
		};
	}, [containerRef]);

	const clearSelection = useCallback(() => {
		window.getSelection()?.removeAllRanges();
		setSelection(null);
	}, []);

	return { selection, clearSelection };
}

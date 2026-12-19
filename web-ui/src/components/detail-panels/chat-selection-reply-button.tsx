import type { QuotedMessage } from "@runtime-quoted-reply";
import { Reply } from "lucide-react";
import type { ReactElement, RefObject } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { useChatMessageSelection } from "@/hooks/use-chat-message-selection";

/** Floats above text selected in a chat message and starts a reply that quotes it. */
export function ChatSelectionReplyButton({
	containerRef,
	onReply,
}: {
	containerRef: RefObject<HTMLElement | null>;
	onReply: (quote: QuotedMessage) => void;
}): ReactElement | null {
	const { selection, clearSelection } = useChatMessageSelection(containerRef);
	if (!selection) {
		return null;
	}
	return createPortal(
		<Button
			size="sm"
			icon={<Reply size={14} />}
			className="fixed z-50 -translate-x-1/2 -translate-y-full shadow-lg"
			style={{ top: Math.max(selection.top - 6, 32), left: selection.left }}
			// Pressing a button would otherwise drop the selection before the click arrives.
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => {
				onReply(selection.quote);
				clearSelection();
			}}
		>
			Reply
		</Button>,
		document.body,
	);
}

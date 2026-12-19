import type { QuotedMessage } from "@runtime-quoted-reply";
import type { ReactElement } from "react";

import { cn } from "@/components/ui/cn";

/** The earlier message a chat message replies to, shortened to a few lines. */
export function ChatMessageQuote({ quote, className }: { quote: QuotedMessage; className?: string }): ReactElement {
	return (
		<blockquote className={cn("m-0 min-w-0 border-l-2 border-border-bright pl-2 text-xs", className)}>
			<div className="text-text-tertiary">{quote.role === "user" ? "You" : "Agent"}</div>
			<div className="line-clamp-3 whitespace-pre-wrap break-words text-text-secondary" title={quote.text}>
				{quote.text}
			</div>
		</blockquote>
	);
}

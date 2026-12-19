export interface SendTerminalInputOptions {
	appendNewline?: boolean;
	mode?: "type" | "paste";
	preferTerminal?: boolean;
	/** Sent by the page itself, not typed by the user. */
	automated?: boolean;
}

import { KANBAN_CHAT_TITLE_MAX_LENGTH } from "@runtime-task-state";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

/** Takes the place of a chat's row in the history while its name is edited. */
export function KanbanChatRenameForm({
	initialName,
	onSave,
	onCancel,
}: {
	initialName: string;
	/** False when the name was not saved, which keeps the form open. */
	onSave: (name: string) => Promise<boolean>;
	onCancel: () => void;
}): React.ReactElement {
	const [name, setName] = useState(initialName);
	const [isSaving, setSaving] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const trimmedName = name.trim();

	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
	}, []);

	const handleSubmit = async () => {
		if (!trimmedName || isSaving) {
			return;
		}
		if (trimmedName === initialName) {
			onCancel();
			return;
		}
		setSaving(true);
		if (!(await onSave(trimmedName))) {
			setSaving(false);
		}
	};

	return (
		<form
			className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5"
			onSubmit={(event) => {
				event.preventDefault();
				void handleSubmit();
			}}
		>
			<input
				ref={inputRef}
				aria-label="Chat name"
				value={name}
				maxLength={KANBAN_CHAT_TITLE_MAX_LENGTH}
				onChange={(event) => setName(event.target.value)}
				className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary focus:border-border-focus focus:outline-none"
			/>
			<Button type="submit" variant="primary" size="sm" disabled={!trimmedName || isSaving}>
				Save
			</Button>
			<Button variant="ghost" size="sm" disabled={isSaving} onClick={onCancel}>
				Cancel
			</Button>
		</form>
	);
}

import { KANBAN_CHAT_GROUP_NAME_MAX_LENGTH } from "@runtime-task-state";
import { useEffect, useRef, useState } from "react";

import {
	getKanbanChatGroupColorClassName,
	KANBAN_CHAT_GROUP_COLORS,
} from "@/components/kanban-chats/kanban-chat-group-colors";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import type { RuntimeKanbanChatGroupColor } from "@/runtime/types";

const COLOR_CHOICES: Array<{ color: RuntimeKanbanChatGroupColor | null; label: string }> = [
	{ color: null, label: "No color" },
	...(Object.keys(KANBAN_CHAT_GROUP_COLORS) as RuntimeKanbanChatGroupColor[]).map((color) => ({
		color,
		label: KANBAN_CHAT_GROUP_COLORS[color].label,
	})),
];

/** Names and colors a new group, or one being edited. */
export function KanbanChatGroupForm({
	initialName = "",
	initialColor = null,
	hint,
	submitLabel,
	onSave,
	onCancel,
}: {
	initialName?: string;
	initialColor?: RuntimeKanbanChatGroupColor | null;
	hint?: string;
	submitLabel: string;
	/** False when the group was not saved, which keeps the form open. */
	onSave: (name: string, color: RuntimeKanbanChatGroupColor | null) => Promise<boolean>;
	onCancel: () => void;
}): React.ReactElement {
	const [name, setName] = useState(initialName);
	const [color, setColor] = useState(initialColor);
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
		setSaving(true);
		if (!(await onSave(trimmedName, color))) {
			setSaving(false);
		}
	};

	return (
		<form
			className="flex min-w-0 flex-1 flex-col gap-2 rounded-md border border-border bg-surface-0 p-2"
			onSubmit={(event) => {
				event.preventDefault();
				void handleSubmit();
			}}
		>
			{hint ? <p className="truncate text-xs text-text-secondary">{hint}</p> : null}
			<input
				ref={inputRef}
				aria-label="Group name"
				placeholder="Group name"
				value={name}
				maxLength={KANBAN_CHAT_GROUP_NAME_MAX_LENGTH}
				onChange={(event) => setName(event.target.value)}
				className="h-7 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none"
			/>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<fieldset className="flex items-center gap-2" aria-label="Group color">
					{COLOR_CHOICES.map((choice) => (
						<button
							key={choice.label}
							type="button"
							aria-label={choice.label}
							aria-pressed={choice.color === color}
							title={choice.label}
							onClick={() => setColor(choice.color)}
							className={cn(
								"size-4 rounded-full cursor-pointer",
								getKanbanChatGroupColorClassName(choice.color),
								choice.color === color && "ring-2 ring-border-focus ring-offset-2 ring-offset-surface-0",
							)}
						/>
					))}
				</fieldset>
				<div className="flex items-center gap-1">
					<Button type="submit" variant="primary" size="sm" disabled={!trimmedName || isSaving}>
						{submitLabel}
					</Button>
					<Button variant="ghost" size="sm" disabled={isSaving} onClick={onCancel}>
						Cancel
					</Button>
				</div>
			</div>
		</form>
	);
}

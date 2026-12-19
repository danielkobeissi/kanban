// Written out in full so Tailwind generates them.
const TASK_GROUP_COLOR_CLASS_NAMES = [
	"border-status-purple/30 bg-status-purple/10 text-status-purple",
	"border-status-cyan/30 bg-status-cyan/10 text-status-cyan",
	"border-status-lime/30 bg-status-lime/10 text-status-lime",
	"border-status-rose/30 bg-status-rose/10 text-status-rose",
] as const;

/** The same group always gets the same color, so its cards can be spotted across columns. */
export function getTaskGroupColorClassName(groupId: string): string {
	let hash = 0;
	for (const character of groupId) {
		hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
	}
	return TASK_GROUP_COLOR_CLASS_NAMES[hash % TASK_GROUP_COLOR_CLASS_NAMES.length] ?? TASK_GROUP_COLOR_CLASS_NAMES[0];
}

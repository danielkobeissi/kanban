import type { RuntimeKanbanChatGroupColor } from "@/runtime/types";

export const KANBAN_CHAT_GROUP_COLORS: Record<RuntimeKanbanChatGroupColor, { label: string; className: string }> = {
	blue: { label: "Blue", className: "bg-status-blue" },
	green: { label: "Green", className: "bg-status-green" },
	orange: { label: "Orange", className: "bg-status-orange" },
	red: { label: "Red", className: "bg-status-red" },
	purple: { label: "Purple", className: "bg-status-purple" },
};

export function getKanbanChatGroupColorClassName(color: RuntimeKanbanChatGroupColor | null): string {
	return color ? KANBAN_CHAT_GROUP_COLORS[color].className : "border border-border-bright";
}

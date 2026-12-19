import { Spinner } from "@/components/ui/spinner";
import type { KanbanChatStates } from "@/state/kanban-chat-states";

export function KanbanChatStateLabel({
	state,
}: {
	state: KanbanChatStates[string] | undefined;
}): React.ReactElement | null {
	if (state === "running") {
		return (
			<span className="flex shrink-0 items-center gap-1 text-xs font-normal text-status-blue">
				<Spinner size={12} /> Working
			</span>
		);
	}
	return state === "waiting" ? (
		<span className="shrink-0 text-xs font-normal text-status-orange">Waiting for you</span>
	) : null;
}

import * as RadixSwitch from "@radix-ui/react-switch";
import { useEffect, useState } from "react";

import { getRuntimeTrpcClient } from "@/runtime/trpc-client";

const LABEL = "Keep tasks moving";

/** The project's orchestrator switch. It applies at once, apart from the dialog's Save button. */
export function OrchestratorSettingsSection({ workspaceId }: { workspaceId: string | null }): React.ReactElement {
	const [enabled, setEnabled] = useState<boolean | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setEnabled(null);
		setError(null);
		if (!workspaceId) {
			return;
		}
		let isCurrent = true;
		getRuntimeTrpcClient(workspaceId)
			.runtime.getOrchestratorState.query()
			.then((state) => isCurrent && setEnabled(state.enabled))
			.catch((cause: unknown) => isCurrent && setError(cause instanceof Error ? cause.message : String(cause)));
		return () => {
			isCurrent = false;
		};
	}, [workspaceId]);

	const change = (next: boolean) => {
		const previous = enabled;
		setEnabled(next);
		setError(null);
		getRuntimeTrpcClient(workspaceId)
			.runtime.configureOrchestrator.mutate({ enabled: next })
			.then((state) => setEnabled(state.enabled))
			.catch((cause: unknown) => {
				setEnabled(previous);
				setError(cause instanceof Error ? cause.message : String(cause));
			});
	};

	return (
		<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-4">
			<div className="flex items-center gap-2">
				<RadixSwitch.Root
					aria-label={LABEL}
					checked={enabled === true}
					disabled={enabled === null}
					onCheckedChange={change}
					className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
				>
					<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
				</RadixSwitch.Root>
				<span className="text-[13px] font-medium text-text-primary">{LABEL}</span>
			</div>
			<p className="text-text-secondary text-[13px] mt-2 mb-0">
				When a started task stops without finishing, Kanban tells its agent to fix the problem and finish, then
				restarts it, then asks the Kanban Agent to help. After at most four attempts, or when only you can help, the
				card says what it needs from you. Kanban never approves permission prompts or moves a card to Done for this.
			</p>
			<p className="text-text-secondary text-[13px] mt-2 mb-0">
				{workspaceId
					? "This uses more tokens. It applies right away, to this project only."
					: "Open a project to change this."}
			</p>
			{error ? <p className="text-status-red text-[13px] mt-2 mb-0">{error}</p> : null}
		</div>
	);
}

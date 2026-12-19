// Edits one project's indications and scheduled instructions, opened from its card in the sidebar.
// It works for any project in the list, without switching the board to it.
import { BookKey, CalendarClock } from "lucide-react";
import type React from "react";
import { useState } from "react";

import {
	type ProjectIndicationKind,
	ProjectIndicationsSettingsSection,
} from "@/components/shared/project-indications-settings-section";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";

export function ProjectIndicationsDialog({
	projectId,
	projectName,
	kind,
	onClose,
}: {
	projectId: string;
	projectName: string;
	/** What the user came to add. A blank one is ready when the project has none yet. */
	kind: ProjectIndicationKind;
	onClose: () => void;
}): React.ReactElement {
	const [isDirty, setIsDirty] = useState(false);
	const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);
	const requestClose = () => {
		if (isDirty) {
			setIsConfirmingDiscard(true);
		} else {
			onClose();
		}
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					requestClose();
				}
			}}
			contentClassName="max-w-3xl!"
		>
			<DialogHeader
				title={`${kind === "schedule" ? "Scheduled instructions" : "Indications"}: ${projectName}`}
				icon={kind === "schedule" ? <CalendarClock size={16} /> : <BookKey size={16} />}
			/>
			<DialogBody>
				<ProjectIndicationsSettingsSection
					open
					workspaceId={projectId}
					disabled={false}
					startWith={kind}
					onDirtyChange={(dirty) => {
						setIsDirty(dirty);
						setIsConfirmingDiscard(false);
					}}
				/>
			</DialogBody>
			<DialogFooter>
				{isConfirmingDiscard ? (
					<>
						<span className="mr-auto self-center px-2 text-[12px] text-status-orange">
							Your unsaved changes will be lost.
						</span>
						<Button variant="default" size="sm" onClick={() => setIsConfirmingDiscard(false)}>
							Keep editing
						</Button>
						<Button variant="danger" size="sm" onClick={onClose}>
							Discard changes
						</Button>
					</>
				) : (
					<Button variant="default" size="sm" onClick={requestClose}>
						Close
					</Button>
				)}
			</DialogFooter>
		</Dialog>
	);
}

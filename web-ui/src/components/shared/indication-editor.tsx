import { KeyRound, Play, Plus, ShieldCheck, Trash2 } from "lucide-react";
import type React from "react";
import { useState } from "react";

import { IndicationScheduleEditor } from "@/components/shared/indication-schedule-editor";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { type IndicationDraft, type IndicationSecretDraft, nextDraftKey } from "@/hooks/use-project-indications";
import type { RuntimeIndicationAudience, RuntimeIndicationSecretCheckResponse } from "@/runtime/types";

const AUDIENCE_OPTIONS: ReadonlyArray<{ key: keyof RuntimeIndicationAudience; label: string }> = [
	{ key: "taskAgent", label: "Task agent" },
	{ key: "kanbanAgent", label: "Kanban Agent" },
	{ key: "planner", label: "Planner" },
	{ key: "reviewer", label: "Reviewer" },
];
const INPUT_CLASS =
	"rounded-md border border-border bg-surface-2 px-2 h-8 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40";

const VAULT_REFERENCE_HELP =
	"azure-keyvault://vault/secret · op://vault/item/field · vault://path#field · aws-sm://secret-id#key";

type SecretCheckState =
	| { status: "idle" }
	| { status: "checking" }
	| { status: "ok" }
	| { status: "error"; message: string };

function SecretRow({
	secret,
	disabled,
	onCheck,
	onChange,
	onRemove,
}: {
	secret: IndicationSecretDraft;
	disabled: boolean;
	/** Present when the secret is saved and unchanged, so the server can read it. */
	onCheck: (() => Promise<RuntimeIndicationSecretCheckResponse>) | null;
	onChange: (secret: IndicationSecretDraft) => void;
	onRemove: () => void;
}): React.ReactElement {
	const [check, setCheck] = useState<SecretCheckState>({ status: "idle" });
	const valuePlaceholder = secret.saved && secret.source === "local" ? "Saved. Type to replace." : "Value";
	const update = (next: IndicationSecretDraft) => {
		setCheck({ status: "idle" });
		onChange(next);
	};
	return (
		<div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-1 px-2 py-2">
			<div className="flex flex-wrap items-center gap-2">
				<KeyRound size={14} className="text-text-tertiary shrink-0" />
				<input
					value={secret.name}
					disabled={disabled || secret.saved}
					placeholder="NAME_OF_SECRET"
					aria-label="Secret name"
					spellCheck={false}
					onChange={(event) =>
						update({ ...secret, name: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/gu, "_") })
					}
					className={`${INPUT_CLASS} w-48 font-mono`}
				/>
				<NativeSelect
					size="sm"
					value={secret.kind}
					disabled={disabled}
					aria-label="Secret kind"
					onChange={(event) => update({ ...secret, kind: event.target.value === "file" ? "file" : "text" })}
				>
					<option value="text">Text (password, token)</option>
					<option value="file">File (SSH key)</option>
				</NativeSelect>
				<NativeSelect
					size="sm"
					value={secret.source}
					disabled={disabled}
					aria-label="Secret source"
					onChange={(event) => update({ ...secret, source: event.target.value === "vault" ? "vault" : "local" })}
				>
					<option value="local">Encrypted by Kanban</option>
					<option value="vault">From a vault</option>
				</NativeSelect>
				<input
					value={secret.description}
					disabled={disabled}
					placeholder="What it is for"
					aria-label="Secret description"
					onChange={(event) => update({ ...secret, description: event.target.value })}
					className={`${INPUT_CLASS} flex-1 min-w-40`}
				/>
				{onCheck ? (
					<Button
						variant="ghost"
						size="sm"
						icon={<ShieldCheck size={14} />}
						disabled={disabled || check.status === "checking"}
						onClick={() => {
							setCheck({ status: "checking" });
							void onCheck().then((result) =>
								setCheck(
									result.ok
										? { status: "ok" }
										: { status: "error", message: result.error ?? "The secret could not be read." },
								),
							);
						}}
					>
						Check
					</Button>
				) : null}
				<Button
					variant="ghost"
					size="sm"
					icon={<Trash2 size={14} />}
					disabled={disabled}
					aria-label="Remove secret"
					onClick={onRemove}
				/>
			</div>
			{secret.source === "vault" ? (
				<>
					<input
						value={secret.ref}
						disabled={disabled}
						placeholder="azure-keyvault://my-vault/prod-ssh-password"
						aria-label="Vault reference"
						spellCheck={false}
						onChange={(event) => update({ ...secret, ref: event.target.value })}
						className={`${INPUT_CLASS} w-full font-mono`}
					/>
					<p className="text-[11px] text-text-tertiary m-0">
						Read with the vault's own CLI (az, op, vault or aws), signed in as you, each time it is used. Kanban
						stores only this reference. {VAULT_REFERENCE_HELP}
					</p>
				</>
			) : secret.kind === "file" ? (
				<textarea
					value={secret.value}
					disabled={disabled}
					rows={secret.value ? 4 : 2}
					placeholder={valuePlaceholder}
					aria-label="Secret value"
					autoComplete="off"
					spellCheck={false}
					onChange={(event) => update({ ...secret, value: event.target.value })}
					className="w-full rounded-md border border-border bg-surface-2 px-2 py-1.5 text-[12px] text-text-primary font-mono placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40 resize-y [-webkit-text-security:disc]"
				/>
			) : (
				<input
					type="password"
					value={secret.value}
					disabled={disabled}
					placeholder={valuePlaceholder}
					aria-label="Secret value"
					autoComplete="new-password"
					onChange={(event) => update({ ...secret, value: event.target.value })}
					className={`${INPUT_CLASS} w-full`}
				/>
			)}
			{check.status === "ok" ? <p className="text-[11px] text-status-green m-0">Readable.</p> : null}
			{check.status === "error" ? <p className="text-[11px] text-status-red m-0">{check.message}</p> : null}
		</div>
	);
}

export function IndicationEditor({
	draft,
	disabled,
	canRunNow,
	lastRunLabel,
	onCheckSecret,
	onChange,
	onRemove,
	onRunNow,
}: {
	draft: IndicationDraft;
	disabled: boolean;
	/** Run now needs the indication to be saved with a schedule. */
	canRunNow: boolean;
	lastRunLabel: string | null;
	/** Present when the indication is saved and unchanged, so its secrets can be checked. */
	onCheckSecret: ((name: string) => Promise<RuntimeIndicationSecretCheckResponse>) | null;
	onChange: (draft: IndicationDraft) => void;
	onRemove: () => void;
	onRunNow: () => void;
}): React.ReactElement {
	const updateSecret = (key: string, next: IndicationSecretDraft | null) =>
		onChange({
			...draft,
			secrets: next
				? draft.secrets.map((secret) => (secret.key === key ? next : secret))
				: draft.secrets.filter((secret) => secret.key !== key),
		});
	return (
		<div className="rounded-lg border border-border bg-surface-0 px-4 py-3 mb-3 flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<input
					value={draft.title}
					disabled={disabled}
					placeholder="Title, e.g. Production server"
					aria-label="Indication title"
					onChange={(event) => onChange({ ...draft, title: event.target.value })}
					className={`${INPUT_CLASS} flex-1 font-semibold`}
				/>
				{draft.schedule ? (
					<Button
						variant="default"
						size="sm"
						icon={<Play size={14} />}
						disabled={disabled || !canRunNow}
						onClick={onRunNow}
					>
						Run now
					</Button>
				) : null}
				<Button
					variant="ghost"
					size="sm"
					icon={<Trash2 size={14} />}
					disabled={disabled}
					aria-label="Remove indication"
					onClick={onRemove}
				/>
			</div>
			<input
				value={draft.whenToUse}
				disabled={disabled}
				placeholder="When to use, e.g. deploying or debugging production"
				aria-label="When to use"
				onChange={(event) => onChange({ ...draft, whenToUse: event.target.value })}
				className={`${INPUT_CLASS} w-full`}
			/>
			<textarea
				value={draft.instructions}
				disabled={disabled}
				rows={4}
				spellCheck={false}
				placeholder={
					'Instructions in Markdown. Agents read these in clear: put passwords and keys in secrets below.\ne.g. Connect with: ssh -i "$PROD_SSH_KEY" deploy@prod.example.com'
				}
				aria-label="Instructions"
				onChange={(event) => onChange({ ...draft, instructions: event.target.value })}
				className="w-full rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px] text-text-primary font-mono placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40 resize-y"
			/>
			<div className="flex flex-wrap items-center gap-3 text-[12px] text-text-secondary">
				<span>Seen by:</span>
				{AUDIENCE_OPTIONS.map((option) => (
					<label key={option.key} className="flex items-center gap-1.5">
						<input
							type="checkbox"
							checked={draft.audience[option.key]}
							disabled={disabled}
							onChange={(event) =>
								onChange({ ...draft, audience: { ...draft.audience, [option.key]: event.target.checked } })
							}
						/>
						{option.label}
					</label>
				))}
			</div>
			{draft.secrets.map((secret) => (
				<SecretRow
					key={secret.key}
					secret={secret}
					disabled={disabled}
					onCheck={onCheckSecret && secret.saved ? () => onCheckSecret(secret.name) : null}
					onChange={(next) => updateSecret(secret.key, next)}
					onRemove={() => updateSecret(secret.key, null)}
				/>
			))}
			<div className="flex items-center justify-between gap-2">
				<Button
					variant="ghost"
					size="sm"
					icon={<Plus size={14} />}
					disabled={disabled}
					onClick={() =>
						onChange({
							...draft,
							secrets: [
								...draft.secrets,
								{
									key: nextDraftKey("secret"),
									name: "",
									description: "",
									kind: "text",
									source: "local",
									ref: "",
									value: "",
									saved: false,
								},
							],
						})
					}
				>
					Add secret
				</Button>
				{draft.secrets.length > 0 ? (
					<label className="flex items-center gap-1.5 text-[12px] text-text-secondary">
						<input
							type="checkbox"
							checked={draft.requireApproval}
							disabled={disabled}
							onChange={(event) => onChange({ ...draft, requireApproval: event.target.checked })}
						/>
						Ask me before each command that uses these secrets
					</label>
				) : null}
				{draft.secrets.length > 0 && !draft.audience.taskAgent && !draft.audience.kanbanAgent ? (
					<span className="text-[11px] text-status-orange">
						Only the task agent or Kanban Agent can use secrets.
					</span>
				) : null}
			</div>
			<IndicationScheduleEditor
				schedule={draft.schedule}
				fallbackPrompt={draft.instructions}
				disabled={disabled}
				onChange={(schedule) => onChange({ ...draft, schedule })}
			/>
			{lastRunLabel ? <p className="text-[11px] text-text-tertiary m-0">{lastRunLabel}</p> : null}
		</div>
	);
}

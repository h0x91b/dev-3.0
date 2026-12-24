import { useId, useState } from "react";
import { DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, type Dev3Mode } from "../../shared/dev3-agent";
import { useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

interface Props {
	mode: Dev3Mode;
	/** The chat works on someone else's code: the hint says what Bypass means there. */
	foreignCode?: boolean;
	onMode: (mode: Dev3Mode) => Promise<void>;
}

export function HarnessPermissions({ mode, foreignCode, onMode }: Props) {
	const t = useT();
	const id = useId();
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const choose = async (next: Dev3Mode) => {
		if (saving || next === mode) return;
		setSaving(true);
		setFailed(false);
		try {
			await onMode(next);
		} catch {
			setFailed(true);
		} finally {
			setSaving(false);
		}
	};
	// Arrow keys navigate the popover. Only an explicit press changes tool permissions.
	return (
		<div role="group" aria-labelledby={id} aria-describedby={`${id}-hint`} aria-busy={saving}>
			<div className="popover-title" id={id}>{t("harness.permissions")}</div>
			<div className="mx-1.5 grid grid-cols-2 gap-1.5">
				{([DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK] as const).map((value) => {
					const active = mode === value;
					const ask = value === DEV3_MODE_ASK_CHANGES;
					return (
						<button
							key={value}
							type="button"
							data-popover-keep-open
							aria-pressed={active}
							aria-disabled={saving}
							className={`!min-h-10 !justify-center !gap-1.5 !rounded-lg !border !border-solid !px-1.5 !py-1.5 !text-center !text-xs font-medium !leading-snug aria-disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${POPOVER_TOUCH_TARGET} ${active ? "!border-accent/60 !bg-accent/15 !text-accent" : "!border-edge hover:!border-edge-active hover:!bg-overlay-hover"}`}
							onClick={() => void choose(value)}
						>
							{active ? (
								<svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 16 16">
									<circle cx="8" cy="8" r="7" fill="currentColor" />
									<path d="m5 8 2 2 4-4" fill="none" stroke="rgb(var(--surface-overlay))" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
								</svg>
							) : <span aria-hidden="true" className="size-3.5 shrink-0 rounded-full border border-fg-muted" />}
							<span className="min-w-0 text-balance [overflow-wrap:anywhere]">{t(ask ? "harness.permissionsAsk" : "harness.permissionsBypass")}</span>
						</button>
					);
				})}
			</div>
			<p id={`${id}-hint`} className="flex items-start gap-1.5 px-2.5 pb-1 pt-2 text-xs leading-normal text-fg-2 text-pretty">
				<HarnessIcon name="shield-question" className="mt-0.5 size-3.5 shrink-0" />
				<span>{t("harness.permissionsHint")}{foreignCode && ` ${t("harness.permissionsForeign")}`}</span>
			</p>
			{failed && <p role="alert" className="px-2.5 py-1 text-xs text-danger">{t("harness.permissionsFailed")}</p>}
		</div>
	);
}

import { useId, useState } from "react";
import { DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, type Dev3Mode } from "../../shared/dev3-agent";
import { useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

interface Props {
	mode: Dev3Mode;
	locked?: boolean;
	onMode: (mode: Dev3Mode) => Promise<void>;
}

export function HarnessPermissions({ mode, locked, onMode }: Props) {
	const t = useT();
	const id = useId();
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const choose = async (next: Dev3Mode) => {
		if (locked || saving || next === mode) return;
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
			{([DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK] as const).map((value) => (
				<button
					key={value}
					type="button"
					data-popover-keep-open
					aria-pressed={mode === value}
					aria-disabled={locked || saving}
					className={`!min-h-[34px] !py-1.5 aria-disabled:cursor-default ${POPOVER_TOUCH_TARGET} ${mode === value ? "font-medium text-fg" : "text-fg-2"}`}
					onClick={() => void choose(value)}
				>
					{t(value === DEV3_MODE_NEVER_ASK ? "harness.permissionsBypass" : "harness.permissionsAsk")}
					{mode === value && <HarnessIcon name="check-check" className="ms-auto size-3 shrink-0 text-accent" />}
				</button>
			))}
			<p id={`${id}-hint`} className="px-2.5 py-1 text-xs text-fg-2 text-pretty">
				{t(locked ? "harness.permissionsLocked" : "harness.permissionsHint")}
			</p>
			{failed && <p role="alert" className="px-2.5 py-1 text-xs text-danger">{t("harness.permissionsFailed")}</p>}
		</div>
	);
}

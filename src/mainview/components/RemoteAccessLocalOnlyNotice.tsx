import { useT } from "../i18n";

/** Why the window offers no local address while the app is kept off the local network. */
export default function RemoteAccessLocalOnlyNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
	const t = useT();
	return (
		<div data-testid="remote-access-local-only" className="text-left space-y-2 rounded-lg bg-base px-3 py-2.5">
			<p className="text-fg text-sm">{t("remote.localOnly")}</p>
			<button
				type="button"
				data-testid="remote-access-local-only-settings-link"
				onClick={onOpenSettings}
				className="block min-h-6 text-xs text-accent hover:text-accent-emphasis transition-colors"
			>
				{t("remote.localOnlySettingsLink")}
			</button>
		</div>
	);
}

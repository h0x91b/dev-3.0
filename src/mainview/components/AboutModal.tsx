import { useEffect, useState } from "react";
import { BUILD_COMMIT } from "../../shared/build-info.generated";
import type { RuntimeVersions } from "../../shared/types";
import { api } from "../rpc";
import { useT } from "../i18n";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useEscapeKey } from "../hooks/useEscapeKey";
import CanaryBadge from "./CanaryBadge";

interface AboutModalProps {
	version: string;
	/**
	 * The channel baked into the running bundle. A canary install and the stable release of
	 * the same version report the SAME version string here — the bundle's version.json never
	 * carries the `+canary.<sha>` suffix, because `dev3 doctor` compares it against the CLI
	 * version by string equality. So this is the only thing that tells them apart.
	 */
	buildChannel?: string | null;
	onClose: () => void;
}

// Product names and versions are not translated. The no-break space keeps each
// name with its version, so a narrow dialog wraps only between pieces.
function formatRuntimeVersions(v: RuntimeVersions): string {
	const parts = [`Bun\u00a0${v.bun}`];
	if (v.electrobun) parts.push(`Electrobun\u00a0${v.electrobun}`);
	if (v.tmux) parts.push(`tmux\u00a0${v.tmux}`);
	return parts.join(" · ");
}

/**
 * In-app About dialog — replaces the native `Utils.showMessageBox` About box so
 * it renders in both the Electrobun desktop shell and remote/browser mode.
 */
export default function AboutModal({ version, buildChannel, onClose }: AboutModalProps) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeKey(onClose);
	const [runtime, setRuntime] = useState<RuntimeVersions | null>(null);
	useEffect(() => {
		let live = true;
		api.request.getRuntimeVersions()
			.then((v) => { if (live) setRuntime(v); })
			.catch((err) => console.warn("[about] getRuntimeVersions failed", err));
		return () => { live = false; };
	}, []);
	return (
		<div
			className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="about-dialog-title"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[24rem] p-6 space-y-2 text-center outline-none"
			>
				<div
					className="text-accent text-4xl leading-none"
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{"\uf489"}
				</div>
				<h2 id="about-dialog-title" className="text-fg text-lg font-semibold">dev-3.0</h2>
				<p className="text-fg-3 text-xs font-mono flex items-center justify-center gap-1.5 flex-wrap">
					{t("about.version", { version })}
					{buildChannel === "canary" && <CanaryBadge sha={BUILD_COMMIT} />}
				</p>
				{/* min-h holds the line's space while the probe runs, so the dialog does not shift. */}
				<p className="text-fg-muted text-xs font-mono min-h-4">{runtime && formatRuntimeVersions(runtime)}</p>
				<p className="text-fg-2 text-sm pt-1">{t("about.tagline")}</p>
				<p className="text-fg-muted text-xs">{t("about.builtWith")}</p>
				<div className="flex justify-center gap-2 pt-3">
					<button
						type="button"
						onClick={() => window.open("https://h0x91b.github.io/dev-3.0/", "_blank")}
						className="px-4 py-2 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors"
					>
						{t("about.website")}
					</button>
					<button
						type="button"
						onClick={onClose}
						className="px-4 py-2 text-sm rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors"
					>
						{t("about.close")}
					</button>
				</div>
			</div>
		</div>
	);
}

import { useEffect } from "react";
import type { TFunction } from "../i18n";
import { maybeShowRunningPeerNotice } from "../utils/runningPeerNotice";

/** Raises the other-build warning once, a beat after the app settles. */
export default function RunningPeerNotice({ t }: { t: TFunction }) {
	useEffect(() => {
		const timer = setTimeout(() => void maybeShowRunningPeerNotice(t), 1_000);
		return () => clearTimeout(timer);
	}, [t]);

	return null;
}

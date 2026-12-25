import { useEffect, useState } from "react";
import { api } from "../rpc";

/** The host's platform decides it, so one answer holds for the app's life. A failed read is asked again. */
let answer: Promise<boolean> | null = null;

function hostHasTmux(): Promise<boolean> {
	answer ??= api.request.getNativeTerminalAvailability().then(
		(availability) => availability.tmuxSupported,
		() => {
			answer = null;
			return true;
		},
	);
	return answer;
}

/** False on a Windows host, whatever machine the browser runs on. True until the host answers. */
export function useHostTmux(enabled: boolean): boolean {
	const [supported, setSupported] = useState(true);
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		void hostHasTmux().then((value) => { if (live) setSupported(value); });
		return () => { live = false; };
	}, [enabled]);
	return supported;
}

/** @internal Tests only. */
export function _resetHostTmuxForTests(): void {
	answer = null;
}

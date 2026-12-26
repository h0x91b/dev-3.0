import { useCallback } from "react";
import { useLocale, useT } from "../i18n";

/**
 * Says a `ps` CPU figure (100 = one full core) as cores: "10.3 cores". The one unit for work inside the machine;
 * a sum such as 1032% reads like a fault.
 */
export function useCores(): (cpu: number) => string {
	const t = useT();
	const [locale] = useLocale();
	return useCallback(
		(cpu) => {
			const cores = Math.round(cpu / 10) / 10;
			const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
			if (cpu > 0 && cores === 0) return t.plural("resources.cores", 0.1, { count: `<${number.format(0.1)}` });
			return t.plural("resources.cores", cores, { count: number.format(cores) });
		},
		[t, locale],
	);
}

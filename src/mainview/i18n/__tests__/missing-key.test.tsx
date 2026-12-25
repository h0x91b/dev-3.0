// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { render, screen } from "@testing-library/react";
import { I18nProvider, useT } from "../context";
import { type Locale } from "../types";
import type { TranslationKey } from "../translations/en";

/** Keys that deliberately exist in no locale, so the fallback is the only path. */
const NOWHERE = "kanban.deliberatelyMissingKey" as TranslationKey;
const NOWHERE_PLURAL = "kanban.deliberatelyMissingPlural";

function Probe({ render: how }: { render: (t: ReturnType<typeof useT>) => string }) {
	const t = useT();
	return <div data-testid="out">{how(t)}</div>;
}

function shown(
	how: (t: ReturnType<typeof useT>) => string,
	locale: Locale = "en",
): string {
	localStorage.setItem("dev3-locale", locale);
	const { unmount } = render(
		<I18nProvider>
			<Probe render={how} />
		</I18nProvider>,
	);
	const text = screen.getByTestId("out").textContent ?? "";
	unmount();
	return text;
}

describe("t() with a missing key", () => {
	it("renders the marked key instead of the bare key", () => {
		expect(shown((t) => t(NOWHERE))).toBe("⟦kanban.deliberatelyMissingKey⟧");
	});
});

describe("t.plural() with a missing base key", () => {
	it("marks the key and keeps the resolved suffix, so the form is visible", () => {
		expect(shown((t) => t.plural(NOWHERE_PLURAL, 1))).toBe(
			"⟦kanban.deliberatelyMissingPlural_one⟧",
		);
		expect(shown((t) => t.plural(NOWHERE_PLURAL, 5))).toBe(
			"⟦kanban.deliberatelyMissingPlural_other⟧",
		);
	});
});

describe("warnMissingKey", () => {
	/** Fresh module each time: the dedupe set is module-level by design. */
	async function fresh() {
		vi.resetModules();
		return (await import("../missing-key")).warnMissingKey;
	}

	it("warns once per locale+key+reason, not on every render", async () => {
		const warnMissingKey = await fresh();
		const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
		warnMissingKey("kanban.foo", "ru", "missing");
		warnMissingKey("kanban.foo", "ru", "missing");
		warnMissingKey("kanban.foo", "ru", "missing");
		expect(spy).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});
});

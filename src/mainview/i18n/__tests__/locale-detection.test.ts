/**
 * Which language a brand-new install opens in.
 *
 * It used to be English for everyone, so a Russian- or Spanish-speaking newcomer
 * had to already know that Settings → Appearance → Language existed before they
 * could find out the app was translated at all.
 */
import { resolveInitialLocale } from "../context";

function setLanguages(languages: string[] | undefined, language?: string) {
	Object.defineProperty(window, "navigator", {
		configurable: true,
		value: { ...window.navigator, languages, language },
	});
}

beforeEach(() => {
	localStorage.clear();
});

describe("resolveInitialLocale", () => {
	it("honours an explicit choice over anything the system asks for", () => {
		localStorage.setItem("dev3-locale", "en");
		setLanguages(["ru-RU", "ru"]);
		expect(resolveInitialLocale()).toBe("en");
	});

	it("takes the first language it speaks, in the user's own order", () => {
		// A machine set to German-then-Spanish should be Spanish, not English.
		setLanguages(["de-DE", "es-ES", "en-US"]);
		expect(resolveInitialLocale()).toBe("es");
	});

	it("falls back to English for a language we do not ship", () => {
		setLanguages(["de-DE", "fr"]);
		expect(resolveInitialLocale()).toBe("en");
	});
});

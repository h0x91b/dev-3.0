import { act, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import en from "../../i18n/translations/en";
import type { SlotEntry } from "../../plugins/slot-registry";
import { type SettingsSectionItem } from "../registry";
import { SettingsCategoryPage, useRegisteredSettingsSections } from "../SettingsCategoryPage";
import { getAppRoot } from "../../plugins/root";

vi.mock("../../rpc", () => ({ isElectrobun: false, api: { request: {} } }));

describe("SettingsCategoryPage", () => {
	const ctx = {} as Context;
	function section(id: string, region: SettingsSectionItem["region"], component: SettingsSectionItem["component"]): SlotEntry<SettingsSectionItem> {
		return { ctx, def: { id, region, order: 0, entries: [], component } };
	}

	it("isolates a section that throws: a notice in its place, its neighbours intact", () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		function Broken(): never {
			throw new Error("boom");
		}
		render(
			<I18nProvider>
				<SettingsCategoryPage
					region="system"
					sections={[
						section("builtin:a", "system", () => <p>before</p>),
						section("builtin:broken", "system", Broken),
						section("builtin:c", "system", () => <p>after</p>),
					]}
				/>
			</I18nProvider>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(en["settings.sectionCrashed"]);
		expect(screen.getByText("before")).toBeInTheDocument();
		expect(screen.getByText("after")).toBeInTheDocument();
	});

	it("drops an extension's section that throws, with no inline notice (bible §5.12)", () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		function Broken(): never {
			throw new Error("boom");
		}
		render(
			<I18nProvider>
				<SettingsCategoryPage
					region="system"
					sections={[section("builtin:a", "system", () => <p>before</p>), section("some-ext:broken", "system", Broken)]}
				/>
			</I18nProvider>,
		);
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByText("before")).toBeInTheDocument();
	});
});

describe("settingsSections dispose", () => {
	// GlobalSettings and ProjectSettings wire the page exactly like this: the live registry into the page.
	function LivePage() {
		return <SettingsCategoryPage region="projectSettings.global" sections={useRegisteredSettingsSections()} />;
	}

	it("[dispose] removes a plugin's section from the open page when the plugin unloads, keeping the rest", async () => {
		const register = (name: string, id: string, text: string) =>
			getAppRoot().plugin({
				name,
				inject: ["settingsSections"],
				apply(ctx: Context) {
					ctx.settingsSections.register({ id, region: "projectSettings.global", order: 0, entries: [], component: () => <p>{text}</p> });
				},
			});
		const staying = register("staying-section", "staying:section", "stays");
		const leaving = register("leaving-section", "leaving:section", "leaves");
		try {
			await act(async () => {
				await Promise.all([staying, leaving]);
			});
			render(<I18nProvider><LivePage /></I18nProvider>);
			expect(screen.getByText("leaves")).toBeInTheDocument();
			await act(async () => {
				await leaving.dispose();
			});
			expect(screen.queryByText("leaves")).toBeNull();
			expect(screen.getByText("stays")).toBeInTheDocument();
			expect(screen.queryByRole("alert")).toBeNull();
		} finally {
			// This file shares one root across tests: a failed assertion must not leak the probes.
			await Promise.all([staying.dispose(), leaving.dispose()]);
		}
	});
});


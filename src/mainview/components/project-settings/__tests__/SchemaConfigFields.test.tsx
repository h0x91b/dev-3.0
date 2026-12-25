import { describe, it, expect, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

vi.mock("../../../rpc", () => ({ api: { request: {} } }));
vi.mock("../../../i18n", () => ({
	useT: () => Object.assign((key: string) => key, { plural: (key: string) => key }),
}));

// Turn one field generic, as a freshly added schema field would be.
vi.mock("../../../../shared/config-schema", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../../shared/config-schema")>();
	return { ...actual, fieldUi: (key: string) => (key === "defaultCompareRefMode" ? "generic" : actual.fieldUi(key as never)) };
});

import { ConfigForm } from "../ConfigForm";

function renderForm(onChange = vi.fn(), showPersonalClonePaths = true) {
	return render(
		<ConfigForm config={{ sparseCheckoutEnabled: true }} onChange={onChange} projectId="p" envStorageScope="local" showPersonalClonePaths={showPersonalClonePaths} />,
	);
}

describe("Project Settings follows the config schema", () => {
	it("keeps the personal clone list off a form that edits a committed file", () => {
		const { container } = renderForm(vi.fn(), false);
		expect(container.querySelector('[data-config-keys="extraClonePaths"]')).toBeNull();
	});

	it("renders a generic field from its schema and saves its value", () => {
		const onChange = vi.fn();
		const { container } = renderForm(onChange);
		const field = container.querySelector('[data-config-keys="defaultCompareRefMode"]')!;
		expect(field.textContent).toContain("defaultCompareRefMode");
		const select = field.querySelector("select")!;
		expect([...select.options].map((o) => o.value)).toEqual(["", "remote", "local"]);
		fireEvent.change(select, { target: { value: "local" } });
		expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ defaultCompareRefMode: "local" }));
	});
});

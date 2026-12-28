import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

vi.mock("../../../rpc", () => ({
	api: { request: { listAwsProfiles: vi.fn(async () => ({ profiles: [{ name: "team-aws", region: "eu-west-1" }], source: { kind: "default" } })) } },
}));

import AwsProfilesEditor from "../AwsProfilesEditor";
import { I18nProvider, useT } from "../../../i18n";
import type { BedrockProfile } from "../../../../shared/types";

type State = { profiles?: BedrockProfile[]; defaultProfile?: string };

function Harness({ initial, onState }: { initial: State; onState: (s: State) => void }) {
	const [state, setState] = useState<State>(initial);
	const t = useT();
	return (
		<AwsProfilesEditor
			t={t}
			profiles={state.profiles}
			defaultProfile={state.defaultProfile}
			onChange={(patch) => {
				const next = { ...state, ...patch };
				setState(next);
				onState(next);
			}}
		/>
	);
}

const renderEditor = (initial: State, onState = vi.fn()) => {
	render(<I18nProvider><Harness initial={initial} onState={onState} /></I18nProvider>);
	return onState;
};

describe("AwsProfilesEditor", () => {
	it("blanking the default's name drops the default, so a blank row cannot inherit it", () => {
		const onState = renderEditor({ profiles: [{ name: "og", awsProfile: "a" }, { name: "", awsProfile: "" }], defaultProfile: "og" });
		const names = screen.getAllByLabelText("Name") as HTMLInputElement[];
		fireEvent.change(names[0], { target: { value: "" } });
		expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ defaultProfile: undefined }));
		fireEvent.change(names[1], { target: { value: "x" } });
		expect(onState.mock.calls[onState.mock.calls.length - 1][0].defaultProfile).toBeUndefined();
	});

	it("fills a new row's name and region from the AWS profile picked for it", async () => {
		const onState = renderEditor({ profiles: [{ name: "", awsProfile: "" }] });
		fireEvent.click(screen.getByRole("button", { name: /^AWS profile/ }));
		fireEvent.click(await screen.findByRole("option", { name: "team-aws" }));
		expect(onState).toHaveBeenLastCalledWith({ profiles: [{ name: "team-aws", awsProfile: "team-aws", region: "eu-west-1" }] });
	});

	it("never leaves another account's region, files or name on a row whose profile changed", async () => {
		const onState = renderEditor({ profiles: [{ name: "old", awsProfile: "old", region: "us-east-1", awsFiles: { AWS_CONFIG_FILE: "/other/config" } }, { name: "team-aws", awsProfile: "x" }] });
		fireEvent.click(screen.getAllByRole("button", { name: /^AWS profile/ })[0]);
		fireEvent.click(await screen.findByRole("option", { name: "team-aws" }));
		expect(onState.mock.calls[onState.mock.calls.length - 1][0].profiles[0]).toEqual({ name: "team-aws (2)", awsProfile: "team-aws", region: "eu-west-1" });
	});
});

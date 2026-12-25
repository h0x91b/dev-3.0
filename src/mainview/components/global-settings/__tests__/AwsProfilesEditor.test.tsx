import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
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
});

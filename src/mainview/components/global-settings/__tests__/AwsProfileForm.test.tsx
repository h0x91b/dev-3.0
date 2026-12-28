import { fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../../rpc", () => ({
	api: { request: { listAwsProfiles: vi.fn(async () => ({ profiles: [{ name: "work", region: "eu-west-1" }], source: { kind: "default" } })) } },
}));

import { I18nProvider, useT } from "../../../i18n";
import AwsProfileForm from "../AwsProfileForm";

function Form({ onAnswer }: { onAnswer: (value: string, env: Record<string, string>, name: string) => void }) {
	return <AwsProfileForm named submitLabel="Add" onAnswer={onAnswer} t={useT()} />;
}

it("sends a name only when the user typed one, so an account already on the profile keeps its own", async () => {
	const onAnswer = vi.fn();
	render(<I18nProvider><Form onAnswer={onAnswer} /></I18nProvider>);
	fireEvent.click(await screen.findByRole("button", { name: /profile/i }));
	fireEvent.click(await screen.findByRole("option", { name: /work/ }));
	fireEvent.click(screen.getByRole("button", { name: "Add" }));
	expect(onAnswer).toHaveBeenLastCalledWith("work", expect.anything(), "");
	fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client A" } });
	fireEvent.click(screen.getByRole("button", { name: "Add" }));
	expect(onAnswer).toHaveBeenLastCalledWith("work", expect.anything(), "Client A");
});

it("blurs the AWS profile in streamer mode, picked or typed", async () => {
	render(<I18nProvider><Form onAnswer={() => {}} /></I18nProvider>);
	const trigger = await screen.findByRole("button", { name: /profile/i });
	fireEvent.click(trigger);
	expect(within(await screen.findByRole("option", { name: /work/ })).getByText("work").closest(".streamer-private")).not.toBeNull();
	fireEvent.click(screen.getByRole("option", { name: /work/ }));
	expect(within(trigger).getByText("work").closest(".streamer-private")).not.toBeNull();
	fireEvent.click(trigger);
	fireEvent.change(screen.getByRole("combobox"), { target: { value: "client-x" } });
	const typed = screen.getByRole("option", { name: /client-x/ });
	expect(typed.querySelector(".streamer-private")).not.toBeNull();
	fireEvent.click(typed);
	expect(within(trigger).getByText("client-x").closest(".streamer-private")).not.toBeNull();
});

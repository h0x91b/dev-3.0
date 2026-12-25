import { artifactPopupMayOpen } from "../artifact-popup-gate";
import { claimPopup } from "../popup-presence";
import { resetTaskDocksForTests, setTaskDockSeat } from "../task-panels/dock-store";

const owner = {};

function workspace(question = ""): void {
	document.body.innerHTML = `<div data-task-workspace="t1"><textarea>draft</textarea>${question && `<div data-decision-panel="q1">${question}</div>`}</div>`;
}

describe("artifactPopupMayOpen", () => {
	beforeEach(() => {
		resetTaskDocksForTests();
		setTaskDockSeat("t1", owner, null, { dockable: true });
		workspace();
	});
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("opens over a quiet chat, and never for a task that is not on screen", () => {
		expect(artifactPopupMayOpen("t1")).toBe(true);
		expect(artifactPopupMayOpen("t2")).toBe(false);
	});

	it("waits under an open popup", () => {
		const release = claimPopup();
		expect(artifactPopupMayOpen("t1")).toBe(false);
		release();
		expect(artifactPopupMayOpen("t1")).toBe(true);
	});

	it("waits while a question is being answered, not merely because one is there", () => {
		workspace('<input type="radio"><textarea></textarea><button>Send</button>');
		expect(artifactPopupMayOpen("t1")).toBe(true);
		workspace('<input type="radio" checked>');
		expect(artifactPopupMayOpen("t1")).toBe(false);
		workspace("<textarea>Neither, because</textarea>");
		expect(artifactPopupMayOpen("t1")).toBe(false);
		workspace("<button>Send</button>");
		document.querySelector("button")!.focus();
		expect(artifactPopupMayOpen("t1")).toBe(false);
	});
});

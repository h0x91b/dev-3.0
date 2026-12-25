import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/live-artifact-server`);

vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));

import { createLiveFetch } from "../live-artifact-server";

const PORT = 47001;
const TOKEN = "abcdefghijklmnopqrstuvwx";
const PAGE_DIR = `${TEST_HOME}/page`;
const project = { id: "p1", path: "/tmp/live-server-proj" } as Project;
let task: Task;
let seq = 0;
const sendToAgent = vi.fn(async () => undefined);

const fetchLive = createLiveFetch({
	port: () => PORT,
	resolveToken: async (token) => (token === TOKEN ? { project, task } : null),
	sendToAgent,
});

function get(path: string, headers: Record<string, string> = {}) {
	return fetchLive(new Request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } }));
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
	return fetchLive(new Request(`http://127.0.0.1:${PORT}${path}`, {
		method: "POST",
		body: JSON.stringify(body),
		headers: { host: `127.0.0.1:${PORT}`, "content-type": "application/json", ...headers },
	}));
}

afterAll(() => rmSync(TEST_HOME, { recursive: true, force: true }));

beforeEach(() => {
	sendToAgent.mockClear();
	mkdirSync(PAGE_DIR, { recursive: true });
	writeFileSync(`${PAGE_DIR}/index.html`, "<!doctype html><html><head><title>t</title></head><body>hi</body></html>");
	writeFileSync(`${PAGE_DIR}/app.css`, "body{}");
	task = {
		id: `00000000-0000-4000-a000-${String(++seq).padStart(12, "0")}`,
		status: "in-progress",
		liveArtifact: {
			pageRev: 7,
			createdAt: 1,
			updatedAt: 1,
			page: {
				id: "a", kind: "html", title: "Board", name: "index.html", storedPath: `${PAGE_DIR}/index.html`, originalPath: "/x", bytes: 1, createdAt: 1,
				assets: [{ name: "app.css", storedPath: `${PAGE_DIR}/app.css`, originalPath: "/x/app.css", mime: "text/css", bytes: 6 }],
			},
		},
	} as Task;
});

describe("live server guards", () => {
	it("refuses a Host it is not (DNS rebinding)", async () => {
		expect((await get(`/${TOKEN}/`, { host: `evil.example:${PORT}` })).status).toBe(421);
	});

	it("does not tell a wrong token from a missing page, and answers the favicon request quietly", async () => {
		expect((await get("/nope/")).status).toBe(404);
		expect((await get("/bcdefghijklmnopqrstuvwxy/")).status).toBe(404);
		// The browser's own favicon request is answered quietly.
		expect((await get("/favicon.ico")).status).toBe(204);
	});

	it("refuses writes that are not JSON or come from another origin", async () => {
		const form = await fetchLive(new Request(`http://127.0.0.1:${PORT}/${TOKEN}/api/set`, { method: "POST", body: "a=1", headers: { host: `127.0.0.1:${PORT}`, "content-type": "application/x-www-form-urlencoded" } }));
		expect(form.status).toBe(415);
		expect((await post(`/${TOKEN}/api/set`, {}, { origin: "https://evil.example" })).status).toBe(403);
	});
});

describe("live server pages", () => {
	it("serves only files the page was published with", async () => {
		expect(await (await get(`/${TOKEN}/app.css`)).text()).toBe("body{}");
		expect((await get(`/${TOKEN}/index.html.bak`)).status).toBe(404);
		expect((await get(`/${TOKEN}/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
	});
});

describe("live server operations", () => {
	it("maps a stale write to 409 and a finished task to 423", async () => {
		await post(`/${TOKEN}/api/set`, { collection: "cards", id: "c1", data: 1 });
		const stale = await post(`/${TOKEN}/api/set`, { collection: "cards", id: "c1", data: 2, ifRev: 0 });
		expect(stale.status).toBe(409);
		expect(await stale.json()).toMatchObject({ reason: "conflict" });
		task = { ...task, status: "completed" };
		expect((await post(`/${TOKEN}/api/set`, { collection: "cards", id: "c1", data: 3 })).status).toBe(423);
		expect((await post(`/${TOKEN}/api/state`, {})).status).toBe(200);
	});
});


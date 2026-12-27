import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readModelFiles } from "../shared-models";

const root = mkdtempSync(join(tmpdir(), "dev3-models-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the files a 3D model brings along", () => {
	it("takes them from the model's own folder only, whatever the model asks for", async () => {
		const folder = join(root, "scene");
		mkdirSync(join(folder, "textures"), { recursive: true });
		writeFileSync(join(root, "outside.png"), "secret");
		writeFileSync(join(root, "id_rsa"), "secret");
		writeFileSync(join(folder, "notes.env"), "secret");
		writeFileSync(join(folder, "mesh.bin"), "bytes");
		writeFileSync(join(folder, "textures", "my wood.png"), "wood");
		symlinkSync(join(root, "id_rsa"), join(folder, "linked.png"));
		const uris = ["mesh.bin", "textures/my%20wood.png", "../outside.png", join(root, "outside.png"), "linked.png", "notes.env", "../id_rsa", "https://example.com/a.png", "//example.com/b.png"];
		writeFileSync(join(folder, "a.gltf"), JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: uris[0] }], images: uris.slice(1).map((uri) => ({ uri })) }));
		const { companions } = await readModelFiles(join(folder, "a.gltf"));
		expect(companions.map((each) => each.name).sort()).toEqual(["mesh.bin", "textures/my wood.png"]);
	});

	it("follows an OBJ to its materials and their textures", async () => {
		const folder = join(root, "obj");
		mkdirSync(folder);
		writeFileSync(join(folder, "a.obj"), "mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
		writeFileSync(join(folder, "a.mtl"), "newmtl wood\nmap_Kd -s 1 1 1 wood.jpg\nmap_Ks ../../etc/passwd.png\n");
		writeFileSync(join(folder, "wood.jpg"), "wood");
		expect((await readModelFiles(join(folder, "a.obj"))).companions.map((each) => each.name).sort()).toEqual(["a.mtl", "wood.jpg"]);
	});
});

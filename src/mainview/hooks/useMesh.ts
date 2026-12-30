import { useEffect, useState } from "react";
import type { MeshView } from "../../shared/mesh";
import { api } from "../rpc";

/** Null while the closed beta is locked: then nothing in the app mentions the mesh. */
export function useMesh(): MeshView | null {
	const [mesh, setMesh] = useState<MeshView | null>(null);
	useEffect(() => {
		let pushed = false;
		function onUpdated(event: Event) {
			pushed = true;
			setMesh((event as CustomEvent<{ mesh: MeshView }>).detail.mesh);
		}
		window.addEventListener("rpc:meshUpdated", onUpdated);
		api.request.getMesh({}).then((view) => {
			if (!pushed) setMesh(view);
		}, () => {});
		return () => window.removeEventListener("rpc:meshUpdated", onUpdated);
	}, []);
	return mesh;
}

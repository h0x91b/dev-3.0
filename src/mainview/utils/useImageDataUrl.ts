import { useEffect, useState } from "react";
import { api } from "../rpc";
import { cacheGet, cacheHas, cacheSet, retainDataUrl } from "./imageDataUrlCache";

export interface ImageDataUrlState {
	dataUrl: string | null;
	loading: boolean;
	error: boolean;
}

/** Reads a local image file into a base64 data URL, cached by absolute path. */
export function useImageDataUrl(path: string): ImageDataUrlState {
	const [dataUrl, setDataUrl] = useState<string | null>(() => cacheGet(path) ?? null);
	const [error, setError] = useState(false);
	const [loading, setLoading] = useState(() => !cacheHas(path));

	useEffect(() => retainDataUrl(path), [path]);

	useEffect(() => {
		const cached = cacheGet(path);
		if (cached) {
			setDataUrl(cached);
			setError(false);
			setLoading(false);
			return;
		}

		let cancelled = false;
		setLoading(true);
		setError(false);

		api.request.readImageBase64({ path }).then((result) => {
			if (cancelled) return;
			if (result) {
				cacheSet(path, result.dataUrl);
				setDataUrl(result.dataUrl);
			} else {
				setError(true);
			}
			setLoading(false);
		}).catch(() => {
			if (cancelled) return;
			setError(true);
			setLoading(false);
		});

		return () => { cancelled = true; };
	}, [path]);

	return { dataUrl, loading, error };
}

# 3D models in the media viewer

## Context

Agents make 3D models, and the user had to leave dev3 to look at them. GLB is the main case: real files run to 60 MB, 800k triangles and 28 textures. A model may come from anywhere, and it names other files and web addresses.

## Decision

A model is one more kind in the task's Media (`Task.sharedModels`, its own list so an older app ignores it). The viewer gives it a stage of its own (`src/mainview/model3d/`) on **three.js 0.187.0**, in a chunk that loads when a model is first opened.

- **Parsing runs in a worker.** The page downloads the files, the worker turns them into plain data (`ModelDoc`), and the page rebuilds the scene from it, one texture a frame. The largest real file opens in about 0.9 s in Chromium and 1.9 s in WebKit, and the page never stalls for more than 110 ms (first version, parsed and compiled on the page: one stall of 4 s). Nothing is drawn before `compileAsync` ends: one early frame makes the page wait for every shader.
- **A model is data, not instructions.** The host copies side files only from the model's own folder, by real path and allowed type (`src/bun/shared-models.ts`). In the worker every address a loader asks for is resolved against those files, and `fetch`, `XMLHttpRequest`, `WebSocket` and `importScripts` are taken away (`worker-sandbox.ts`). A web address is named to the user, never fetched. A model behind a link in a reply is not loaded.
- **Limit 300 MB** with side files, the same as clips: it is streamed, not sent as base64.
- **Closing frees the GPU** (`ModelScene.dispose`, then `forceContextLoss`, because WebKit keeps a dropped context until a garbage collection). A frame is drawn only when something changed.
- **The view cube sets each face's own matrix.** With `preserve-3d` it came apart in WebKit, which the macOS app runs on.
- Thumbnails are drawn once by whoever sees the model first and stored beside it. A remote client does not download more than 12 MB for one.
- **A comment is a `model-view` anchor**, a new kind with an `excerpt`, which an older app shows as text. A pinned point is stored in the file's own axes, so it holds when the up axis or the window changes. Shapes are fractions of one view; the camera steps back (`framed`) when the stage is narrower than that view, so they stay on their place. The agent gets part, material, position, normal, texture coordinates, the camera and a PNG.
- **Covered points are found by ray only after the camera stands still**, one a task: a ray reads every triangle (819k: under 90 ms). While it moves only the surface's direction counts.
- **The dark theme's stage is a mid grey**, not the page's colour: black leather on near-black has no outline.

## Risks

`vite-plugin.ts` rewrites the decoder addresses in three's Draco and KTX2 loaders, so check it on every three.js upgrade. FBX and DAE follow three's loaders, with their gaps.

## Alternatives considered

- **`<model-viewer>`**: glTF only, no wireframe, clay, maps or view cube.
- **Babylon.js**: equal features, but 75 MB unpacked for the core against 21 MB, and no official FBX or DAE loader.
- **A picture of the view first, then the image tools** for comments: no part or position for the agent, and every new angle would be a new picture.
- **Rendering in the worker too** (OffscreenCanvas): input and the view cube would lag behind across threads, and parsing was the slow part.

# A browser page uploads files over HTTP, not over its socket

## Context

The UI promises 100 MB per attached file. In the browser a file went as base64 in one WebSocket message, and Bun closes
a socket (1006) on a message over 16 MB, so anything over about 12 MB failed and took the whole connection with it.

## Decision

`POST /upload?project=&name=` (`handleUpload` in `src/bun/remote-access-server.ts`) takes the raw file, with the same
origin and session checks as `/rpc`. `saveUploadStream` (`src/bun/uploaded-files.ts`) writes it as it arrives to a hidden
`.part` file and renames it at the end; a broken, oversized or empty upload removes it. The size is counted, because a
chunked request states none. The page reaches it through `api.uploadFile`, which exists only in the browser transport.

The desktop app keeps the base64 RPC over its local bridge, and so does a page opened before the update.

## Risks

Quitting dev3 in the middle of an upload leaves the `.part` file until a later start: `removeBrokenUploads` deletes regular
files with exactly that name once nobody wrote to them for a day, since another dev3 may be mid-upload. A tunnel may have its own request limit below 100 MB.

## Alternatives considered

Raising `maxPayloadLength` to about 140 MB is one line, but the host and the page then hold the whole file in memory
twice, and every other message waits behind it. Splitting the file over the socket needs a protocol of its own.

# One `<media>` element for pictures, video and audio in Agent replies

Superseded in part on 2026-12-26 by `decisions/2026/12/26/inline-media-in-the-media-viewer.md`: Expand opens the task's media viewer instead of a `<dialog>` around the frame, and the host downloads a loaded web file when the user expands it. `media-source.ts` is now `src/shared/inline-media-source.ts`.

## Context
Agents had no way to show a linked picture, video or sound inside a reply: an inline block dropped all of them, and Markdown images worked only for images. The address comes from text an agent wrote, partly from pages it read, so a load is a tracking channel (it tells a stranger the reader's IP and that the reply was read), a way to reach devices on the reader's network, and a way to leak a signed URL.

## Decision
- **One element:** `<media src alt type>` in a `dev3` block. Neighbours form a gallery; there is no gallery tag. `type` and the extension only order the attempts; what the file turns out to be decides the player. HTML does not know the element, so the parser nests what follows `<media />` inside it, and `sanitizeBlock` lifts those nodes back out as siblings.
- **Nothing remote loads by itself.** A web address is a card with its name and host until the reader presses Load. The choice lives in memory for as long as the reply is on screen (`ReplyFiles.asked`, because Streamdown draws the reply anew when it finishes streaming). Reload or history: a card again.
- **`https:` host names only** (`media-source.ts`). Refused with a visible reason: `http:`, bare IPs, names only a private network answers, dev3's own host in a browser, every other scheme.
- **The file loads in dev3's own frame** (`media-frame.ts`): a fixed `srcdoc`, `sandbox="allow-scripts"` (opaque origin), `credentialless`, no referrer, and a policy with `default-src 'none'` and the one origin. The policy is checked on every redirect, so a hop to another host or a LAN address is stopped before the request. No agent markup enters the frame, and the URL goes in by `postMessage`, so it is in no attribute of the page.
- **Worktree files** keep the image reader, and players get `getHarnessMediaUrl`: the real path must be inside this task's worktree, the names of both the link and its target must be a player's, and so must the first bytes. The link carries a random token, never the path.
- **Expand is a `<dialog>` around the frame where it stands.** Moving an iframe reloads it. The native fullscreen button stays as well.

## What was measured
Playwright Chromium 1208 and WebKit 2248, local TLS, every other host denied:
- A plain `<img>`/`<video>` in Chromium sent the host's `SameSite=None` cookie, and `<video>` sent the page as `Referer`. In a `credentialless` frame neither was sent. WebKit has no `credentialless` but sent no third-party cookie in any case; its `<video>` leaked the referrer outside the frame and not inside.
- `allow="fullscreen"` is refused by WebKit in a frame with an opaque origin. `fullscreen *` works in both.
- **WebKit draws an MP4 inside `<img>`**, playing at once, with no controls. So there the video element is asked first unless the name says it is a picture.

## Risks
- A host's own first answer may set a cookie that later range requests of the same frame carry. It lives in the frame's throwaway partition and is not the reader's.
- A name that resolves to a private address is not detected: the renderer cannot see DNS. `https:` still needs a valid certificate for that name, so what remains is a private service with a public certificate. Its bytes are never readable by the page or the agent.
- An engine that is neither (Firefox in `dev3 remote`) gets an anonymous CORS request, and a host without CORS headers falls back to Open link.
- The viewer asks for the picture again, so a one-time link shows in the reply but not in the viewer.

## Alternatives considered
- **A fetch proxy in the main process:** hides the reader's IP, but it is a server-side request forgery tool pointed at the user's network, and was ruled out in the brief.
- **`<img crossorigin="anonymous" referrerpolicy="no-referrer">` in the page:** no frame, but needs CORS headers most file hosts do not send, follows redirects anywhere, and `<video>` has no `referrerpolicy`.
- **Separate `<gallery>`, `<video>` and `<audio>` elements:** more to teach and to get wrong, and the hint is often wrong for signed links.

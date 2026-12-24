# Image generation in dev3 Agent on the user's ChatGPT subscription

## Context
A dev3 Agent chat on any model should be able to draw and edit images on the user's own ChatGPT subscription. The contract is read out of the Codex source (codex-rs at `1c4499ba49`) and checked against that project's own test fixtures. One real request was made, with the user's permission, on a company workspace account: HTTP 200 in 10 s, `originator: dev3` accepted. The user chose to ship it as experimental, knowing what is still unproven (see Risks).

## Decision
- **On by default, kept off once turned off.** With no account that can generate, the tool is not offered and nothing fails. The agent is told to use it only when the user asks for an image or the task clearly cannot be done without one. Nobody has to open Settings first, so every new image's card names the account and says it counts against the plan or may be billed to the company workspace.
- **The setting has its own file**, `<dev3 home>/harness-image-gen.json`. An older dev3 drops keys it does not know from `settings.json`, which would turn an explicit "off" back into the default "on". A damaged file reads as off.
- **One address.** `imageServiceUrl` takes `https://chatgpt.com/backend-api/codex` exactly, or a numeric loopback address for tests.
- **The host does the work, the worker only asks.** The tool in the worker sends a prompt and image names. The sign-in, the files, the request and the storage stay in the host, so no worker message, push, model request or session holds a token.
- **One account, never swapped.** The first account that can generate is suggested; the first image, or the user's own act, stores it. A stored account that is gone stops generation: no other subscription and no API key takes its place. The setting is read again, under its lock, right before the request leaves. A dialog names the second provider before turning it back on and before changing the account.
- **Which account can.** Only an `openai-codex` sign-in: an `openai` one made with ChatGPT holds a token for `api.openai.com`, which this service is not. ChatGPT Free, government (FedRAMP) workspaces, a token that does not name its account and a sign-in that ran out for good are marked with the reason. Any named plan not known to be personal is treated as a workspace that may be billed.
- **pi alone renews the sign-in.** Within 5 minutes of its end the host asks the account worker to renew it under pi's own lock, then reads `auth.json` itself. No token crosses the worker boundary. A 401 is reported, never replayed.
- **One POST per call, on record before it leaves.** `image-gen.jsonl` beside the session gets `sent` (fsync) first, then `done` or `failed`. No retry, no redirect, no reused connection (a runtime may repeat a request on one).
- **What an identical request does** (same text, background and image bytes):

  | Before | Now |
  |---|---|
  | `sent` or no answer | refused, always: it may have been charged |
  | done, never delivered (dev3 died) | the stored image, nothing sent |
  | failed or stopped, same turn | refused |
  | failed or stopped, a later turn | sent |
  | done and delivered | sent: a new wish in the same words |

- **Only named images leave**: a file inside the worktree (no symlink out), `attachment:N` of the current message, or an image of this same chat by id. 1 to 5, never the chat.
- **Originals live in `<dev3 home>/media/generated/<YYYY-MM>/`** with a JSON sidecar, outside the worktree. The agent copies one into the project only when asked.
- **Who has the tool**: the main agent and a Worker. Not a Scout, and not a task with somebody else's code.
- **Ask mode still asks**: the tool goes through the ordinary approval gate. "No prompt per image" means no extra one about spending.

- **The contract is Codex's, the identity is dev3's.** The table names what is followed and where. `originator` and `User-Agent` say dev3; the turn id is dev3's own run id.

  | Rule | Codex source (codex-rs) |
  |---|---|
  | Body, path, fixed `gpt-image-2` / `auto` / `auto`, `opaque` unless asked | `codex-api/src/images.rs:15-46`, `codex-api/src/endpoint/images.rs:63-84`, `ext/image-generation/src/tool.rs:699-775` |
  | `chatgpt-account-id` from the picked account | `model-provider/src/bearer_auth_provider.rs:34-50`, `http-client/src/openai_headers.rs:3` |
  | `x-codex-image-turn-id`, a UUID | `ext/image-generation/src/backend.rs:18,138-158` |
  | First image only; generation id; background as true, false or unsaid | `tool.rs:352-366` |
  | Metadata: an object, up to 1 MiB and 24 levels, else empty and the image kept | `codex-api/src/images.rs:104-136` |
  | Image request id, on success and failure, never shown to the model | `endpoint/images.rs:29-43,102-109` |
  | A limit is `usage_limit_reached` on `image_gen` or `imagegen_premium`; reset from the body, else the latest full window | `tool.rs:481-506`, `codex-api/src/rate_limits.rs:57-102` |
  | Only a boolean sets the background; the hash of each source's exact bytes | `tool.rs:850-884`, `app-server/tests/suite/v2/imagegen_extension.rs:703-774` |

- **Where dev3 differs on purpose.** No FedRAMP routing (`x-openai-fedramp`, another host). No retry (Codex repeats 5xx and transport errors up to 4 times). No `version` header and no `x-codex-turn-metadata`: they describe a Codex session dev3 does not have. No image picked from the chat's history, no `file_id`, no GIF. A token that does not name its account is refused, where Codex leaves the header out. The undocumented `encrypted_edit_state` in an answer (about 1 MB) is ignored and not stored. An odd `created`, `background` or `size` does not cost the user the image.

## Risks
- Unproven against the real service: edits, transparent backgrounds, a personal plan, the whole path from a chat, and whether OpenAI's terms allow it. The service is undocumented and may change or refuse dev3 at any time.
- Whether that one request was billed to the company is unknown: the answer's limit windows were all zero.
- A token revoked before its stored end needs a new sign-in: dev3 does not renew after a 401 here.
- A request with no answer is never repeated word for word; the user has to ask with different words.
- Nothing cleans the library, and the Library screen does not show it.

## Alternatives considered
- **Call the service from the worker.** Fewer messages, but extensions and the model's shell share that process with the token.
- **Run the Codex CLI.** It would keep its own contract, but adds a dependency, a second agent loop and no journal of ours.
- **Fall back to an API key.** It turns a subscription limit into a bill the user never agreed to.
- **Retry once on a lost answer.** It can be charged twice; only the user can accept that.
- **Off by default.** The safer default for spending, but nobody would find it; the user chose on, with the payer shown on every image.
- **Keep the setting in `settings.json`.** One file fewer, and an older dev3 would lose the user's "off".

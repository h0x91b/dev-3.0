# The P2P mesh runs Hyperswarm in a Bare sidecar

## Context

One person's dev3 machines should find each other and connect directly, without a server of ours, an account or an open port. The user chose Hyperswarm and the public HyperDHT.

## Investigation

Hyperswarm's UDP addon (`udx-native`) sits on libuv. Bun has only stubs of libuv on macOS and Linux and panics on the first call, in 1.3.14 and 1.4.5 alike (`unsupported uv function: uv_udp_init`, oven-sh/bun#18546); no `try` catches that. Bare, the runtime Hyperswarm is written for, runs it unchanged: 48-50 MB on disk, 17-19 MB compressed. Under the hardened runtime it needs our two JIT entitlements, and it loads only addons signed by the same team. On Linux x64 it needs glibc 2.34, on macOS version 13.

Hyperswarm stops after about four failed attempts and looks again only with its next DHT refresh, 10-12 minutes later. Hole punching fails when both sides sit behind a NAT that gives each connection another port, as some VPNs do.

By default a DHT node with a stable, open address becomes persistent after about 20 minutes: it then answers strangers' lookups and keeps small records for them. `ephemeral: true` prevents that for good. Nothing in hyperswarm, hyperdht or dht-rpc touches a disk.

## Decision

- `src/bun/mesh/sidecar/main.ts` is only a pipe: it joins a topic, reports attempts and moves bytes. It gets the device key and the topic over stdin, never the group secret, and it ends when stdin closes, so it cannot outlive dev3. A crash costs the connections, and dev3 starts it again.
- Everything that decides is TypeScript in dev3 (`device-mesh.ts`, `device-session.ts`, `handshake.ts`), behind `transport.ts`. If Bun learns UDP over libuv, or Hyperswarm is replaced, only the transport changes.
- Membership is an HMAC under a key derived from the group secret, over both roles, both device keys, both nonces and Noise's handshake hash. The dialing side proves itself first, so a stranger who read the topic from the DHT gets nothing computed from the secret.
- dev3 searches again itself after a loss, a wake and while a known device is missing: after 2, 10, 30, 60, 120 and then every 300 seconds.
- The machine helps the DHT by default and the person can turn that off (the user's decision). Off restarts the sidecar with `ephemeral: true`; what it kept for others was in its memory and goes with it. Record caches are limited to 4,096 instead of 65,536.
- The sidecar tells Hyperswarm of an accepted connection only once the other side has sent something in it (`holdSilentConnections`). It reaches into Hyperswarm's `connection` listener, so it refuses to start when that changed.
- Whether the network gives every connection another port is measured by the sidecar itself, from what several DHT nodes see. HyperDHT keeps its first answer when a VPN goes on or off.
- The stack accepts 16 MiB messages and does not slow a sender down when its stream is paused. The sidecar closes connections that hold more than dev3 ever sends.
- On Windows the sidecar writes to dev3 through `bare-fs`, not `bare-pipe` (`sidecar/output.ts`). Measured there under Bun: a pipe stream holds back every write while its own read waits, and without that read it still stops after 64 KB when bytes flow both ways.
- The runtime is pinned by `bun.lock` as an optional package per platform. Stable builds get an empty `mesh/` directory while the mesh is a closed beta (`scripts/build-mesh-sidecar.ts`).
- Development on this machine uses a DHT on the loopback interface. `scripts/smoke-mesh.ts` proves the shipped sidecar on all five release targets, the signed one included.

## Risks

- Two sides behind symmetric NATs never connect directly. A laptop under a company VPN and a server behind a cloud NAT gateway are such a pair; the same laptop at home without the VPN connects to that server directly.
- Whoever learned the topic can fill the 64 connections again and again. Members are never closed for it, but a new one may need several tries.
- Whoever has the group secret is a member. There is no way yet to shut out one device except a new group.
- The secret and the device key lie in a file with mode 0600. That protects them from other users of the computer, not from programs of the same user, agents included.
- Two copies of one data directory share one device key and never see each other.
- One company maintains the runtime, the DHT and its bootstrap nodes.

## Alternatives considered

- Node as the sidecar: the same code, but two to four times the size.
- An own build of the addon with libuv inside, loaded in Bun: small, but native code for five platforms would be ours, and its crash would be dev3's.
- iroh: loads in our Bun and is smaller, but its JavaScript API has no discovery by group, and its defaults lead through servers of its maker.
- libp2p: needs public relays for hole punching and is much larger than the task.
- Protomux, Hypercore or ZeroMQ on top: nothing in this stage needs them.

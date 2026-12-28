# The mesh falls back to a Cloudflare Quick Tunnel

## Context

Two machines behind strict NATs or a VPN find each other on the DHT and never get a direct UDP link. On the user's laptop with its VPN every attempt to his server failed (180 of 180). A relay of our own is ruled out. The user proposed Cloudflare Quick Tunnels, and chose the small version of it.

## Decision

- One of the two machines opens a Quick Tunnel to a WebSocket on its loopback interface; the other one dials it. Only where the person allowed it, off by default, and only while a machine is there that cannot be reached directly. Fifteen minutes without use close it.
- The stream is encrypted in the sidecar by the same Noise as a direct connection (`@hyperswarm/secret-stream`), and then goes through the same group handshake. Cloudflare sees addresses, times and sizes, never content. dev3 itself only passes on encrypted bytes.
- The tunnel is a process and a port of its own. The web interface, its RPC and its token are not on it. Without the random path of the address a caller gets a 404.
- The address is a mutable DHT record. Its key comes from the group secret and the device id, its content is encrypted for the group. It is not signed by the device: a member who forges one only sends somebody to an address where the handshake fails.
- A record may only name `*.trycloudflare.com`, so no member can make another machine dial into its local network.
- The device with the lower id opens at once, the other one after 10 seconds. If both did, the connection dialed by the lower id stays, on both sides.
- The dialing side never asks the DNS for the new name. It connects to `trycloudflare.com` and gives the tunnel's name in TLS and as the host. Measured: `cloudflared` reports the tunnel as ready up to 14 seconds and more before its name exists, and an early "no such name" is kept for 60 seconds, by Cloudflare's own resolver too. Two of seven first meetings failed on that.
- Cloudflare refuses new Quick Tunnels after many of them from one address (429 after about twenty in half an hour, measured). So a refused one is asked for again after 1, 5, 15 and 30 minutes.
- A direct link always wins. The old way stays 15 seconds for answers that are still due.

## Risks

- Quick Tunnels come without a guarantee and are meant for testing. Fine for the closed beta, not for a release: that needs a named tunnel of the person's own as an option.
- The record travels through the DHT, which is UDP. A network without any UDP gets no mesh at all, tunnel or not.
- Somebody who learned the group's topic in the DHT can pretend to be a device that cannot be reached, and so make an allowed machine open its tunnel. It gets no further than that.
- After a crash of dev3 `cloudflared` can stay behind, pointing at a closed port. The remote access has the same gap.

## Alternatives considered

- HyperDHT's own relay (`blind-relay`): UDP only, so it helps between members, not through Cloudflare. Forwarding through a third member comes next.
- One tunnel shared with the web access: one switch would then decide two kinds of exposure.
- Electing one relay machine for the group: more states than two machines need.

## After a review that tried to break it

- The dialing end is a WebSocket client of our own (`tunnel-client.ts`). Bun's collects and inflates a message of any size before anyone can refuse it: 3 GB of memory from one hostile member.
- An address from another device is never allowed to throw into the reader of the sidecar. One bad record used to kill the sidecar of every machine that read it.
- `cloudflared` is pointed at `127.0.0.1`, not `localhost`: another program can own the same port on `::1`.

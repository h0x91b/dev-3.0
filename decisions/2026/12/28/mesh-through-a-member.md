# A machine of the group can connect two others

## Context

Two machines that cannot reach each other directly often both reach a third one of the same person. That way needs no outside service, and one Cloudflare tunnel to the third machine then serves the whole group.

## Decision

- A machine passes traffic on only where the person switched it on. Off by default. It says so in its hello, and the others ask it for a machine they miss.
- It takes encrypted bytes from one connection and puts them on another. Noise and the group handshake run between the two ends, so the machine in the middle sees who, when and how much, and can only delay or drop.
- It goes over whatever connects the middle to each end, a tunnel included, but never over a forwarded connection: bytes cannot run in a circle.
- Order of the ways: direct, member, Cloudflare. A member answers within a second or so, which is before a tunnel would be opened. A connection through Cloudflare is not moved to a member.
- Limits: 64 KB on the way in each direction of a pair until the other end took it, 4 pairs asked for by one machine, 16 in all. The middle enforces the window itself and leaves a quarter of every connection's queue to pings and messages, so forwarding cannot starve the connection it runs over. The window shows the pairs and the megabytes.
- The sender of a frame is the authenticated connection it came from, never a field in it. Only the two ends of a pair can use it.

## Risks

- When the connection between an end and the middle is replaced by a better one, bytes can overtake each other. Noise notices, the pair ends and is made again within 15 seconds.
- A request that was open when a way broke has an unknown result, as with any lost connection. It is never repeated by itself.

## Alternatives considered

- HyperDHT's `blind-relay`: it needs a direct UDP link to the middle, so it cannot use a member that is itself behind a tunnel.
- Electing a relay for the group: nothing to elect while asking a connected machine takes one message.

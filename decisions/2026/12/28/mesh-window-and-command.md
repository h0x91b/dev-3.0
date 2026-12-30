# The mesh lives in the window behind the QR icon

## Context

The P2P mesh (`decisions/2026/12/27/mesh-sidecar-in-bare.md`) needs a place to create or join a group, see the machines and switch it off. A server without a screen needs the same in a terminal. It is a closed beta.

## Decision

- The window behind the QR icon has two tabs, "My machines" and "Browser" (the user's decision). It opens on the last one used, "Browser" the first time. Both answer one question: how do I reach a dev3 on another machine.
- The public tunnel used to start whenever the window opened. With the beta open it starts only on "Browser".
- In a browser session the header has no QR button, so its "More" menu gets "My machines" there.
- The own name is edited in the list, at any time. Two equal names show the start of their ids.
- `dev3 mesh unlock` or `DEV3_MESH=1` opens the beta. While it is locked `getMesh` returns null and no surface mentions the mesh.
- One dev3 process per data directory runs the mesh, held by a lock. The runner reads the state file every 3 seconds, so "off" and "leave" from any other dev3 process reach it.
- Creating, joining, leaving, showing the secret and sending a text are the person's actions: the CLI socket refuses them from a task or without a terminal (exit 66). `dev3 mesh join` asks for the secret and never takes it as an argument. Texts from other machines are left out of what an agent reads.

## Risks

- The refusal keeps an honest agent from acting for the person. A program of the same user can still read `~/.dev3.0/mesh/mesh.json` or claim to have a terminal.
- A change made in a second dev3 process takes up to 3 seconds to apply, and that process cannot ping: it does not hold the connections.

## Alternatives considered

- A section in Settings: the first plan. The user moved it: connecting machines is an action, and the QR window already is the place for it.
- Both ways on one page: too tall for a small laptop once the notices show, and the tunnel would start for people who only look at their machines.

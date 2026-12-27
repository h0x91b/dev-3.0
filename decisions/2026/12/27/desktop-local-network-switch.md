# The desktop local network switch rebinds live and leaves the public link alone

## Context
The desktop app has always listened on `0.0.0.0` from launch, sign-in required, with no way to turn it off: `DEV3_REMOTE_HOST` works for `dev3 remote`, but the GUI cannot receive `DEV3_*` variables. `decisions/2026/09/30/remote-listen-host-loopback-or-all.md` left a desktop setting for a follow-up.

## Decision
- `localNetworkAccess` in the global settings, absent or malformed meaning on. Only `startRemoteAccessServerGuarded` (the desktop start path) reads it; `dev3 remote` and `dev3 local` keep their flags, and there Settings shows the switch disabled with the reason.
- `applyLocalNetworkAccess` stops the listener with `stop(true)` and binds the same port again on the other address, with no restart. A socket cannot change its address, and the stop is also what ends the sessions of devices already connected. Loopback pages reconnect and the app's own window carries on. Measured on Bun 1.3.14: open WebSockets and streams drop, and the port can be bound again right after.
- Advertised addresses follow the address really bound, not the setting.
- The public link is not touched in either state (the user's decision): a running one stays up, and opening the QR window still starts it. Sessions are not told apart by hand. The rebind cuts all of them; the tunnel process runs on this machine and dials loopback, so its sessions reconnect with the same cookie, while a network device has no address left. The texts therefore speak of the local network only and never promise "only this computer".
- The "off" is also kept in `~/.dev3.0/local-network-opt-out.json` (`src/bun/local-network-opt-out.ts`), because an older co-installed build drops the unknown key on its next save and would silently reopen the network.

## Risks
Another program could take the port between stop and bind. The app then stays unreachable with the existing "Try again" notice, never on the wider address. A second running dev3 instance applies the change only at its next launch. An older build run beside this one ignores the switch.

## Alternatives considered
- Keep the `0.0.0.0` bind and refuse non-loopback peers in the handler: no reconnect, but the port stays visible on the network, and one missed route is a hole.
- Apply at the next launch: simpler, but connected devices would keep their access after the user turned it off.
- Stop the public link too, and start it only by hand while off (the first version): rejected by the user, the switch is about the local network only.
- Close only connections with a non-loopback peer: public-link sessions would not blink, but keep-alive requests and streams need tracking, and one missed kind is a hole.

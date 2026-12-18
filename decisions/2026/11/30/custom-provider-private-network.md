# Custom catalog providers may dial private-network hosts

## Context

h0x91b/dev-3.0#2477: every request to a custom model-catalog provider failed with `502 failed to execute HTTP request to provider API`. The bundled Bifrost sidecar (v1.6.10) resolves the provider host itself and refuses any RFC 1918 / IPv6 unique-local address unless the provider's `network_config.allow_private_network` is true (`ConfigureDialer` in `core/providers/utils/utils.go`). A corporate LLM gateway reached over a VPN is exactly such a host. Loopback is always allowed and link-local (169.254.0.0/16, fe80::/10) is always blocked, whatever the flag says.

## Investigation

Read the guard in the Bifrost source at tag `transports/v1.6.10`, then ran the bundled binary against a fake OpenAI server bound to this machine's 192.168.x LAN address. Without the flag: 502 with `connection to private IP … is not allowed`, and nothing reached the upstream. With the flag: the request went through.

## Decision

`buildSidecarConfig` (`src/shared/model-catalog.ts`) sets `allow_private_network: true` on every `custom` provider, always, with no toggle. Built-in kinds (OpenAI, Anthropic, OpenRouter, …) leave it unset, because their hosts are public and fixed.

The guard exists against SSRF: an untrusted party picks a URL and makes a shared server dial internal services. None of that holds here. The URL comes from the machine's own user, who can already reach those hosts from their shell. The sidecar listens on 127.0.0.1 only, inference requires the per-session key, and Bifrost's own admin API accepts the same flag in a provider payload anyway, so writing it into the config grants nothing an API caller lacked. An opt-in toggle would be one more control whose only effect is the failure from the issue, with an error message that never reaches the UI.

## Risks

Someone who can edit `~/.dev3.0` can point a custom provider at a LAN service and have the sidecar send it requests with a provider key. They could do that with curl already. Bifrost still blocks link-local addresses whatever the flag says, so the IPv4 metadata endpoint `169.254.169.254` and `fe80::` addresses stay unreachable. IPv6 unique-local metadata endpoints, such as AWS's `fd00:ec2::254`, do become dialable for a custom provider. Alibaba's `100.100.100.200` is CGNAT space, which Bifrost never blocked. On a desktop app the practical exposure is close to zero, but the flag does not protect every metadata endpoint.

## Alternatives considered

- **Per-provider opt-in toggle.** Safer on paper, but every VPN user hits the failure first, and the error only appears in `logs.db`. Rejected.
- **Global flag on `NETWORK_CONFIG`** (the reporter's patch). Also lifts the guard for built-in providers, which never need it. Rejected.
- **Detect a private address at save time and set the flag only then.** DNS answers differ on and off the VPN, so a check made when saving says nothing about the moment of the request. Rejected.

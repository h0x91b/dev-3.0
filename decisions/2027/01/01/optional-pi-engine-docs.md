# Keep pi documentation optional

## Context

The packaged harness resolves a README path even though it ships no pi documentation. The shared Anthropic cache split also relied on the README section following `cwd`.

## Decision

In `base-prompt.ts`, keep Bobr's identity in the docs override so pi cannot restore its default instructions. Include the existing guidance and path only for a README file alongside both directories. Check for the closing `cwd` tag instead of the optional README when moving the cache marker.

## Risks

An incomplete installation gets no documentation hint, even for the files it has. The split still depends on pi's section format; offline request tests check the boundary with and without documentation.

## Alternatives considered

Shipping the README, docs and examples would add about 2.7 MiB compressed (pi 1.7.0, tar gzip) to every install. Only questions about pi itself use them.

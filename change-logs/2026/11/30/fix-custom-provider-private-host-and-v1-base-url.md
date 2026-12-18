Short: Custom providers reach VPN gateways

Custom model-catalog providers no longer fail with "502 failed to execute HTTP request to provider API" when their host resolves to a private IP, such as a corporate gateway behind a VPN. A base URL ending in `/v1` no longer turns into `/v1/v1/...`. Saved provider URLs are left as they are; the trailing `/v1` is dropped only when dev3 writes the proxy config. A base URL with a query string or `#fragment` is now refused at save time instead of failing on every request.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2477)

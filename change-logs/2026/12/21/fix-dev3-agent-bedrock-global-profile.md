Short: dev3 Agent on Bedrock uses global profiles

A dev3 Agent signed in to Amazon Bedrock now defaults to a model's global inference profile (`global.anthropic.claude-opus-5-5`) instead of the bare foundation-model id, which current models and many organisation policies refuse. Each model's variants are listed global, US, EU, JP, then other regions, with the bare id last, and the GPT quick picks use the same order.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2808)

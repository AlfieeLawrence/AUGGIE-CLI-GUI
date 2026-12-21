---
description: Refresh ~/.augment/models-guide.md from live CLI models & official pricing
argument-hint: "[optional notes or preferred family]"
---
Update `~/.augment/models-guide.md` so its fenced ```json auggie-auto-registry block matches the models currently returned by `auggie model list --json`.

Use the exact fence header ```` ```json auggie-auto-registry ````.

Use `schemaVersion` 1 and a `models` map keyed by the bare model ID returned by `auggie model list --json`, without the `augment/` prefix (for example `"gpt-6-luna"`). For each model, include only these optional fields: `tier`, `rankInTier`, `inputPer1M`, `cachedInputPer1M`, `outputPer1M`, `maxContext`, `surchargeThreshold`, `multimodal`, `pricingVerified`, and `pinned`. Set `tier` to one of `T0`, `T1`, `T2`, `T3`, or `excluded`.

Example:

````markdown
```json auggie-auto-registry
{
  "schemaVersion": 1,
  "models": {
    "gpt-6-luna": { "tier": "T0" },
    "gpt-6-1-terra": { "tier": "T1" },
    "gemini-3-1-pro-preview": { "tier": "T2" },
    "grok-4-7": { "tier": "T2" },
    "claude-opus-5-5": { "tier": "T3" }
  }
}
```
````

Use official published pricing only. Do not invent prices. Set `pricingVerified` to true only when the price comes from a source you verified; otherwise omit the price fields and set `pricingVerified` to false.

Keep server-side meta-routers (`butler_*`, `prism*`) and unrecognized codenames excluded from Auto routing. Classify `grok-*` models by capability like any other model; do not exclude them by name. Place `pro` models in `T2`, and keep `T0` for fast, inexpensive models such as `haiku`, `luna`, `flash`, `mini`, `nano`, and `lite`. Do not change which models the CLI makes available.

Write the result to `~/.augment/models-guide.md`.

Additional notes or preferred family:
$ARGUMENTS

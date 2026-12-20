---
description: Refresh ~/.augment/models-guide.md from live CLI models & official pricing
argument-hint: "[optional notes or preferred family]"
---
Update `~/.augment/models-guide.md` so its fenced ```json auggie-auto-registry block matches the models currently returned by `auggie model list --json`.

Use `schemaVersion` 1 and a `models` map. For each model, include only these optional fields: `tier`, `rankInTier`, `inputPer1M`, `cachedInputPer1M`, `outputPer1M`, `maxContext`, `surchargeThreshold`, `multimodal`, `pricingVerified`, and `pinned`.

Use official published pricing only. Do not invent prices. Set `pricingVerified` to true only when the price comes from a source you verified; otherwise omit the price fields and set `pricingVerified` to false.

Keep `butler_*`, `prism*`, `grok-*`, and unrecognized codenames excluded from Auto routing. Do not change which models the CLI makes available.

Write the result to `~/.augment/models-guide.md`.

Additional notes or preferred family:
$ARGUMENTS

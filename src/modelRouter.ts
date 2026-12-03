import type { ModelCatalog } from './modelCatalog';

/**
 * Isolated Auto-routing layer.
 *
 * Phase 1 (launch): PassthroughModelRouter — returns manual/default model only,
 * always validated against the live ModelCatalog.
 * Future: cross-vendor Claude/Gemini ↔ GPT rules live HERE ONLY.
 *
 * Route strictly before a turn starts. Never mid-stream.
 * Transport and webview must depend on ModelRouter, not on concrete heuristics.
 *
 * Do NOT hardcode account model IDs here.
 */

export interface TurnRouteRequest {
  prompt: string;
  attachedFiles: string[];
  currentModel: string;
  selectedMode: 'manual' | 'auto';
  manualModel?: string;
  contextPercent: number;
}

export interface TurnRouteDecision {
  model: string;
  thinking?: 'low' | 'medium' | 'high' | 'max';
  reason?: string;
}

export interface ModelRouter {
  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision;
}

const VIRTUAL_AUTO = new Set(['auto', 'auto:efficient', 'auto:max']);

/**
 * Phase 1 passthrough stub. Auto toggle stays wired in UI/state;
 * every decision is validated against the live catalog from CLI/SDK.
 */
export class PassthroughModelRouter implements ModelRouter {
  constructor(private readonly catalog: ModelCatalog) {}

  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision {
    const preferred = (req.manualModel ?? req.currentModel).trim();
    const withoutVirtual = VIRTUAL_AUTO.has(preferred) ? undefined : preferred;
    const model = this.catalog.resolveOrDefault(withoutVirtual);

    if (!model) {
      // Catalog empty (offline / not logged in) — leave blank so transport omits --model.
      return {
        model: '',
        reason: 'No live models available',
      };
    }

    const validated = this.catalog.validate(model) ?? model;
    return {
      model: validated,
      reason:
        req.selectedMode === 'auto'
          ? `Auto → ${validated}`
          : this.catalog.validate(withoutVirtual)
            ? undefined
            : `Fell back to ${validated}`,
    };
  }
}

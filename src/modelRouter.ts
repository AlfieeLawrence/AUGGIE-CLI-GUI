import type { ModelCatalog } from './modelCatalog';

/**
 * Isolated Auto-routing layer.
 *
 * Route strictly before a turn starts. Never mid-stream.
 * Auto prefers the live session model (no ACP respawn). Manual may change model.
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
  /** When true, transport must not respawn ACP to apply the model. */
  liveSwitchOnly?: boolean;
}

export interface ModelRouter {
  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision;
}

const VIRTUAL_AUTO = new Set(['auto', 'auto:efficient', 'auto:max']);

/**
 * Auto stays on the current live catalog-validated model (no respawn).
 * Manual uses the picker selection, validated against the live catalog.
 */
export class PassthroughModelRouter implements ModelRouter {
  constructor(private readonly catalog: ModelCatalog) {}

  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision {
    if (req.selectedMode === 'auto') {
      const current = this.catalog.validate(req.currentModel.trim());
      if (current) {
        return {
          model: current,
          liveSwitchOnly: true,
          reason: `Auto → ${current}`,
        };
      }
      const fallback = this.catalog.resolveOrDefault(undefined);
      return {
        model: fallback ?? '',
        liveSwitchOnly: true,
        reason: fallback ? `Auto → ${fallback}` : 'No live models available',
      };
    }

    const preferred = (req.manualModel ?? req.currentModel).trim();
    const withoutVirtual = VIRTUAL_AUTO.has(preferred) ? undefined : preferred;
    const model = this.catalog.resolveOrDefault(withoutVirtual);

    if (!model) {
      return {
        model: '',
        reason: 'No live models available',
      };
    }

    const validated = this.catalog.validate(model) ?? model;
    return {
      model: validated,
      liveSwitchOnly: false,
      reason: this.catalog.validate(withoutVirtual) ? undefined : `Fell back to ${validated}`,
    };
  }
}

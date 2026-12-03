import type { ModelCatalog } from './modelCatalog';
import type { ThinkingEffort } from './defaults';

/**
 * Isolated model selection layer (pre-turn only).
 * Phase 2 Auto routing stays here when added — Auto UI is intentionally removed for now.
 */

export interface TurnRouteRequest {
  prompt: string;
  attachedFiles: string[];
  currentModel: string;
  manualModel?: string;
  thinkingEffort?: ThinkingEffort;
  contextPercent: number;
}

export interface TurnRouteDecision {
  model: string;
  thinking?: ThinkingEffort;
  reason?: string;
  liveSwitchOnly?: boolean;
}

export interface ModelRouter {
  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision;
}

const VIRTUAL_AUTO = new Set(['auto', 'auto:efficient', 'auto:max']);

export class PassthroughModelRouter implements ModelRouter {
  constructor(private readonly catalog: ModelCatalog) {}

  resolveBeforeTurn(req: TurnRouteRequest): TurnRouteDecision {
    const preferred = (req.manualModel ?? req.currentModel).trim();
    const withoutVirtual = VIRTUAL_AUTO.has(preferred) ? undefined : preferred;
    const model = this.catalog.resolveOrDefault(withoutVirtual);

    if (!model) {
      return {
        model: '',
        thinking: req.thinkingEffort,
        reason: 'No live models available',
      };
    }

    const validated = this.catalog.validate(model) ?? model;
    return {
      model: validated,
      thinking: req.thinkingEffort,
      liveSwitchOnly: false,
      reason: this.catalog.validate(withoutVirtual) ? undefined : `Fell back to ${validated}`,
    };
  }
}

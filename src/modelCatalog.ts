import { runAuggie } from './cli';
import { isLongContextModel } from './routerExclusions';

export interface CatalogModel {
  id: string;
  label: string;
  provider?: string;
  effortLevels: string[];
  is500k?: boolean;
}

export interface ModelCatalogSnapshot {
  models: CatalogModel[];
  defaultModelId?: string;
  fetchedAt: string;
}

/**
 * Dynamic model discovery from the live Auggie CLI (or SDK listModels).
 * Never hardcode account model IDs in the UI or router.
 */
export class ModelCatalog {
  private snapshot: ModelCatalogSnapshot = {
    models: [],
    fetchedAt: '',
  };

  get models(): CatalogModel[] {
    return this.snapshot.models;
  }

  get defaultModelId(): string | undefined {
    return this.snapshot.defaultModelId;
  }

  /** Refresh from `auggie model list --json`. Falls back to SDK listModels if CLI fails. */
  async refresh(auggiePath = 'auggie', cwd?: string): Promise<ModelCatalogSnapshot> {
    try {
      const fromCli = await this.fetchFromCli(auggiePath, cwd);
      if (fromCli.models.length > 0) {
        this.snapshot = fromCli;
        return this.snapshot;
      }
    } catch {
      // fall through to SDK
    }

    try {
      const fromSdk = await this.fetchFromSdk();
      if (fromSdk.models.length > 0) {
        this.snapshot = fromSdk;
        return this.snapshot;
      }
    } catch {
      // leave previous snapshot
    }

    return this.snapshot;
  }

  /** Return the id if it exists in the live catalog; otherwise undefined. */
  validate(modelId: string | undefined): string | undefined {
    const id = modelId?.trim();
    if (!id) {
      return undefined;
    }
    return this.snapshot.models.some((m) => m.id === id) ? id : undefined;
  }

  /** Prefer validated id, else non-Prism catalog default, else first non-Prism model. */
  resolveOrDefault(modelId: string | undefined): string | undefined {
    const validated = this.validate(modelId);
    if (validated) {
      return validated;
    }
    const preferredDefault =
      (this.snapshot.defaultModelId &&
        !isPrismId(this.snapshot.defaultModelId) &&
        this.validate(this.snapshot.defaultModelId)) ||
      this.snapshot.models.find((m) => !isPrismId(m.id))?.id ||
      this.snapshot.defaultModelId ||
      this.snapshot.models[0]?.id;
    return preferredDefault;
  }

  private async fetchFromCli(auggiePath: string, cwd?: string): Promise<ModelCatalogSnapshot> {
    const result = await runAuggie(['model', 'list', '--json'], {
      auggiePath,
      cwd,
      timeoutMs: 30_000,
    });
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || 'auggie model list failed');
    }
    const raw = stripBom(result.stdout).trim();
    const parsed = JSON.parse(raw) as {
      defaultModelId?: string;
      models?: Array<Record<string, unknown>>;
    };
    const models: CatalogModel[] = [];
    for (const row of parsed.models ?? []) {
      const id = String(row.id ?? '').trim();
      if (!id) {
        continue;
      }
      const effortRaw =
        (Array.isArray(row.selectableEffortLevels) && row.selectableEffortLevels) ||
        (Array.isArray(row.effortLevels) && row.effortLevels) ||
        [];
      models.push({
        id,
        label: String(row.displayName ?? row.shortName ?? id),
        provider: row.provider ? String(row.provider) : undefined,
        effortLevels: effortRaw.map(String),
        is500k:
          Boolean(row.is500k) ||
          isLongContextModel(id, `${row.displayName ?? ''} ${row.name ?? ''} ${row.shortName ?? ''}`),
      });
    }

    const defaultModelId =
      typeof parsed.defaultModelId === 'string' && models.some((m) => m.id === parsed.defaultModelId)
        ? parsed.defaultModelId
        : models[0]?.id;

    return {
      models,
      defaultModelId,
      fetchedAt: new Date().toISOString(),
    };
  }

  private async fetchFromSdk(): Promise<ModelCatalogSnapshot> {
    // Secondary path via SDK listModels (agent package export — not the AI SDK provider).
    const { listModels } = await import('@augmentcode/auggie-sdk');
    const result = await listModels();
    const models = (result.models ?? []).map((m) => ({
      id: m.id,
      label: m.displayName || m.id,
      effortLevels: [] as string[],
    }));
    const fromFlag =
      typeof result.defaultModelId === 'string' && models.some((m) => m.id === result.defaultModelId)
        ? result.defaultModelId
        : undefined;
    const fromIsDefault = result.models.find((m) => m.isDefault)?.id;
    const defaultModelId = fromFlag ?? fromIsDefault ?? models[0]?.id;

    return {
      models,
      defaultModelId,
      fetchedAt: new Date().toISOString(),
    };
  }
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

function isPrismId(id: string): boolean {
  return /prism|butler_/i.test(id);
}

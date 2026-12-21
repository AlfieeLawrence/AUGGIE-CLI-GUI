/**
 * Drop ACP callbacks from a transport generation that is no longer current.
 * Handlers must already carry `transportGeneration` / `isGenerationCurrent`.
 */

export interface GenerationAwareHandlers {
  transportGeneration?: number;
  isGenerationCurrent?: (generation: number) => boolean;
  onDisconnect?: (...args: any[]) => void;
  onChunk: (...args: any[]) => void;
  onStep: (...args: any[]) => void;
  onPlan?: (...args: any[]) => void;
  onSubagent?: (...args: any[]) => void;
  onToolActivity?: (...args: any[]) => void;
  onPermission: (...args: any[]) => void;
  onPermissionResolved?: (...args: any[]) => void;
  onPermissionsCleared?: (...args: any[]) => void;
  onUsage?: (...args: any[]) => void;
  onFileMutationHint?: (...args: any[]) => void;
  onAvailableCommands?: (...args: any[]) => void;
  onError: (...args: any[]) => void;
  onReady?: (...args: any[]) => void;
  onSoftResume?: (...args: any[]) => void;
  onContextBreak?: (...args: any[]) => void;
}

export function isHandlerGenerationCurrent(
  handlers: Pick<GenerationAwareHandlers, 'transportGeneration' | 'isGenerationCurrent'>,
): boolean {
  const gen = handlers.transportGeneration;
  return gen === undefined || !handlers.isGenerationCurrent || handlers.isGenerationCurrent(gen);
}

function wrap<A extends unknown[]>(
  handlers: GenerationAwareHandlers,
  fn: ((...args: A) => void) | undefined,
): ((...args: A) => void) | undefined {
  if (!fn) return undefined;
  return (...args: A) => {
    if (!isHandlerGenerationCurrent(handlers)) return;
    fn(...args);
  };
}

/** Stamp generation fields, then ignore every callback once that generation is stale. */
export function guardTransportHandlers<T extends GenerationAwareHandlers>(handlers: T): T {
  return {
    ...handlers,
    onDisconnect: wrap(handlers, handlers.onDisconnect),
    onChunk: (...args: unknown[]) => {
      if (!isHandlerGenerationCurrent(handlers)) return;
      handlers.onChunk(...args);
    },
    onStep: (...args: unknown[]) => {
      if (!isHandlerGenerationCurrent(handlers)) return;
      handlers.onStep(...args);
    },
    onPlan: wrap(handlers, handlers.onPlan),
    onSubagent: wrap(handlers, handlers.onSubagent),
    onToolActivity: wrap(handlers, handlers.onToolActivity),
    onPermission: (...args: unknown[]) => {
      if (!isHandlerGenerationCurrent(handlers)) return;
      handlers.onPermission(...args);
    },
    onPermissionResolved: wrap(handlers, handlers.onPermissionResolved),
    onPermissionsCleared: wrap(handlers, handlers.onPermissionsCleared),
    onUsage: wrap(handlers, handlers.onUsage),
    onFileMutationHint: wrap(handlers, handlers.onFileMutationHint),
    onAvailableCommands: wrap(handlers, handlers.onAvailableCommands),
    onError: (...args: unknown[]) => {
      if (!isHandlerGenerationCurrent(handlers)) return;
      handlers.onError(...args);
    },
    onReady: wrap(handlers, handlers.onReady),
    onSoftResume: wrap(handlers, handlers.onSoftResume),
    onContextBreak: wrap(handlers, handlers.onContextBreak),
  };
}

/**
 * Host-side map of per-tab AcpTransport instances + TabSessionState.
 */

import { AcpTransport, type AcpTransportHandlers, type AcpTransportOptions } from './acpTransport';
import type { ChangedFileRecord } from './changeMonitor';
import {
  clearTabSessionScopedAllows,
  createTabSessionState,
  hibernateTab,
  markSpawned,
  shouldHibernateTab,
  touchActivity,
  type TabSessionState,
} from './tabSession';
import {
  pruneTurnCheckpoints,
  recordTurnCheckpoints,
  type TurnCheckpoints,
} from './turnRewind';

export class TabSessionManager {
  private readonly states = new Map<string, TabSessionState>();
  private readonly transports = new Map<string, AcpTransport>();
  private hibernateTimer: ReturnType<typeof setInterval> | undefined;
  private readonly pendingGenerations = new Map<string, number>();

  generationOf(tabId: string): number {
    return this.states.get(tabId)?.transportGeneration ?? this.pendingGenerations.get(tabId) ?? 0;
  }

  getState(tabId: string): TabSessionState | undefined {
    return this.states.get(tabId);
  }

  ensureState(input: {
    tabId: string;
    title?: string;
    workspaceRoot: string;
    isReadOnly?: boolean;
    sessionId?: string;
    permissionMode?: TabSessionState['permissionMode'];
  }): TabSessionState {
    let s = this.states.get(input.tabId);
    if (!s) {
      s = createTabSessionState(input);
      s.transportGeneration = this.pendingGenerations.get(input.tabId) ?? 0;
      this.states.set(input.tabId, s);
    } else {
      if (input.title) s.title = input.title;
      if (input.sessionId) s.sessionId = input.sessionId;
      if (input.isReadOnly != null) s.isReadOnly = input.isReadOnly;
      if (input.workspaceRoot && s.worktreeSlug === undefined) s.workspaceRoot = input.workspaceRoot;
      if (input.permissionMode) s.permissionMode = input.permissionMode;
    }
    return s;
  }

  listStates(): TabSessionState[] {
    return [...this.states.values()];
  }

  getTransport(tabId: string): AcpTransport | undefined {
    return this.transports.get(tabId);
  }

  private onTransportCreated?: (tabId: string, transport: AcpTransport) => void;
  private onHibernated?: (tabId: string) => void;

  /**
   * Host hook run for every newly created transport shell (initial, soft restart,
   * post-hibernation) so per-tab handlers/terminal/fs bridges are never lost.
   */
  setOnTransportCreated(cb: ((tabId: string, transport: AcpTransport) => void) | undefined): void {
    this.onTransportCreated = cb;
  }

  setOnHibernated(cb: ((tabId: string) => void) | undefined): void {
    this.onHibernated = cb;
  }

  /** Lazy: create transport shell (not yet started). */
  getOrCreateTransport(tabId: string): AcpTransport {
    let t = this.transports.get(tabId);
    if (!t) {
      t = new AcpTransport();
      const state = this.states.get(tabId);
      if (state) state.transportGeneration += 1;
      else this.pendingGenerations.set(tabId, (this.pendingGenerations.get(tabId) ?? 0) + 1);
      this.transports.set(tabId, t);
      this.onTransportCreated?.(tabId, t);
    }
    return t;
  }

  setHandlers(tabId: string, handlers: AcpTransportHandlers): void {
    this.getOrCreateTransport(tabId).setHandlers(handlers);
  }

  async startTab(tabId: string, options: AcpTransportOptions): Promise<AcpTransport> {
    const transport = this.getOrCreateTransport(tabId);
    const state = this.ensureState({
      tabId,
      workspaceRoot: options.workspaceRoot,
      sessionId: options.sessionId,
      title: options.tabTitle,
      isReadOnly: Boolean(options.tools?.length),
    });
    await transport.start({
      ...options,
      tabId,
      tabTitle: state.title,
      sessionId: state.sessionId || options.sessionId,
    });
    this.states.set(
      tabId,
      markSpawned(state, transport.nativeSessionId || state.sessionId),
    );
    return transport;
  }

  async softRestart(tabId: string, options: AcpTransportOptions): Promise<AcpTransport> {
    const state = this.states.get(tabId);
    const sessionId = state?.sessionId || options.sessionId;
    const existing = this.transports.get(tabId);
    if (existing) {
      await existing.dispose();
      this.transports.delete(tabId);
    }
    return this.startTab(tabId, { ...options, sessionId });
  }

  async hibernate(tabId: string): Promise<void> {
    const state = this.states.get(tabId);
    const transport = this.transports.get(tabId);
    if (!state || !transport) return;
    await transport.dispose();
    this.transports.delete(tabId);
    this.states.set(tabId, hibernateTab(state));
    this.onHibernated?.(tabId);
  }

  touch(tabId: string): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, touchActivity(s));
  }

  setTurning(tabId: string, isTurning: boolean): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, isTurning, lastActivityAt: Date.now() });
  }

  setPendingApproval(tabId: string, hasPendingApproval: boolean): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, hasPendingApproval });
  }

  setTitle(tabId: string, title: string): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, title: title.trim() || s.title });
  }

  setSessionId(tabId: string, sessionId: string | undefined): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, sessionId });
  }

  setReadOnly(tabId: string, isReadOnly: boolean): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, isReadOnly });
  }

  setChangeMonitor(
    tabId: string,
    monitor: { changedFiles: Map<string, ChangedFileRecord>; filesChangedExpanded?: boolean },
  ): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, {
      ...s,
      changedFiles: monitor.changedFiles,
      filesChangedExpanded:
        monitor.filesChangedExpanded !== undefined
          ? monitor.filesChangedExpanded
          : s.filesChangedExpanded,
    });
  }

  setFilesChangedExpanded(tabId: string, expanded: boolean): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, filesChangedExpanded: expanded });
  }

  clearChangedFiles(tabId: string): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, {
      ...s,
      changedFiles: new Map(),
      turnCheckpoints: new Map(),
      filesChangedExpanded: false,
    });
  }

  /** Merge one finished turn's per-path pre-edit snapshots into the rewind ledger. */
  recordTurnCheckpoints(
    tabId: string,
    turnKey: string,
    entries: ReadonlyArray<{ path: string; before: string | null }>,
  ): void {
    const s = this.states.get(tabId);
    if (!s || !entries.length) return;
    this.states.set(tabId, {
      ...s,
      turnCheckpoints: recordTurnCheckpoints(s.turnCheckpoints, turnKey, entries),
    });
  }

  /** Drop checkpoints for turns >= target after an Edit & Rewind. */
  pruneTurnCheckpoints(
    tabId: string,
    orderedTurnKeys: readonly string[],
    targetTurnKey: string,
  ): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, {
      ...s,
      turnCheckpoints: pruneTurnCheckpoints(s.turnCheckpoints, orderedTurnKeys, targetTurnKey),
    });
  }

  /** Replace the whole checkpoint map (e.g. after disk rehydrate). */
  setTurnCheckpoints(tabId: string, checkpoints: TurnCheckpoints): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, turnCheckpoints: checkpoints });
  }

  /**
   * Stop this tab's auggie child (SIGTERM, SIGKILL after 2s) without dropping
   * session, queue, permissions, or the change monitor.
   */
  async shutdownTransport(tabId: string, opts?: { hibernate?: boolean }): Promise<void> {
    const transport = this.transports.get(tabId);
    if (transport) {
      await transport.forceStop(2000);
      this.transports.delete(tabId);
    }
    const state = this.states.get(tabId);
    if (state && opts?.hibernate) {
      this.states.set(tabId, hibernateTab(state));
    }
  }

  setPermissionMode(tabId: string, permissionMode: TabSessionState['permissionMode']): void {
    const s = this.states.get(tabId);
    if (!s) return;
    this.states.set(tabId, { ...s, permissionMode });
    void this.transports.get(tabId)?.setPermissionPreset(permissionMode);
  }

  getExplicitPaths(tabId: string): Set<string> {
    return this.ensureState({
      tabId,
      workspaceRoot: '',
    }).explicitlyAllowedPaths;
  }

  /** Attention flags for inactive tab pills. */
  attentionByTab(activeTabId: string | undefined): Record<
    string,
    { streaming: boolean; approval: boolean; readOnly: boolean; backgroundAgents: number }
  > {
    const out: Record<
      string,
      { streaming: boolean; approval: boolean; readOnly: boolean; backgroundAgents: number }
    > = {};
    for (const s of this.states.values()) {
      out[s.tabId] = {
        streaming: s.isTurning && s.tabId !== activeTabId,
        approval: s.hasPendingApproval && s.tabId !== activeTabId,
        readOnly: s.isReadOnly,
        backgroundAgents: [...s.backgroundAgents.values()].filter((a) => a.status === 'running')
          .length,
      };
    }
    return out;
  }

  startHibernateWatcher(input: {
    idleHibernateMinutes: () => number;
    activeTabId: () => string | undefined;
  }): void {
    this.stopHibernateWatcher();
    this.hibernateTimer = setInterval(() => {
      const minutes = input.idleHibernateMinutes();
      const active = input.activeTabId();
      for (const s of [...this.states.values()]) {
        if (
          shouldHibernateTab({
            state: s,
            isActive: s.tabId === active,
            idleHibernateMinutes: minutes,
          })
        ) {
          void this.hibernate(s.tabId);
        }
      }
    }, 60_000);
  }

  stopHibernateWatcher(): void {
    if (this.hibernateTimer) {
      clearInterval(this.hibernateTimer);
      this.hibernateTimer = undefined;
    }
  }

  async disposeTab(tabId: string): Promise<void> {
    const state = this.states.get(tabId);
    if (state) clearTabSessionScopedAllows(state);
    const t = this.transports.get(tabId);
    if (t) {
      await t.dispose();
      this.transports.delete(tabId);
    }
    this.states.delete(tabId);
  }

  async disposeAll(): Promise<void> {
    this.stopHibernateWatcher();
    for (const id of [...this.transports.keys()]) {
      await this.disposeTab(id);
    }
    this.states.clear();
  }
}

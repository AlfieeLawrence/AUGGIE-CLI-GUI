/**
 * Browser-safe live-task view reducers. The webview ignores messages whose
 * tabId is not the visible tab.
 */

export type ActiveTaskKind = 'shell' | 'mcp' | 'tool';

export interface LiveTaskView {
  tabId: string;
  id: string;
  kind: ActiveTaskKind;
  fullCommand: string;
  displayLabel: string;
  startedAt: number;
  extraCount: number;
  output: string;
  needsInteractiveTerminal?: boolean;
  sticky?: boolean;
}

export function acceptLiveTaskForTab(msgTabId: string, activeTabId: string): boolean {
  return Boolean(msgTabId) && msgTabId === activeTabId;
}

export function reduceLiveTaskState(
  current: LiveTaskView | null,
  activeTabId: string,
  msg: {
    tabId: string;
    task: Omit<LiveTaskView, 'tabId' | 'output'> | null;
    output?: string;
  },
): LiveTaskView | null {
  if (!acceptLiveTaskForTab(msg.tabId, activeTabId)) return current;
  if (!msg.task) return null;
  const same = current && current.id === msg.task.id && current.tabId === msg.tabId;
  return {
    ...msg.task,
    tabId: msg.tabId,
    output: msg.output != null ? msg.output : same ? current!.output : '',
  };
}

export function reduceLiveTaskChunk(
  current: LiveTaskView | null,
  activeTabId: string,
  msg: { tabId: string; taskId: string; text: string },
): LiveTaskView | null {
  if (!acceptLiveTaskForTab(msg.tabId, activeTabId)) return current;
  if (!current || current.id !== msg.taskId || current.tabId !== msg.tabId) return current;
  return { ...current, output: current.output + msg.text };
}

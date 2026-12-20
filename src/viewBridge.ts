/**
 * Shared message bridge for the sidebar view and the full-screen Agents Panel.
 * Both views receive the same host messages and read the same TabSession state.
 * Attaching a view never starts an Auggie process.
 */

export interface BridgeView {
  postMessage(message: unknown): unknown;
}

export class ViewBridge<TView extends BridgeView = BridgeView> {
  private readonly views = new Map<string, TView>();

  attach(id: string, view: TView): void {
    this.views.set(id, view);
  }

  detach(id: string): void {
    this.views.delete(id);
  }

  has(id: string): boolean {
    return this.views.has(id);
  }

  get size(): number {
    return this.views.size;
  }

  ids(): string[] {
    return [...this.views.keys()];
  }

  post(message: unknown, only?: string): void {
    for (const [id, view] of this.views) {
      if (only && id !== only) continue;
      void view.postMessage(message);
    }
  }

  postTo(id: string, message: unknown): void {
    this.post(message, id);
  }
}

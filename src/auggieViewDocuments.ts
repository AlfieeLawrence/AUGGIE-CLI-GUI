/**
 * Read-only virtual documents for generated views such as /models and /diagnostics.
 * Documents use the `auggie-view:` scheme, so VS Code never marks them dirty.
 */

export const AUGGIE_VIEW_SCHEME = 'auggie-view';
export const AUTO_TIERS_VIEW_PATH = '/Auggie Auto Tiers.md';
export const STARTUP_DIAGNOSTICS_VIEW_PATH = '/Auggie Startup Diagnostics.json';

export interface ViewUri {
  scheme: string;
  path: string;
  toString(): string;
}

export interface ViewChangeEmitter<T> {
  readonly event: (listener: (value: T) => unknown) => { dispose(): void };
  fire(value: T): void;
  dispose(): void;
}

export function auggieViewUriParts(viewPath: string): { scheme: string; path: string } {
  return { scheme: AUGGIE_VIEW_SCHEME, path: viewPath.startsWith('/') ? viewPath : `/${viewPath}` };
}

export class AuggieViewDocumentProvider<U extends ViewUri = ViewUri> {
  private readonly contents = new Map<string, string>();

  constructor(
    private readonly emitter: ViewChangeEmitter<U>,
    private readonly makeUri: (parts: { scheme: string; path: string }) => U,
  ) {}

  get onDidChange() {
    return this.emitter.event;
  }

  uriFor(viewPath: string): U {
    return this.makeUri(auggieViewUriParts(viewPath));
  }

  /** Store content and notify VS Code so an open document refreshes in place. */
  setContent(viewPath: string, content: string): U {
    const uri = this.uriFor(viewPath);
    this.contents.set(uri.path, content);
    this.emitter.fire(uri);
    return uri;
  }

  provideTextDocumentContent(uri: ViewUri): string {
    return this.contents.get(uri.path) ?? '';
  }

  dispose(): void {
    this.contents.clear();
    this.emitter.dispose();
  }
}

let activeProvider: AuggieViewDocumentProvider | undefined;

export function setAuggieViewDocumentProvider(provider: AuggieViewDocumentProvider | undefined): void {
  activeProvider = provider;
}

export function getAuggieViewDocumentProvider(): AuggieViewDocumentProvider | undefined {
  return activeProvider;
}

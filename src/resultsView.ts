import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { FunctionRef, Match } from './bridge';
import { relativePath } from './navigation';

export type Scope =
  | { kind: 'workspace'; name: string }
  | { kind: 'file'; name: string }
  | { kind: 'clipboard'; name: string }
  | { kind: 'function'; name: string; file: string };

export type ViewState =
  | { kind: 'empty' }
  | { kind: 'scanning'; percent: number | null }
  | { kind: 'error'; message: string; action?: { label: string; command: 'selectPython' | 'retry' } }
  | { kind: 'results'; scope: Scope; matches: Match[]; total: number; summary: string; threshold: number; expanded?: number; canGoBack?: boolean };

export type ViewMessage =
  | { type: 'ready' | 'scan' | 'cancel' | 'selectPython' | 'retry' | 'back' }
  | { type: 'threshold'; value: number }
  | { type: 'compare'; index: number }
  | { type: 'open'; index: number; side: 'a' | 'b' };

export class ResultsView implements vscode.WebviewViewProvider {
  static readonly id = 'deepcsim.results';
  private view?: vscode.WebviewView;
  private current: ViewState = { kind: 'empty' };

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly onMessage: (message: ViewMessage) => void,
  ) {}

  get state(): ViewState {
    return this.current;
  }

  show(state: ViewState): void {
    this.current = state;
    this.post();
  }

  /** Expands the score breakdown of one result, next to the diff it belongs to. */
  expand(index: number): void {
    if (this.current.kind === 'results') {
      this.current = { ...this.current, expanded: index };
      void this.view?.webview.postMessage({ type: 'expand', index });
    }
  }

  async reveal(): Promise<void> {
    await vscode.commands.executeCommand(`${ResultsView.id}.focus`, { preserveFocus: true });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.onDidReceiveMessage((message: ViewMessage) =>
      message.type === 'ready' ? this.post() : this.onMessage(message));
    view.onDidDispose(() => (this.view = undefined));
    view.webview.html = this.html(view.webview, media);
  }

  private post(): void {
    const state = this.current;
    const withPath = (fn: FunctionRef) => ({ ...fn, path: relativePath(fn) });
    void this.view?.webview.postMessage({
      type: 'state',
      state: state.kind === 'results'
        ? { ...state, matches: state.matches.map(m => ({ score: m.score, a: withPath(m.a), b: withPath(m.b) })) }
        : state,
    });
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString('hex');
    const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${asset('results.css')}">
  <title>DeepCSIM results</title>
</head>
<body>
  <main id="root"></main>
  <script nonce="${nonce}" src="${asset('results.js')}"></script>
</body>
</html>`;
  }
}

import * as vscode from 'vscode';
import type { FunctionRef, Match } from './bridge';
import { locateFunction } from './matches';

export const SCHEME = 'deepcsim';

/** Serves scanned function sources as read-only documents for the diff editor. */
export class SnapshotProvider implements vscode.TextDocumentContentProvider {
  private readonly sources = new Map<string, string>();
  private counter = 0;

  add(fn: FunctionRef): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${++this.counter}/${fn.name}.py` });
    this.sources.set(uri.toString(), fn.source + '\n');
    return uri;
  }

  release(uri: vscode.Uri): void {
    this.sources.delete(uri.toString());
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.sources.get(uri.toString()) ?? '# This comparison has expired. Open it again from the DeepCSIM panel.\n';
  }
}

export const percent = (match: Match) => `${Math.round(match.score.composite)}%`;

export const relativePath = (fn: FunctionRef) =>
  fn.file ? vscode.workspace.asRelativePath(fn.file).replace(/\\/g, '/') : 'Clipboard';

export async function compare(snapshots: SnapshotProvider, match: Match): Promise<void> {
  const { a, b } = match;
  const title = `${a.name} ↔ ${b.name} (${percent(match)})`;
  await vscode.commands.executeCommand('vscode.diff', snapshots.add(a), snapshots.add(b), title, { preview: true });
}

export async function openFunction(fn: FunctionRef): Promise<void> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(fn.file));
  const line = locateFunction(document.getText(), fn);
  if (line === undefined) {
    void vscode.window.showWarningMessage(`${fn.name} is no longer in ${relativePath(fn)}. Scan again to refresh the results.`);
    return;
  }
  const range = document.lineAt(line).range;
  const start = range.start.with({ character: document.lineAt(line).firstNonWhitespaceCharacterIndex });
  await vscode.window.showTextDocument(document, { selection: new vscode.Range(start, start) });
}

export async function peek(uri: vscode.Uri, line: number, { b }: Match): Promise<void> {
  const locations = [new vscode.Location(vscode.Uri.file(b.file), new vscode.Position(b.start - 1, 0))];
  await vscode.commands.executeCommand('editor.action.peekLocations', uri, new vscode.Position(line, 0), locations, 'peek');
}

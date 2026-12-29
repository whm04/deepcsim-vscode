import * as vscode from 'vscode';
import type { Match } from './bridge';
import { locateFunction, matchesByFunction } from './matches';
import { percent, relativePath } from './navigation';

export class SimilarityCodeLens implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  constructor(private readonly known: () => readonly Match[]) {}

  refresh(): void {
    this.changed.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!vscode.workspace.getConfiguration('deepcsim', document.uri).get('codeLens', true)) {
      return [];
    }
    const text = document.getText();
    return matchesByFunction(this.known(), document.uri.fsPath).flatMap(({ fn, matches }) => {
      const line = locateFunction(text, fn);
      if (line === undefined) {
        return [];
      }
      const range = new vscode.Range(line, 0, line, 0);
      const best = matches[0];
      return [
        new vscode.CodeLens(range, {
          title: matches.length === 1 ? '1 similar function' : `${matches.length} similar functions`,
          tooltip: 'Show in the DeepCSIM panel',
          command: 'deepcsim.showFunction', arguments: [fn],
        }),
        new vscode.CodeLens(range, {
          title: `best match ${percent(best)} in ${relativePath(best.b)}`,
          tooltip: `Peek at ${best.b.name}`,
          command: 'deepcsim.peek', arguments: [document.uri, line, best],
        }),
        new vscode.CodeLens(range, {
          title: 'Compare', tooltip: `Compare with ${best.b.name}`,
          command: 'deepcsim.compare', arguments: [best],
        }),
      ];
    });
  }
}

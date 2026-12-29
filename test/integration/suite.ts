import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { ViewState } from '../../src/resultsView';

type Results = Extract<ViewState, { kind: 'results' }>;

/** Runs inside VS Code, with test/fixtures/demo open. */
export async function run(): Promise<void> {
  const config = vscode.workspace.getConfiguration('deepcsim');
  await config.update('pythonPath', process.env.DEEPCSIM_TEST_PYTHON, vscode.ConfigurationTarget.Global);
  await config.update('threshold', 70, vscode.ConfigurationTarget.Global);

  const [uri] = await vscode.workspace.findFiles('src/core/similarity.py');
  const editor = await vscode.window.showTextDocument(uri);
  const { getState } = await vscode.extensions.getExtension('whm04.deepcsim-vscode')!.activate();
  const results = (): Results => {
    const state: ViewState = getState();
    assert.equal(state.kind, 'results', JSON.stringify(state));
    return state as Results;
  };
  const lenses = async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri))
    .map(lens => lens.command!);
  const step = async (name: string, body: () => Promise<void>) => {
    await body();
    console.log(`  ok: ${name}`);
  };

  await step('cursor outside a function explains what to do', async () => {
    await vscode.commands.executeCommand('deepcsim.findSimilarFunctions');
    const state = getState();
    assert.equal(state.kind, 'error');
    assert.match(state.message, /inside a function/);
  });

  await step('finds functions similar to the one at the cursor', async () => {
    editor.selection = new vscode.Selection(5, 4, 5, 4);
    await vscode.commands.executeCommand('deepcsim.findSimilarFunctions');
    assert.deepEqual(results().matches.map(m => m.b.name), ['similarity_score', 'cosine_distance', 'cosine_sim']);
  });

  await step('shows CodeLens that leads to the panel, peek and diff', async () => {
    const commands = await lenses();
    assert.deepEqual(commands.map(c => c.title), ['3 similar functions', 'best match 97% in src/utils/math.py', 'Compare']);
    for (const { command, arguments: args } of commands) {
      await vscode.commands.executeCommand(command, ...args!);
    }
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputTextDiff);
    const right = await vscode.workspace.openTextDocument(input.modified);
    assert.match(right.getText(), /^def similarity_score/);
    assert.equal(right.languageId, 'python');
  });

  await step('scans the workspace', async () => {
    await vscode.commands.executeCommand('deepcsim.scanWorkspace');
    assert.equal(results().scope.kind, 'workspace');
    assert.equal(results().total, 6);
  });

  await step('finds files similar to one chosen in the explorer', async () => {
    await vscode.commands.executeCommand('deepcsim.findSimilarFiles', uri);
    assert.equal(results().scope.kind, 'file');
    assert.equal(results().total, 3);
  });

  await step('searches for clipboard code', async () => {
    const before = await vscode.env.clipboard.readText();
    try {
      await vscode.env.clipboard.writeText('def f(p, q):\n    p = p / np.linalg.norm(p)\n    q = q / np.linalg.norm(q)\n    return np.dot(p, q)\n');
      await vscode.commands.executeCommand('deepcsim.findSimilarToClipboard');
    } finally {
      await vscode.env.clipboard.writeText(before);
    }
    assert.equal(results().matches[0].b.name, 'cosine_sim');
  });

  await step('clears results and CodeLens', async () => {
    await vscode.commands.executeCommand('deepcsim.clearResults');
    assert.equal(getState().kind, 'empty');
    assert.equal((await lenses()).length, 0);
  });
}

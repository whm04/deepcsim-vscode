import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import { BridgeError, type FunctionRef, type Match, runBridge, type ScanResult, type Target } from './bridge';
import { SimilarityCodeLens } from './codeLens';
import { locateFunction, matchesFor, mergeFileScan } from './matches';
import { compare, openFunction, peek, SCHEME, SnapshotProvider } from './navigation';
import { findPython } from './python';
import { ResultsView, type Scope, type ViewMessage, type ViewState } from './resultsView';

export function activate(context: vscode.ExtensionContext) {
  const controller = new Controller(context);
  return {
    /** For integration tests. */
    getState: (): ViewState => controller.view.state,
  };
}

type Results = Extract<ViewState, { kind: 'results' }>;

const plural = (count: number, noun: string) => `${count.toLocaleString('en')} ${noun}${count === 1 ? '' : 's'}`;

class Controller {
  readonly view: ResultsView;
  private readonly script: string;
  private readonly snapshots = new SnapshotProvider();
  private readonly lens = new SimilarityCodeLens(() => this.known);
  private readonly status = vscode.window.createStatusBarItem('deepcsim', vscode.StatusBarAlignment.Left, 0);
  private readonly log = vscode.window.createOutputChannel('DeepCSIM');
  /** Everything CodeLens knows, which may be more than the panel shows. */
  private known: Match[] = [];
  private running?: AbortController;
  private overviewRetry?: () => Promise<void>;
  private retry?: () => Promise<void>;
  /** The last search that was not about a single function, for the panel's back link. */
  private overview?: Results;

  constructor(context: vscode.ExtensionContext) {
    this.script = context.asAbsolutePath('python/bridge.py');
    this.view = new ResultsView(context.extensionUri, message => void this.guard(() => this.receive(message)));
    this.status.name = 'DeepCSIM';
    this.idleStatus();
    this.status.show();

    const command = (name: string, run: (...args: any[]) => unknown) =>
      vscode.commands.registerCommand(`deepcsim.${name}`, (...args) => this.guard(async () => { await run(...args); }));

    context.subscriptions.push(
      this.status, this.log, { dispose: () => this.running?.abort() },
      vscode.window.registerWebviewViewProvider(ResultsView.id, this.view),
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this.snapshots),
      vscode.languages.registerCodeLensProvider({ language: 'python', scheme: 'file' }, this.lens),
      command('scanWorkspace', () => this.scanWorkspace()),
      command('findSimilarFunctions', () => this.findSimilarFunctions()),
      command('findSimilarFiles', (uri?: vscode.Uri) => this.findSimilarFiles(uri)),
      command('findSimilarToClipboard', () => this.findSimilarToClipboard()),
      command('clearResults', () => this.clear()),
      command('openSettings', () => this.openSettings('')),
      command('showResults', () => this.view.reveal()),
      command('showFunction', (fn: FunctionRef) => this.showFunction(fn)),
      command('compare', (match: Match) => compare(this.snapshots, match)),
      command('peek', peek),
      vscode.workspace.onDidCloseTextDocument(document => {
        if (document.uri.scheme === SCHEME) {
          this.snapshots.release(document.uri);
        }
      }),
      vscode.workspace.onDidSaveTextDocument(document => void this.onSave(document)),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('deepcsim.codeLens')) {
          this.lens.refresh();
        }
      }),
    );
  }

  private async guard(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.appendLine(message);
      void vscode.window.showErrorMessage(`DeepCSIM: ${message}`);
    }
  }

  // Commands

  private async scanWorkspace(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const folder = folders.length > 1
      ? await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Folder to scan for similar functions' })
      : folders[0];
    if (!folder) {
      if (!folders.length) {
        void vscode.window.showInformationMessage('Open a folder to scan it with DeepCSIM.');
      }
      return;
    }
    await this.present(folder, () => ({ kind: 'workspace' }), result => {
      this.known = result.matches;
      return { scope: { kind: 'workspace', name: folder.name }, matches: result.matches };
    });
  }

  private async findSimilarFunctions(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const folder = editor && this.folderOf(editor.document);
    if (!editor || !folder) {
      return;
    }
    const line = editor.selection.active.line + 1;
    await this.presentFile(folder, editor.document, line);
  }

  private async findSimilarFiles(uri?: vscode.Uri): Promise<void> {
    const document = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    const folder = document && this.folderOf(document);
    if (document && folder) {
      await this.presentFile(folder, document);
    }
  }

  private async findSimilarToClipboard(): Promise<void> {
    const active = vscode.window.activeTextEditor?.document.uri;
    const folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
    const text = await vscode.env.clipboard.readText();
    if (!folder || !text.trim()) {
      void vscode.window.showInformationMessage(folder ? 'The clipboard is empty.' : 'Open a folder to search it with DeepCSIM.');
      return;
    }
    await this.present(folder, () => ({ kind: 'clipboard', text }), result => {
      if (!result.targets) {
        throw new BridgeError('no-function', 'The clipboard has no Python function. Copy a whole function, including its def line.');
      }
      return { scope: { kind: 'clipboard', name: 'Clipboard' }, matches: result.matches };
    });
  }

  private async presentFile(folder: vscode.WorkspaceFolder, document: vscode.TextDocument, line?: number): Promise<void> {
    const file = document.uri.fsPath;
    await this.present(folder, () => ({ kind: 'file', file, text: document.getText(), line }), result => {
      this.known = mergeFileScan(this.known, file, result.matches);
      if (!line) {
        return { scope: { kind: 'file', name: basename(file) }, matches: result.matches };
      }
      if (!result.cursor) {
        throw new BridgeError('no-function', 'Place the cursor inside a function, then try again.');
      }
      return {
        scope: { kind: 'function', name: result.cursor.name, file: basename(file) },
        matches: matchesFor(result.matches, result.cursor),
      };
    });
  }

  private async showFunction(fn: FunctionRef): Promise<void> {
    const matches = matchesFor(this.known, fn);
    this.supersede();
    this.retry = async () => {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(fn.file));
      const folder = this.folderOf(document);
      if (folder) {
        await this.presentFile(folder, document, (locateFunction(document.getText(), fn) ?? fn.start - 1) + 1);
      }
    };
    this.countStatus({ kind: 'function', name: fn.name, file: fn.file }, matches.length);
    this.showResults({
      kind: 'results', scope: { kind: 'function', name: fn.name, file: basename(fn.file) },
      matches, total: matches.length, summary: '', threshold: this.config(vscode.Uri.file(fn.file)).get('threshold', 80),
    });
    await this.view.reveal();
  }

  private clear(): void {
    this.supersede();
    this.known = [];
    this.overview = undefined;
    this.lens.refresh();
    this.idleStatus();
    this.view.show({ kind: 'empty' });
  }

  private openSettings(name: string): Thenable<unknown> {
    return vscode.commands.executeCommand('workbench.action.openSettings', `deepcsim.${name}`);
  }

  private async receive(message: ViewMessage): Promise<void> {
    switch (message.type) {
      case 'scan': return this.scanWorkspace();
      case 'cancel': return this.running?.abort();
      case 'retry': return this.retry?.();
      case 'threshold': return this.setThreshold(message.value);
      case 'back': return this.goBack();
      case 'selectPython': return this.selectPython();
    }
    if (message.type !== 'open' && message.type !== 'compare') {
      return;
    }
    const match = this.view.state.kind === 'results' ? this.view.state.matches[message.index] : undefined;
    if (!match) {
      return;
    }
    if (message.type === 'open') {
      await openFunction(match[message.side]);
    } else {
      this.view.expand(message.index);
      await compare(this.snapshots, match);
    }
  }

  private showResults(state: Results): void {
    if (state.scope.kind === 'function') {
      this.view.show({ ...state, canGoBack: this.overview !== undefined });
    } else {
      this.overview = state;
      this.view.show(state);
    }
  }

  private goBack(): void {
    if (this.overview) {
      this.supersede();
      this.retry = this.overviewRetry;
      this.view.show(this.overview);
      this.countStatus(this.overview.scope, this.overview.total);
    }
  }

  private async setThreshold(value: number): Promise<void> {
    const state = this.view.state;
    if (state.kind !== 'results' || !Number.isFinite(value)) {
      return;
    }
    const config = this.config(vscode.workspace.workspaceFolders?.[0]?.uri);
    const defined = config.inspect('threshold');
    await config.update('threshold', value,
      defined?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
        : defined?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global);

    // Everything above a higher threshold is already here, unless the list was cut short.
    if (value >= state.threshold && state.total === state.matches.length) {
      const enough = (match: Match) => match.score.composite >= value;
      const matches = state.matches.filter(enough);
      this.known = this.known.filter(enough);
      this.lens.refresh();
      this.showResults({ ...state, matches, total: matches.length, threshold: value, expanded: undefined });
      this.countStatus(state.scope, matches.length);
    } else {
      await this.retry?.();
    }
  }

  // Scanning

  /** Runs a scan and shows its progress, results or failure in the panel. */
  private async present(
    folder: vscode.WorkspaceFolder,
    target: () => Target,
    select: (result: ScanResult) => { scope: Scope; matches: Match[] },
  ): Promise<void> {
    const previous: ViewState = this.view.state.kind === 'scanning' ? { kind: 'empty' } : this.view.state;
    this.retry = () => this.present(folder, target, select);
    this.running?.abort();
    const run = (this.running = new AbortController());
    const current = () => this.running === run;

    const progress = (percent: number | null) => {
      if (current() && !run.signal.aborted) {
        this.view.show({ kind: 'scanning', percent });
        this.setStatus(`$(sync~spin) DeepCSIM${percent === null ? '' : ` ${percent}%`}`, 'DeepCSIM is comparing functions');
      }
    };
    progress(null);
    void this.view.reveal();

    try {
      const result = await this.scan(folder, target(), run.signal, progress);
      if (!current() || run.signal.aborted) {
        return;
      }
      const { scope, matches } = select(result);
      if (scope.kind !== 'function') {
        this.overviewRetry = this.retry;
      }
      // Only a function scope narrows the list; the others can be capped by the bridge.
      const total = scope.kind === 'function' ? matches.length : result.total;
      const skipped = result.skipped ? `, ${plural(result.skipped, 'file')} skipped (unreadable or invalid)` : '';
      this.showResults({
        kind: 'results', scope, matches, total,
        summary: `${plural(result.files, 'file')} compared${skipped}`,
        threshold: this.config(folder.uri).get('threshold', 80),
      });
      this.countStatus(scope, total);
      this.lens.refresh();
    } catch (error) {
      if (!current()) {
        return;
      }
      this.idleStatus();
      this.lens.refresh();
      this.view.show(run.signal.aborted ? previous : this.failure(error));
    } finally {
      if (current()) {
        this.running = undefined;
      }
    }
  }

  private async scan(
    folder: vscode.WorkspaceFolder, target: Target, signal: AbortSignal, onProgress?: (percent: number | null) => void,
  ): Promise<ScanResult> {
    const config = this.config(folder.uri);
    const python = await findPython(folder.uri, dirname(this.script));
    this.log.appendLine(`Scanning ${folder.uri.fsPath} (${target.kind}) with ${python}`);
    return runBridge({
      python, script: this.script, directory: folder.uri.fsPath, target, signal, onProgress,
      threshold: config.get('threshold', 80),
      minStatements: config.get('minStatements', 3),
      exclude: config.get('exclude', []),
    });
  }

  private failure(error: unknown): ViewState {
    const message = error instanceof Error ? error.message : String(error);
    this.log.appendLine(message);
    const code = error instanceof BridgeError ? error.code : '';
    if (code === 'python-missing' || code === 'python-version') {
      return { kind: 'error', message, action: { label: 'Choose Python interpreter', command: 'selectPython' } };
    }
    return { kind: 'error', message, action: { label: 'Try again', command: 'retry' } };
  }

  private async onSave(document: vscode.TextDocument): Promise<void> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (document.languageId !== 'python' || !folder || this.running || !this.config(document.uri).get('scanOnSave', false)) {
      return;
    }
    // In the background: refresh CodeLens and leave the panel as it is.
    const run = (this.running = new AbortController());
    try {
      const file = document.uri.fsPath;
      const result = await this.scan(folder, { kind: 'file', file, text: document.getText() }, run.signal);
      if (!run.signal.aborted) {
        this.known = mergeFileScan(this.known, file, result.matches);
        this.lens.refresh();
      }
    } catch (error) {
      this.log.appendLine(`Refresh on save failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      if (this.running === run) {
        this.running = undefined;
      }
    }
  }

  // Setup help

  private async selectPython(): Promise<void> {
    if (vscode.extensions.getExtension('ms-python.python')) {
      await vscode.commands.executeCommand('python.setInterpreter');
      await this.retry?.();
    } else {
      await this.openSettings('pythonPath');
    }
  }

  // Helpers

  /** Stops the running scan and keeps it from touching the panel again. */
  private supersede(): void {
    const running = this.running;
    this.running = undefined;
    running?.abort();
    if (this.known.length) {
      this.setStatus('$(check) DeepCSIM', 'Show similar functions');
    }
  }

  private config(scope?: vscode.Uri): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('deepcsim', scope);
  }

  private folderOf(document: vscode.TextDocument): vscode.WorkspaceFolder | undefined {
    const folder = document.languageId === 'python' ? vscode.workspace.getWorkspaceFolder(document.uri) : undefined;
    if (!folder) {
      void vscode.window.showInformationMessage('DeepCSIM needs a saved Python file inside an open folder.');
    }
    return folder;
  }

  private idleStatus(): void {
    this.setStatus('$(search) DeepCSIM', 'Scan the workspace for similar functions', 'deepcsim.scanWorkspace');
  }

  private countStatus(scope: Scope, total: number): void {
    const noun = scope.kind === 'function' ? 'similar function' : 'similar pair';
    this.setStatus(`$(check) DeepCSIM: ${plural(total, noun)}`, `${scope.name}: show the results`);
  }

  private setStatus(text: string, tooltip: string, command = 'deepcsim.showResults'): void {
    Object.assign(this.status, { text, tooltip, command });
  }
}

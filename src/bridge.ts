import { spawn } from 'node:child_process';
import { dirname } from 'node:path';

export interface Score {
  structural: number;
  semantic: number;
  metric: number;
  composite: number;
}

/** A function as it was when scanned. `file` is empty for clipboard code. */
export interface FunctionRef {
  file: string;
  name: string;
  start: number;
  end: number;
  source: string;
}

export interface Match {
  score: Score;
  a: FunctionRef;
  b: FunctionRef;
}

export interface ScanResult {
  matches: Match[];
  /** Number of matches before the bridge capped the list. */
  total: number;
  files: number;
  skipped: number;
  /** Number of functions found in the file or clipboard being compared. */
  targets: number;
  cursor: FunctionRef | null;
}

export type Target =
  | { kind: 'workspace' }
  | { kind: 'file'; file: string; text: string; line?: number }
  | { kind: 'clipboard'; text: string };

export interface ScanRequest {
  python: string;
  script: string;
  directory: string;
  threshold: number;
  minStatements: number;
  exclude: string[];
  target: Target;
  signal?: AbortSignal;
  onProgress?: (percent: number | null) => void;
}

export class BridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function runBridge(request: ScanRequest): Promise<ScanResult> {
  const { target, signal } = request;
  const args = [
    '-B', '-X', 'utf8', '-W', 'ignore', request.script, request.directory,
    '--threshold', String(request.threshold),
    '--min-statements', String(request.minStatements),
    ...request.exclude.map(name => `--exclude=${name}`),
  ];
  if (target.kind === 'file') {
    args.push('--file', target.file);
    if (target.line) {
      args.push('--line', String(target.line));
    }
  } else if (target.kind === 'clipboard') {
    args.push('--clipboard');
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new BridgeError('cancelled', 'Scan cancelled.'));
      return;
    }
    // Not the workspace: Windows looks for executables in the working directory first.
    const child = spawn(request.python, args, { cwd: dirname(request.script), windowsHide: true });
    const abort = () => child.kill();
    signal?.addEventListener('abort', abort, { once: true });

    let stdout = '';
    let pending = '';
    const errors: string[] = [];
    const readLine = (line: string) => {
      if (!line.trim()) {
        return;
      }
      try {
        request.onProgress?.(JSON.parse(line).percent);
      } catch {
        errors.push(line);
      }
    };

    child.stdout.setEncoding('utf8').on('data', chunk => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', chunk => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop() ?? '';
      lines.forEach(readLine);
    });
    // The process may exit before reading its input; 'close' reports why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(target.kind === 'workspace' ? '' : target.text);

    child.on('error', error => {
      signal?.removeEventListener('abort', abort);
      reject(new BridgeError('python-missing', `Could not start Python (${request.python}): ${error.message}`));
    });
    child.on('close', code => {
      signal?.removeEventListener('abort', abort);
      readLine(pending);
      if (signal?.aborted) {
        reject(new BridgeError('cancelled', 'Scan cancelled.'));
        return;
      }
      try {
        const output = JSON.parse(stdout);
        if (output.error) {
          reject(new BridgeError(output.error.code, output.error.message));
        } else {
          resolve(output);
        }
      } catch {
        reject(new BridgeError('crashed', errors.join('\n') || `Python exited with code ${code}.`));
      }
    });
  });
}

import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { BridgeError } from './bridge';

const PROBE = 'import sys; print(sys.version_info[0] * 1000 + sys.version_info[1], sys.executable)';
const MINIMUM = 3008;

/** Setting, then the Python extension's selection, then the newest one on PATH. */
export async function findPython(scope: vscode.Uri, cwd: string): Promise<string> {
  const configured = vscode.workspace.getConfiguration('deepcsim', scope).get<string>('pythonPath', '').trim();
  if (configured) {
    return configured;
  }
  const selected = await selectedInterpreter(scope);
  if (selected) {
    return selected;
  }
  const names = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  // The newest understands the most syntax.
  const [newest] = (await Promise.all(names.map(name => probe(name, cwd))))
    .filter(found => found !== undefined && found.version >= MINIMUM)
    .sort((a, b) => b!.version - a!.version);
  if (!newest) {
    throw new BridgeError('python-missing', 'No Python 3.8 or newer was found.');
  }
  return newest.path;
}

async function selectedInterpreter(scope: vscode.Uri): Promise<string | undefined> {
  const extension = vscode.extensions.getExtension('ms-python.python');
  if (!extension) {
    return undefined;
  }
  try {
    const environments = (await extension.activate())?.environments;
    const environment = await environments?.resolveEnvironment(environments.getActiveEnvironmentPath(scope));
    return environment?.executable?.uri?.fsPath;
  } catch {
    return undefined;
  }
}

function probe(command: string, cwd: string): Promise<{ version: number; path: string } | undefined> {
  return new Promise(resolve => {
    execFile(command, ['-X', 'utf8', '-c', PROBE], { cwd, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const match = /^(\d+) (.+)$/.exec(stdout.trim());
      resolve(error || !match ? undefined : { version: Number(match[1]), path: match[2] });
    });
  });
}

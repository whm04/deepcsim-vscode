// Copies the parts of deepcsim that the extension uses from .venv into python/deepcsim.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const [version, source] = execFileSync(python, ['-X', 'utf8', '-I', '-c',
  'import importlib.metadata as m, importlib.util as u, os; print(m.version("deepcsim")); print(os.path.dirname(u.find_spec("deepcsim").origin))',
], { encoding: 'utf8' }).trim().split(/\r?\n/);

const target = join(root, 'python/deepcsim');
rmSync(target, { recursive: true, force: true });
mkdirSync(join(target, 'core'), { recursive: true });
const core = readdirSync(join(source, 'core')).filter(name => name.endsWith('.py')).map(name => `core/${name}`);
for (const name of ['__init__.py', 'constants.py', ...core]) {
  copyFileSync(join(source, name), join(target, name));
}
copyFileSync(join(root, 'LICENSE'), join(target, 'LICENSE'));
writeFileSync(join(target, 'VERSION'), `${version}\n`);
console.log(`Copied deepcsim ${version}`);

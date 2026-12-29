import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { BridgeError, runBridge, type ScanRequest } from '../src/bridge';

const root = resolve(__dirname, '../..');
const python = process.env.DEEPCSIM_TEST_PYTHON
  ?? join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const temporary: string[] = [];
after(() => temporary.forEach(path => rmSync(path, { recursive: true, force: true })));

function project(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'deepcsim é '));
  temporary.push(directory);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), text);
  }
  return directory;
}

const scan = (directory: string, options: Partial<ScanRequest> = {}) => runBridge({
  python, script: join(root, 'python/bridge.py'), directory,
  threshold: 80, minStatements: 3, exclude: [], target: { kind: 'workspace' }, ...options,
});

const total = (name: string, item = 'item') =>
  `def ${name}(${item}s):\n    result = 0\n    for ${item} in ${item}s:\n        result += ${item}.price\n    return result\n`;
const failsWith = (code: string) => (error: unknown) => error instanceof BridgeError && error.code === code;

test('scores the demo project like the library does', async () => {
  const file = join(root, 'test/fixtures/demo/src/core/similarity.py');
  const { readFileSync } = await import('node:fs');
  const result = await scan(join(root, 'test/fixtures/demo'), {
    threshold: 70, target: { kind: 'file', file, text: readFileSync(file, 'utf8'), line: 6 },
  });
  assert.equal(result.cursor?.name, 'compute_similarity');
  assert.deepEqual(result.matches.map(m => [m.b.name, m.score.composite]),
    [['similarity_score', 97], ['cosine_distance', 88.68], ['cosine_sim', 78.93]]);
});

test('finds duplicates across files, paths with spaces and accents included', async () => {
  const percents: (number | null)[] = [];
  const result = await scan(project({ 'a.py': total('orders'), 'sub dir/b.py': total('invoices', 'line') }),
    { onProgress: percent => percents.push(percent) });
  assert.equal(result.total, 1);
  assert.equal(result.files, 2);
  assert.match(result.matches[0].b.source, /^def invoices\(lines\):\n {4}result = 0/);
  assert.equal(percents[0], null);
  assert.equal(percents.at(-1), 100);
});

test('compares functions within one file and keeps same-named methods apart', async () => {
  const method = total('total').replace(/^/gm, '    ');
  const { matches } = await scan(project({ 'a.py': `class A:\n${method}\nclass B:\n${method}` }));
  assert.deepEqual(matches.map(m => [m.a.name, m.b.name]), [['A.total', 'B.total']]);
  assert.match(matches[0].a.source, /^def total/);
});

test('does not match a function with one nested inside it', async () => {
  const nested = `def outer(items):\n${total('inner').replace(/^/gm, '    ')}\n`;
  assert.equal((await scan(project({ 'a.py': nested }), { threshold: 0 })).total, 0);
});

test('uses the editor text rather than the saved file', async () => {
  const directory = project({ 'a.py': 'x = 1\n', 'b.py': total('invoices') });
  const file = join(directory, 'a.py');
  const { matches } = await scan(directory, { target: { kind: 'file', file, text: '\r\n' + total('orders').replace(/\n/g, '\r\n') } });
  assert.deepEqual(matches.map(m => [m.a.name, m.a.start, m.b.name]), [['orders', 2, 'invoices']]);
});

test('searches for indented clipboard code', async () => {
  const text = total('pasted').replace(/^(?=.)/gm, '    ');
  const { matches, targets } = await scan(project({ 'b.py': total('invoices') }), { target: { kind: 'clipboard', text } });
  assert.equal(targets, 1);
  assert.deepEqual(matches.map(m => [m.a.file, m.b.name]), [['', 'invoices']]);
});

test('ignores small functions unless the cursor is in one', async () => {
  const directory = project({ 'a.py': 'def one():\n    return 1\n', 'b.py': 'def two():\n    return 2\n' + total('big') });
  assert.equal((await scan(directory)).total, 0);
  assert.equal((await scan(directory, { minStatements: 0 })).total, 1);
  const file = join(directory, 'a.py');
  const target = { kind: 'file', file, text: 'def one():\n    return 1\n', line: 1 } as const;
  assert.deepEqual((await scan(directory, { target, threshold: 0 })).matches.map(m => m.b.name), ['big']);
});

test('skips excluded, hidden and invalid files', async () => {
  const result = await scan(project({
    'a.py': total('a'), 'build/b.py': total('b'), '.venv/c.py': total('c'), 'broken.py': 'def (', 'nul.py': 'x = "\0"',
  }), { exclude: ['build'] });
  assert.equal(result.total, 0);
  assert.equal(result.files, 1);
  assert.equal(result.skipped, 2);
});

test('handles an empty folder', async () => {
  assert.equal((await scan(project({}))).total, 0);
});

test('reports problems with a code', async () => {
  const directory = project({ 'a.py': '' });
  await assert.rejects(scan(directory, { target: { kind: 'clipboard', text: 'def (' } }), failsWith('syntax'));
  await assert.rejects(scan(join(directory, 'missing')), failsWith('no-directory'));
  await assert.rejects(scan(directory, { python: join(directory, 'no-python') }), failsWith('python-missing'));
});

test('can be cancelled mid-scan', async () => {
  const source = Array.from({ length: 1500 }, (_, i) => total(`f${i}`)).join('\n');
  const abort = new AbortController();
  await assert.rejects(scan(project({ 'a.py': source }), {
    signal: abort.signal, onProgress: percent => percent !== null && abort.abort(),
  }), failsWith('cancelled'));
});

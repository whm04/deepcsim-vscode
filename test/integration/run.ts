import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = resolve(__dirname, '../../..');
// Set by VS Code's own terminal; it would make the test instance start as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

runTests({
  extensionDevelopmentPath: root,
  extensionTestsPath: join(__dirname, 'suite.js'),
  extensionTestsEnv: {
    DEEPCSIM_TEST_PYTHON: process.env.DEEPCSIM_TEST_PYTHON
      ?? join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
  },
  launchArgs: [
    join(root, 'test/fixtures/demo'), '--disable-extensions', '--disable-workspace-trust',
    '--user-data-dir', mkdtempSync(join(tmpdir(), 'deepcsim-vscode-')),
  ],
}).catch(error => {
  console.error(error);
  process.exit(1);
});

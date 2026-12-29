# DeepCSIM for VS Code

Find similar and duplicated Python functions as you work. DeepCSIM compares the structure of your code rather than its text, so it still finds copies whose variables were renamed.

It uses the [deepcsim](https://github.com/whm04/deepcsim) library and runs entirely on your computer.

![Functions similar to compute_similarity, listed on the right of the editor](docs/similar-functions.png)

## Features

- **Scan the workspace** and list similar functions, best match first.
- **Find similar functions** to the one under your cursor: right-click and choose **DeepCSIM**, or press `Shift+Alt+D`.
- **Links above functions** show how many similar functions exist, with a quick peek and comparison.
- **Minimum score slider** in the panel to see more or fewer matches.
- **Compare** two functions in the diff editor.
- **Why similar?** breaks each score into structure, meaning and metrics.
- **Find code similar to your clipboard** to check whether a snippet already exists in your project.

![Two similar functions side by side, with the score explained](docs/compare.png)

## Getting started

1. Open a folder that contains Python files.
2. Click **DeepCSIM** in the status bar to scan the workspace. Results open on the right.

There is nothing else to install: the `deepcsim` library is included. The extension runs it with the Python you already have, version 3.8 or newer. It uses the interpreter selected in the Python extension or, without that extension, the newest one on your PATH.

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `deepcsim.threshold` | `80` | Minimum score to report, from 0 to 100 |
| `deepcsim.minStatements` | `3` | Ignore functions smaller than this |
| `deepcsim.exclude` | `node_modules`, `site-packages`, `build`, `dist`, `env` | File and folder names to skip |
| `deepcsim.pythonPath` | empty | Python interpreter to use |
| `deepcsim.codeLens` | `true` | Show links above functions |
| `deepcsim.scanOnSave` | `false` | Refresh a file's matches when you save it |

## Good to know

- Comparisons stay side by side in narrow windows because the extension turns off `diffEditor.useInlineViewWhenSpaceIsLimited` by default. This applies to all diffs, including Git. Set it to `true` in your settings to restore the VS Code default.
- Links above functions appear after the first scan.
- Files that use syntax newer than your Python version are skipped. The panel shows how many.
- Results are a snapshot. Scan again after larger edits.
- A workspace scan compares every pair of functions. 2,000 functions took about 15 seconds on a laptop, and doubling the functions takes about four times as long.
- The panel lists at most the 2,000 best matches.
- The extension is disabled in untrusted workspaces because it runs Python.

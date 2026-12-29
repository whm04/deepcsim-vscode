"""Bridge between the VS Code extension and the deepcsim library.

stdout carries exactly one JSON document: a result, or {"error": {code, message}}.
stderr carries progress, one JSON object per line.

The pairwise loop lives here rather than in deepcsim.scan_directory because the
library keys functions by bare name (same-named methods overwrite each other)
and never compares functions within one file. Scores come from the library.

Keep the syntax compatible with old Pythons, so that an unsupported interpreter
reaches the version check instead of failing with a SyntaxError.
"""

import argparse
import ast
import json
import os
import sys
import textwrap
import tokenize

MAX_MATCHES = 2000


class BridgeError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class Function:
    __slots__ = ("file", "name", "start", "end", "source", "metrics", "is_target")

    def __init__(self, file, name, node, lines, metrics, is_target):
        self.file = file
        self.name = name
        self.start = node.lineno
        self.end = node.end_lineno
        self.source = textwrap.dedent("\n".join(lines[self.start - 1:self.end]))
        self.metrics = metrics
        self.is_target = is_target

    def to_json(self):
        return {
            "file": self.file,
            "name": self.name,
            "start": self.start,
            "end": self.end,
            "source": self.source,
        }


def emit_progress(stage, percent=None):
    print(json.dumps({"stage": stage, "percent": percent}), file=sys.stderr, flush=True)


def load_library():
    """Import the copy of deepcsim that ships next to this file."""
    if sys.version_info < (3, 8):
        raise BridgeError(
            "python-version",
            "DeepCSIM needs Python 3.8 or newer, but {} is Python {}.{}.".format(
                sys.executable, *sys.version_info[:2]
            ),
        )
    from deepcsim import CodeAnalyzer, SimilarityCalculator
    from deepcsim.constants import is_ignored

    return CodeAnalyzer, SimilarityCalculator, is_ignored


def named_functions(tree):
    """Yield (qualified name, node) for every function, including nested ones."""
    stack = [(tree, "")]
    while stack:
        node, prefix = stack.pop()
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                name = prefix + child.name
                if not isinstance(child, ast.ClassDef):
                    yield name, child
                stack.append((child, name + "."))
            else:
                stack.append((child, prefix))


def extract(CodeAnalyzer, source, file, is_target=False):
    tree = ast.parse(source, filename=file or "<clipboard>")
    analyzer = CodeAnalyzer(source, file)
    lines = source.split("\n")
    return [
        Function(file, name, node, lines, analyzer._extract_metrics(node), is_target)
        for name, node in sorted(named_functions(tree), key=lambda item: item[1].lineno)
    ]


def python_files(directory, is_ignored, exclude):
    def skip(name):
        return is_ignored(name) or name in exclude

    for root, dirs, files in os.walk(directory):
        dirs[:] = sorted(d for d in dirs if not skip(d))
        for name in sorted(files):
            if name.endswith(".py") and not skip(name):
                yield os.path.join(root, name)


def same_path(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def overlaps(a, b):
    """True when one function is nested in the other."""
    return a.file == b.file and a.start <= b.end and b.start <= a.end


def compare(SimilarityCalculator, functions, threshold):
    """Compare every target with every other function, each pair once.

    `functions` must list the targets first.
    """
    target_count = sum(f.is_target for f in functions)
    count = len(functions)
    total = sum(count - i - 1 for i in range(target_count)) or 1
    done = 0
    last_percent = -1
    found = []

    for i in range(target_count):
        a = functions[i]
        for j in range(i + 1, count):
            b = functions[j]
            # Structure is the slowest score and worth at most 50 points, so
            # skip it when the other two already rule the pair out.
            best_possible = (
                50
                + 0.3 * SimilarityCalculator.calculate_semantic(a.metrics, b.metrics)
                + 0.2 * SimilarityCalculator.calculate_metric(a.metrics, b.metrics)
            )
            if best_possible + 0.01 < threshold or overlaps(a, b):
                continue
            score = SimilarityCalculator.calculate_all(a.metrics, b.metrics)
            if score["composite"] >= threshold:
                found.append((score, a, b))

        done += count - i - 1
        percent = done * 100 // total
        if percent != last_percent:
            last_percent = percent
            emit_progress("compare", percent)

    found.sort(key=lambda m: (-m[0]["composite"], m[1].file, m[1].start, m[2].file, m[2].start))
    return found


def run(args):
    CodeAnalyzer, SimilarityCalculator, is_ignored = load_library()
    if not os.path.isdir(args.directory):
        raise BridgeError("no-directory", "Folder not found: {}".format(args.directory))

    emit_progress("read")
    functions = []
    cursor = None

    if args.file or args.clipboard:
        source = sys.stdin.read()
        if args.clipboard:
            source = textwrap.dedent(source)
        try:
            functions = extract(CodeAnalyzer, source, args.file or "", is_target=True)
        except (SyntaxError, ValueError) as error:
            where = os.path.basename(args.file) if args.file else "The clipboard"
            raise BridgeError("syntax", "{} is not valid Python: {}".format(where, error))
        if args.line:
            enclosing = [f for f in functions if f.start <= args.line <= f.end]
            cursor = max(enclosing, key=lambda f: f.start, default=None)

    whole_workspace = not (args.file or args.clipboard)
    files = skipped = 0
    for path in python_files(args.directory, is_ignored, set(args.exclude)):
        if args.file and same_path(path, args.file):
            continue
        try:
            with tokenize.open(path) as handle:
                functions += extract(CodeAnalyzer, handle.read(), path, whole_workspace)
            files += 1
        except (OSError, SyntaxError, ValueError, RecursionError):
            skipped += 1

    eligible = [
        f for f in functions
        if f is cursor or f.metrics.num_statements >= args.min_statements
    ]
    found = compare(SimilarityCalculator, eligible, args.threshold)

    return {
        "matches": [
            {"score": score, "a": a.to_json(), "b": b.to_json()}
            for score, a, b in found[:MAX_MATCHES]
        ],
        "total": len(found),
        "files": files + (1 if args.file else 0),
        "skipped": skipped,
        "targets": sum(f.is_target for f in functions),
        "cursor": cursor.to_json() if cursor else None,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory")
    parser.add_argument("--threshold", type=float, default=80.0)
    parser.add_argument("--min-statements", type=int, default=3)
    parser.add_argument("--exclude", action="append", default=[])
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--file", help="compare this file; its text is read from stdin")
    target.add_argument("--clipboard", action="store_true", help="compare the code on stdin")
    parser.add_argument("--line", type=int, help="1-based cursor line in --file")
    args = parser.parse_args()

    try:
        result = run(args)
    except BridgeError as error:
        result = {"error": {"code": error.code, "message": str(error)}}
    print(json.dumps(result))


if __name__ == "__main__":
    main()

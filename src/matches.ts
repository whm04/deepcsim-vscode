import type { FunctionRef, Match } from './bridge';

const normalize = (file: string) => (process.platform === 'win32' ? file.toLowerCase() : file);

export const sameFile = (a: string, b: string) => normalize(a) === normalize(b);

export const sameFunction = (a: FunctionRef, b: FunctionRef) =>
  sameFile(a.file, b.file) && a.name === b.name && a.start === b.start;

/** Matches involving `fn`, turned so that `fn` is always side `a`. */
export function matchesFor(matches: readonly Match[], fn: FunctionRef): Match[] {
  return matches.flatMap(match => {
    if (sameFunction(match.a, fn)) {
      return [match];
    }
    return sameFunction(match.b, fn) ? [{ score: match.score, a: match.b, b: match.a }] : [];
  });
}

/** The functions of `file` that have matches, each with its matches, best first. */
export function matchesByFunction(matches: readonly Match[], file: string): { fn: FunctionRef; matches: Match[] }[] {
  const functions = new Map<string, FunctionRef>();
  for (const { a, b } of matches) {
    for (const fn of [a, b]) {
      if (sameFile(fn.file, file)) {
        functions.set(`${fn.start}:${fn.name}`, fn);
      }
    }
  }
  return [...functions.values()].map(fn => ({ fn, matches: matchesFor(matches, fn) }));
}

/** Replace everything known about `file` with the matches of a fresh scan of it. */
export function mergeFileScan(known: readonly Match[], file: string, fresh: readonly Match[]): Match[] {
  return [...known.filter(m => !sameFile(m.a.file, file) && !sameFile(m.b.file, file)), ...fresh]
    .sort((x, y) => y.score.composite - x.score.composite);
}

/**
 * Current 0-based line of a scanned function, or undefined if it is gone.
 * Edits move functions after a scan, so take the closest definition of that name.
 */
export function locateFunction(text: string, fn: FunctionRef): number | undefined {
  const name = fn.name.slice(fn.name.lastIndexOf('.') + 1);
  const definition = new RegExp(`^\\s*(?:async\\s+)?def\\s+${name}\\s*[(\\[]`, 'u');
  let best: number | undefined;
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    if (definition.test(line) && (best === undefined || Math.abs(index - fn.start + 1) < Math.abs(best - fn.start + 1))) {
      best = index;
    }
  });
  return best;
}

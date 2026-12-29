import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionRef, Match } from '../src/bridge';
import { locateFunction, matchesByFunction, matchesFor, mergeFileScan } from '../src/matches';

const fn = (file: string, name: string, start = 1): FunctionRef => ({ file, name, start, end: start + 3, source: '' });
const match = (a: FunctionRef, b: FunctionRef, composite: number): Match =>
  ({ a, b, score: { structural: 0, semantic: 0, metric: 0, composite } });
const [a, b, c] = [fn('/a.py', 'a'), fn('/b.py', 'b'), fn('/c.py', 'c')];

test('turns matches so the requested function comes first', () => {
  assert.deepEqual(matchesFor([match(a, b, 90), match(c, a, 85), match(b, c, 80)], a).map(m => [m.a.name, m.b.name]),
    [['a', 'b'], ['a', 'c']]);
});

test('lists both functions of a match within one file', () => {
  const other = fn('/a.py', 'other', 10);
  assert.deepEqual(matchesByFunction([match(a, other, 90)], '/a.py').map(x => [x.fn.name, x.matches[0].b.name]),
    [['a', 'other'], ['other', 'a']]);
});

test('a file scan replaces only what involves that file', () => {
  const merged = mergeFileScan([match(a, b, 90), match(b, c, 85)], '/a.py', [match(a, c, 95)]);
  assert.deepEqual(merged.map(m => m.score.composite), [95, 85]);
});

test('locates moved, async and generic functions, nearest first', () => {
  assert.equal(locateFunction('\n\n\ndef run():\n  pass', fn('', 'run')), 3);
  assert.equal(locateFunction('class A:\n  def run(self): ...\nclass B:\n  async def run(self): ...', fn('', 'B.run', 4)), 3);
  assert.equal(locateFunction('def run[T](x: T): ...', fn('', 'run')), 0);
  assert.equal(locateFunction('def runner(): ...', fn('', 'run')), undefined);
});

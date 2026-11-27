# Diff two texts faster — make.fun diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Barkie303/diff-speed-01-run-20261126-v1/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Barkie303/diff-speed-01-run-20261126-v1/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns byte-identical
patches, about 2.5× faster on the practice set.

## How it works

The patch rule is makefun-diff's own: common line prefix, then common
suffix, then Myers's greedy search with the deletion tie-break, then hunks
of up to 3 kept lines of context, runs at most 6 kept lines apart sharing a
hunk. The speed comes from how that search is run, not from a different
search:

- **Lines become integers.** Every distinct line text is interned once per
  run, so the hot loops compare numbers, never strings.
- **Flat search state.** The search's furthest point per diagonal lives in
  one `Int32Array` per edit depth (kept for the walk back), instead of a
  linked list of path objects — no per-step allocation.
- **No wasted checks.** The two edge diagonals are handled apart from the
  interior ones, so the interior loop needs no bounds checks, and no array
  is filled with a sentinel it never needs.
- **Deterministic by construction.** Fixed work, no clock, no randomness:
  two runs on the same set write byte-identical answers.

`main.ts` is the standard driver: it reads `/input/cases.json`, answers
each case with `run()`, and writes `/output/answers.json`.

## Verified locally

- Practice set: 4/4 cases byte-identical to makefun-diff 1.0.0 and to the
  kit's expected answers (kit scorer: `passed: 1`).
- 4,000 randomized small cases plus hand-written edge cases (empty texts,
  no trailing newline, CRLF mixes, swapped and doubled lines, shared vs
  separate hunks): all byte-identical to the reference.
- Two runs on the practice set: byte-identical outputs.
- Practice-set CPU time: ~0.67 s vs the house baseline's ~1.66 s
  (about 2.5× faster), whole-process wall ~0.84 s vs ~1.72 s.

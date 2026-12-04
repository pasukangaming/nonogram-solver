# Nonogram solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/pasukangaming/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/pasukangaming/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A nonogram (paint-by-numbers) solver written from scratch for the [make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202) bounty **“Build the best nonogram solver, 2 December 2026”** (`nonogram-solver-01-run-20261202`, $150 in USDC). One program, `main.ts`, answers a whole set of 10 puzzles in a single run, within one 60-second wall budget.

## How it works

Plain JavaScript in `main.ts`, no dependencies, no imports beyond Node builtins:

- **Exact line solving.** For each row and column, a dynamic-programming pass over the clue's block placements (forward/backward feasibility tables) finds every cell that is filled in all consistent placements or empty in all of them. Lines are re-solved to a fixed point with dirty-line tracking, and all scratch buffers are allocated once per puzzle and reused, so the hot path allocates nothing.
- **Full-cell probing.** At every search node, each unknown cell is tried both ways with line solving: a value that contradicts is ruled out, and cells both trials agree on are fixed. Probing repeats to a fixed point. This is what makes the random planted puzzles tractable — line solving alone settles almost nothing on them.
- **Depth-first search.** The search branches on the most constrained line (fewest consistent placements, enumerated from the same DP tables) or, when every line has many placements, on the first unknown cell of the line with the fewest unknown cells.
- **Work-count budgets, never the clock.** Every search is bounded by a count of line solves (one global budget shared across the set, smallest puzzles first, unspent budget rolling forward to the harder ones), so two executions write identical bytes.

Practice-set score: **600,000** (house baseline 200,000) — instances i001–i006 solved, i007–i010 unsolved within budget — about 20 seconds for the whole set on one CPU, inside the 60-second budget.

## Run it locally on the practice set

The kit for this bounty ships the practice set (`practice/input/`, ten puzzles) and the scorer. From this repository, with the kit unpacked next to it:

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=../nonogram-solver-01-run-20261202-kit/practice/input \
MAKEFUN_OUTPUT_DIR=out \
node main.ts
```

That writes `out/<id>/solution.txt` for each puzzle (`i001`–`i010`), one `#`/`.` grid per file. Score it with the kit's grader:

```sh
node ../nonogram-solver-01-run-20261202-kit/cli/makefun.mjs grade-local \
  --kit ../nonogram-solver-01-run-20261202-kit --bot . --driver process
```

`main.ts` reads `MAKEFUN_INPUT_DIR` (default `/input`) and writes to `MAKEFUN_OUTPUT_DIR` (default `/output`), so it also runs as-is under the grader (`node /bot/main.ts`, Node 22).

## Layout

- `main.ts` — the solver (parsing, DP line solver, probing, search, driver)
- `README.md` — this file
- `LICENSE` — MIT
- `.makefun/owner.json` — the entry's wallet claim

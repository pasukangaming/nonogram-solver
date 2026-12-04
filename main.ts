// Nonogram solver — written from scratch for the make.fun bounty
// "Build the best nonogram solver, 2 December 2026" (nonogram-solver-01-run-20261202).
//
// One program answers a whole set of 10 puzzles in a single run:
//   node main.ts            (Node 22, no dependencies, builtins only)
// Reads  MAKEFUN_INPUT_DIR  (default /input)  — <id>/puzzle.txt
// Writes MAKEFUN_OUTPUT_DIR (default /output) — <id>/solution.txt
//
// Method: exact DP line solving to a fixed point, full-cell probing at
// every search node, and depth-first search that branches on the most
// constrained line (or, failing that, the most constrained cell). All
// budgets are counted in line solves, never in wall-clock time, so two
// runs on the same set write byte-identical output.
//
// Cell states: 0 = unknown, 1 = filled, 2 = empty.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const rows = [];
  const cols = [];
  for (let y = 0; y < h; y++) {
    const t = lines[1 + y].trim();
    rows.push(t === "0" ? [] : t.split(/\s+/).map(Number));
  }
  for (let x = 0; x < w; x++) {
    const t = lines[1 + h + x].trim();
    cols.push(t === "0" ? [] : t.split(/\s+/).map(Number));
  }
  return { width: w, height: h, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver
// ---------------------------------------------------------------------------
//
// For one line (an array of cell states) and its clue, work out which
// cells are filled in every consistent placement and which are empty in
// every consistent placement. Two dynamic-programming tables drive it:
//
//   fwd[j][i] = the first j blocks can be placed inside cells [0, i)
//   bwd[j][i] = blocks j..k-1 can be placed inside cells [i, L)
//
// A cell may be empty when some split j has fwd[j][c] and bwd[j][c+1];
// it may be filled when some block j can cover it with the blocks before
// and after it still fitting. Cells that may be only one way are forced;
// a cell that may be neither way means the line contradicts its clue.
//
// The same tables also enumerate the line's consistent placements, which
// is how the search branches: a whole line at a time.
//
// Scratch buffers are allocated once per puzzle and reused by every line
// solve, so the hot path allocates nothing except the placement lists.

class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.maxLen = maxLen;
    // fwd has (maxBlocks+1) rows of (maxLen+1) entries; bwd (maxBlocks+1) x (maxLen+2).
    this.fwd = new Uint8Array((maxBlocks + 1) * (maxLen + 1));
    this.bwd = new Uint8Array((maxBlocks + 1) * (maxLen + 2));
    this.emptyPref = new Int32Array(maxLen + 1);
    this.filledPref = new Int32Array(maxLen + 1);
    this.canEmpty = new Uint8Array(maxLen);
    this.cover = new Int32Array(maxLen + 1);
    this.placement = new Uint8Array(maxLen);
  }

  // Fill the fwd/bwd tables and the prefix counts for one line. Returns
  // false when no placement of the clue fits the known cells at all.
  analyze(line, clue) {
    const L = line.length;
    const k = clue.length;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const emptyPref = this.emptyPref;
    const filledPref = this.filledPref;
    const W1 = this.maxLen + 1;
    const W2 = this.maxLen + 2;

    for (let i = 0; i < L; i++) {
      emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
      filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
    }

    // fwd[0][i]: no block placed yet, so [0, i) must hold no filled cell.
    for (let i = 0; i <= L; i++) fwd[i] = filledPref[i] === 0 ? 1 : 0;
    // Boundary: j >= 1 blocks can never fit in zero cells.
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        // Cell i-1 stays empty: first j blocks fit in [0, i-1).
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        if (!ok) {
          // Block j-1 ends at i: it spans [i-len, i).
          const s = i - len;
          if (s >= 0 && emptyPref[i] - emptyPref[s] === 0) {
            if (j === 1) {
              ok = fwd[s] === 1;
            } else {
              // A separator cell s-1 must be empty (not filled) before the block.
              ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
            }
          }
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;

    // bwd[k][i]: no blocks left, so [i, L) must hold no filled cell.
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledPref[L] - filledPref[i] === 0 ? 1 : 0;
    // Boundary: blocks j..k-1 (j < k) can never fit in zero cells.
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        // Cell i stays empty: blocks j.. fit in [i+1, L).
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        if (!ok) {
          // Block j starts at i: it spans [i, i+len).
          const e = i + len;
          if (e <= L && emptyPref[e] - emptyPref[i] === 0) {
            if (j === k - 1) {
              ok = bwd[k * W2 + e] === 1;
            } else {
              ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
            }
          }
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    return true;
  }

  // Solve one line in place: `line` holds the current states, `out`
  // receives the forced states (UNKNOWN where the line does not decide).
  // Returns false on contradiction.
  solve(line, clue, out) {
    if (!this.analyze(line, clue)) return false;
    const L = line.length;
    const k = clue.length;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const emptyPref = this.emptyPref;
    const W1 = this.maxLen + 1;
    const W2 = this.maxLen + 2;

    // Which cells can be empty?
    const canEmpty = this.canEmpty;
    for (let c = 0; c < L; c++) {
      canEmpty[c] = 0;
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }

    // Which cells can be filled? Sweep each block's feasible starts and
    // mark the covered range with a difference array.
    const cover = this.cover;
    for (let i = 0; i <= L; i++) cover[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const prev = j * W1;
      const next = (j + 1) * W2;
      for (let s = 0; s + len <= L; s++) {
        if (emptyPref[s + len] - emptyPref[s] !== 0) continue;
        const left =
          j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right =
          j === k - 1
            ? bwd[k * W2 + e] === 1
            : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        if (!right) continue;
        cover[s]++;
        cover[e]--;
      }
    }

    let run = 0;
    for (let c = 0; c < L; c++) {
      run += cover[c];
      const mayFill = run > 0;
      const mayEmpty = canEmpty[c] === 1;
      if (!mayFill && !mayEmpty) return false;
      out[c] = mayFill && mayEmpty ? UNKNOWN : mayFill ? FILLED : EMPTY;
    }
    return true;
  }

  // Enumerate the line's consistent placements (each a Uint8Array of 0/1,
  // 1 = filled), stopping after `cap` of them. Returns { count, list }:
  // count is capped at cap + 1, list holds the placements found (at most
  // cap + 1 of them) or null when the line contradicts its clue.
  placements(line, clue, cap) {
    if (!this.analyze(line, clue)) return null;
    const L = line.length;
    const k = clue.length;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const emptyPref = this.emptyPref;
    const filledPref = this.filledPref;
    const W1 = this.maxLen + 1;
    const W2 = this.maxLen + 2;
    const list = [];
    const cur = this.placement;
    cur.fill(0);

    const noFilled = (a, b) => filledPref[b] - filledPref[a] === 0;
    const noEmpty = (a, b) => emptyPref[b] - emptyPref[a] === 0;

    const gen = (j, pos) => {
      if (list.length > cap) return;
      if (j === k) {
        // All blocks placed: the tail must hold no filled cell.
        if (!noFilled(pos, L)) return;
        list.push(Uint8Array.from(cur));
        return;
      }
      const len = clue[j];
      const prev = j * W1;
      const next = (j + 1) * W2;
      for (let s = pos; s + len <= L; s++) {
        if (list.length > cap) return;
        // Cells [pos, s) stay empty: they must hold no filled cell.
        if (!noFilled(pos, s)) break;
        if (!noEmpty(s, s + len)) continue;
        const left =
          j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right =
          j === k - 1
            ? bwd[k * W2 + e] === 1
            : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        if (!right) continue;
        for (let c = s; c < e; c++) cur[c] = 1;
        gen(j + 1, e + 1);
        for (let c = s; c < e; c++) cur[c] = 0;
        // A later start only helps if the skipped cell can be empty.
        if (line[s] === FILLED) break;
      }
    };
    gen(0, 0);
    return { count: list.length, list };
  }
}

// ---------------------------------------------------------------------------
// Whole-grid solver: propagation, line probing, line-branching search
// ---------------------------------------------------------------------------

class Solver {
  constructor(puzzle) {
    this.puzzle = puzzle;
    const { width: W, height: H } = puzzle;
    this.W = W;
    this.H = H;
    let maxBlocks = 0;
    for (const c of puzzle.rows) maxBlocks = Math.max(maxBlocks, c.length);
    for (const c of puzzle.cols) maxBlocks = Math.max(maxBlocks, c.length);
    this.ls = new LineSolver(Math.max(W, H), maxBlocks);
    this.work = 0; // line solves spent, the only budget currency
    this.budget = Infinity;
    // Scratch line buffers, reused by every propagation pass.
    this.rowBuf = new Int8Array(W);
    this.rowOut = new Int8Array(W);
    this.colBuf = new Int8Array(H);
    this.colOut = new Int8Array(H);
    this.rowDirty = new Uint8Array(H);
    this.colDirty = new Uint8Array(W);
  }

  // Propagate line solving to a fixed point on `grid` (edited in place).
  // Returns "solved" | "stuck" | "contradiction" | "budget".
  // `seedRow`/`seedCol` optionally limit the first pass to the lines around
  // one freshly written line: a seeded row dirties that row and every
  // column, a seeded column dirties that column and every row; -1/-1
  // means "all lines dirty".
  propagate(grid, seedRow = -1, seedCol = -1) {
    const { width: W, height: H, rows, cols } = this.puzzle;
    const { ls, rowBuf, rowOut, colBuf, colOut, rowDirty, colDirty } = this;
    rowDirty.fill(0);
    colDirty.fill(0);
    if (seedRow < 0 && seedCol < 0) {
      rowDirty.fill(1);
      colDirty.fill(1);
    } else if (seedRow >= 0 && seedCol >= 0) {
      // One cell changed: only its row and its column are dirty.
      rowDirty[seedRow] = 1;
      colDirty[seedCol] = 1;
    } else if (seedRow >= 0) {
      rowDirty[seedRow] = 1;
      colDirty.fill(1);
    } else {
      colDirty[seedCol] = 1;
      rowDirty.fill(1);
    }
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x];
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) return "budget";
        if (!ls.solve(rowBuf, rows[y], rowOut)) return "contradiction";
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          colBuf[y] = grid[y * W + x];
          if (colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) return "budget";
        if (!ls.solve(colBuf, cols[x], colOut)) return "contradiction";
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN) return "stuck";
    }
    return this.verify(grid) ? "solved" : "contradiction";
  }

  // Check a fully assigned grid against every clue.
  verify(grid) {
    const { width: W, height: H, rows, cols } = this.puzzle;
    for (let y = 0; y < H; y++) {
      if (!this.lineMatches(grid, y * W, 1, W, rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      if (!this.lineMatches(grid, x, W, H, cols[x])) return false;
    }
    return true;
  }

  lineMatches(grid, start, step, len, clue) {
    let bi = 0;
    let run = 0;
    for (let i = 0; i < len; i++) {
      if (grid[start + i * step] === FILLED) {
        run++;
      } else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
    }
    return bi === clue.length;
  }

  // Copy one line out of the grid into a scratch buffer.
  readRow(grid, y, buf) {
    for (let x = 0; x < this.W; x++) buf[x] = grid[y * this.W + x];
  }
  readCol(grid, x, buf) {
    for (let y = 0; y < this.H; y++) buf[y] = grid[y * this.W + x];
  }
  // Write one placement (Uint8Array of 0/1) into a grid line.
  writeRow(grid, y, placement) {
    for (let x = 0; x < this.W; x++) grid[y * this.W + x] = placement[x] ? FILLED : EMPTY;
  }
  writeCol(grid, x, placement) {
    for (let y = 0; y < this.H; y++) grid[y * this.W + x] = placement[y] ? FILLED : EMPTY;
  }

  // Probing: line solving, then every unknown cell tried both ways.
  // A value that contradicts is ruled out (the other value is set, with
  // the trial's propagation kept); cells both trials agree on are fixed.
  // Repeats until a full pass moves nothing. Returns "solved" | "stuck" |
  // "contradiction" | "budget". Edits grid in place.
  probe(grid) {
    const { width: W } = this.puzzle;
    let status = this.propagate(grid);
    if (status !== "stuck") return status;
    const trialA = new Int8Array(grid.length);
    const trialB = new Int8Array(grid.length);
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.work > this.budget) return "budget";
        const row = (cell / W) | 0;
        const col = cell % W;
        // Try FILLED.
        trialA.set(grid);
        trialA[cell] = FILLED;
        const a = this.propagate(trialA, row, col);
        if (a === "solved") {
          grid.set(trialA);
          return "solved";
        }
        if (a === "budget") return "budget";
        // Try EMPTY.
        trialB.set(grid);
        trialB[cell] = EMPTY;
        const b = this.propagate(trialB, row, col);
        if (b === "solved" && a === "contradiction") {
          grid.set(trialB);
          return "solved";
        }
        if (b === "budget") return "budget";
        if (a === "contradiction" && b === "contradiction") return "contradiction";
        if (a === "contradiction") {
          // EMPTY is forced: keep the empty trial's propagation.
          grid.set(trialB);
          moved = true;
        } else if (b === "contradiction") {
          // FILLED is forced: keep the filled trial's propagation.
          grid.set(trialA);
          moved = true;
        } else {
          // Both trials consistent: fix the cells they agree on.
          let changed = false;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && trialA[i] !== UNKNOWN && trialA[i] === trialB[i]) {
              grid[i] = trialA[i];
              changed = true;
            }
          }
          if (changed) {
            const s = this.propagate(grid);
            if (s !== "stuck") return s;
            moved = true;
          }
        }
      }
    }
    return "stuck";
  }

  // Pick the branch: the line (row or column) with the fewest consistent
  // placements above one, capped at `cap`. Returns
  // { isRow, idx, placements } or null when every line is decided or
  // every undecided line has more than `cap` placements.
  branchLine(grid, cap) {
    const { W, H, rows, cols } = this.puzzle;
    const { ls } = this;
    let best = null;
    let bestCount = Infinity;
    let bestUnknown = Infinity;
    for (let isRow = 0; isRow < 2; isRow++) {
      const n = isRow ? H : W;
      const len = isRow ? W : H;
      const clues = isRow ? rows : cols;
      const buf = isRow ? this.rowBuf : this.colBuf;
      for (let idx = 0; idx < n; idx++) {
        if (isRow) this.readRow(grid, idx, buf);
        else this.readCol(grid, idx, buf);
        let unknown = 0;
        for (let c = 0; c < len; c++) if (buf[c] === UNKNOWN) unknown++;
        if (unknown === 0) continue;
        const found = ls.placements(buf.subarray(0, len), clues[idx], cap);
        if (found === null) return { contradiction: true };
        if (found.count <= 1) continue; // the line solver already settles these
        if (found.count < bestCount || (found.count === bestCount && unknown < bestUnknown)) {
          bestCount = found.count;
          bestUnknown = unknown;
          best = { isRow: isRow === 1, idx, placements: found.list };
        }
      }
    }
    return best;
  }

  // Fallback branch cell: the first unknown cell of the line with the
  // fewest unknown cells.
  branchCell(grid) {
    const { width: W, height: H } = this.puzzle;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  // Depth-first search. Returns the solved grid or null.
  search(budget) {
    this.budget = budget;
    this.work = 0;
    const start = new Int8Array(this.W * this.H);
    return this.dfs(start);
  }

  dfs(grid) {
    if (this.work > this.budget) return null;
    // Probing at every node: it is what makes the random puzzles tractable.
    const status = this.probe(grid);
    if (status === "solved") return grid;
    if (status !== "stuck") return null;
    const branch = this.branchLine(grid, 24);
    if (branch && branch.contradiction) return null;
    if (branch) {
      for (const p of branch.placements) {
        const next = grid.slice();
        if (branch.isRow) this.writeRow(next, branch.idx, p);
        else this.writeCol(next, branch.idx, p);
        const found = this.dfs(next);
        if (found) return found;
        if (this.work > this.budget) return null;
      }
      return null;
    }
    const cell = this.branchCell(grid);
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      const next = grid.slice();
      next[cell] = v;
      const found = this.dfs(next);
      if (found) return found;
      if (this.work > this.budget) return null;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  const ids = readdirSync(inputDir)
    .filter((d) => /^i\d+$/.test(d))
    .sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: parsePuzzle(readFileSync(join(inputDir, id, "puzzle.txt"), "utf8")),
  }));
  // Smallest first, so easy instances bank their budget for the hard ones.
  puzzles.sort((a, b) => a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height);

  // One global work budget, split evenly at first; whatever an instance
  // does not spend rolls forward to the later (harder) ones. Sized so the
  // whole set runs in about a third of the 60-second wall on one CPU:
  // roughly 20 microseconds a line solve here, slower on the grader.
  const GLOBAL_BUDGET = 900000;
  let remaining = GLOBAL_BUDGET;

  for (let i = 0; i < puzzles.length; i++) {
    const { id, puzzle } = puzzles[i];
    const share = Math.floor(remaining / (puzzles.length - i));
    const solver = new Solver(puzzle);
    const solved = solver.search(share);
    remaining -= solver.work;
    const grid = solved || bestPartial(puzzle, solver);
    writeSolution(outputDir, id, puzzle, grid);
  }
}

// Best-effort fallback when a budget exhausts: propagate once more from a
// blank grid and write what is known, unknowns as '.'.
function bestPartial(puzzle, solver) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  solver.budget = Infinity;
  solver.work = 0;
  solver.propagate(grid);
  return grid;
}

function writeSolution(outputDir, id, puzzle, grid) {
  const dir = join(outputDir, id);
  mkdirSync(dir, { recursive: true });
  const lines = [];
  for (let y = 0; y < puzzle.height; y++) {
    let s = "";
    for (let x = 0; x < puzzle.width; x++) {
      s += grid[y * puzzle.width + x] === FILLED ? "#" : ".";
    }
    lines.push(s);
  }
  writeFileSync(join(dir, "solution.txt"), lines.join("\n") + "\n", "utf8");
}

main();

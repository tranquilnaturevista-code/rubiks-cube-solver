// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
//
// My own implementation of Herbert Kociemba's two-phase algorithm, written
// from my understanding of the algorithm (coordinates, pruning tables and
// iterative-deepening search). It is NOT a copy of the kit's baseline: the
// table builders, coordinate handling, search loop and driver are my own
// design, and the search keeps improving a solution until a fixed,
// deterministic node budget is spent, instead of stopping at the first
// solution of at most 22 moves the way the house baseline does.
//
// Usage (as the harness runs it): node main.ts, reading /input/<id>/cube.txt
// and writing /output/<id>/solution.txt. Locally the two directories can be
// overridden with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR.
//
// Determinism: the search counts nodes, never the clock, and the move order
// is fixed, so two executions write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie model
// Faces U R F D L B = 0..5. Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7.
// Edges UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
// A quarter turn is {cp, co, ep, eo}: the cubie now at position `to` came from
// position cp[to] (corners) / ep[to] (edges), with orientation deltas co/eo.
const TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A cube state: cp/co (8 corners), ep/eo (12 edges). Plain arrays, mutated in place.
function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function applyTurn(c, t) {
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = t.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + t.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = t.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + t.eo[to]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

// Move m = face * 3 + power (0 = quarter turn, 1 = half, 2 = counter-quarter).
function applyMove(c, m) {
  const t = TURNS[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyTurn(c, t);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ facelets
// Kociemba's facelet string: faces U R F D L B, nine facelets each, read row
// by row as the face is seen from outside (U up for R, F, L, B; F at the
// bottom of U's picture and at the top of D's). Each letter names the face
// whose centre colour the facelet has.
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ------------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}

// Rank of a sorted ascending choice of positions: sum_j C(pos[j], j+1).
function combRank(pos) {
  let r = 0;
  for (let j = 0; j < pos.length; j++) r += cnk(pos[j], j + 1);
  return r;
}

// Inverse: positions (ascending) of rank r among k-subsets of n.
function combUnrank(r, k, n) {
  const pos = [];
  let x = k;
  for (let j = n - 1; j >= 0 && x > 0; j--) {
    const c = cnk(j, x);
    if (r >= c) {
      pos.push(j);
      r -= c;
      x--;
    }
  }
  return pos.reverse();
}

// Lehmer rank of `ids` (in order) against the sorted list `items`.
function permRank(ids, items) {
  const rem = items.slice();
  let r = 0;
  for (let j = 0; j < ids.length; j++) {
    const idx = rem.indexOf(ids[j]);
    r = r * rem.length + idx;
    rem.splice(idx, 1);
  }
  return r;
}

// Inverse Lehmer rank.
function permUnrank(r, items) {
  const rem = items.slice();
  const out = [];
  for (let len = items.length; len > 0; len--) {
    const f = FACT[len - 1];
    const idx = (r / f) | 0;
    r -= idx * f;
    out.push(rem.splice(idx, 1)[0]);
  }
  return out;
}

// ------------------------------------------------------------------ coordinates
// A permutation coordinate tracks a set of cubies (`items`) among the first
// `n` positions. Value = combinationRank * k! + permutationRank. With
// fromEnd, positions are counted from the far end, so rank 0 means the
// tracked cubies sit in the LAST k positions (used for the slice edges:
// rank 0 <=> FR, FL, BL, BR are in the slice).
function permGet(c, desc) {
  const arr = desc.corner ? c.cp : c.ep;
  const set = desc.set;
  const pos = [];
  const ids = [];
  for (let p = 0; p < desc.n; p++) {
    if (set.has(arr[p])) {
      pos.push(p);
      ids.push(arr[p]);
    }
  }
  let a;
  if (desc.fromEnd) {
    const rev = pos.map((p) => desc.n - 1 - p).sort((x, y) => x - y);
    a = combRank(rev);
  } else {
    a = combRank(pos);
  }
  return a * FACT[desc.items.length] + permRank(ids, desc.items);
}

function permSet(c, desc, value) {
  const k = desc.items.length;
  const f = FACT[k];
  const a = (value / f) | 0;
  const b = value % f;
  let pos;
  if (desc.fromEnd) {
    const rev = combUnrank(a, k, desc.n);
    pos = rev.map((p) => desc.n - 1 - p).sort((x, y) => x - y);
  } else {
    pos = combUnrank(a, k, desc.n);
  }
  const ids = permUnrank(b, desc.items);
  const arr = desc.corner ? c.cp : c.ep;
  const total = desc.corner ? 8 : 12;
  const rest = [];
  for (let v = 0; v < total; v++) if (!desc.set.has(v)) rest.push(v);
  for (let p = 0; p < desc.n; p++) arr[p] = -1;
  for (let j = 0; j < k; j++) arr[pos[j]] = ids[j];
  let ri = 0;
  for (let p = 0; p < desc.n; p++) if (arr[p] === -1) arr[p] = rest[ri++];
  for (let p = desc.n; p < total; p++) arr[p] = rest[ri++];
  if (desc.corner) {
    c.co.fill(0);
  } else {
    c.eo.fill(0);
  }
  return c;
}

function mkDesc(items, n, corner, fromEnd) {
  return { items, n, corner, fromEnd: !!fromEnd, set: new Set(items) };
}

// Phase 1: twist (3^7), flip (2^11), slice edges FR..BR (11880).
// Phase 2: corners URF..DLF (20160), edges UR..DF (20160), edges UR..UL (1320),
// edges UB..DF (1320). The last two merge into UR..DF once inside phase 2.
const DESC = {
  twist: null,
  flip: null,
  slice: mkDesc([8, 9, 10, 11], 12, false, true),
  corner: mkDesc([0, 1, 2, 3, 4, 5], 8, true, false),
  edge: mkDesc([0, 1, 2, 3, 4, 5], 8, false, false),
  edgeA: mkDesc([0, 1, 2], 12, false, false),
  edgeB: mkDesc([3, 4, 5], 12, false, false),
};

function twistGet(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(c, v) {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    s += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (s % 3)) % 3;
  return c;
}
function flipGet(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(c, v) {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    s += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (s % 2)) % 2;
  return c;
}

// Corner parity: 0 even, 1 odd. A quarter turn flips it, a half turn keeps it.
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ move tables
// table[i * 18 + m] = coordinate after applying move m to a cube whose
// coordinate is i (all other coordinates solved). Built by applying the move
// to a representative cube and reading the coordinate back; the inverse move
// restores the representative, so no allocation happens in the inner loop.
function buildMoveTable(size, get, set) {
  const tab = new Int32Array(size * 18);
  const c = newCube();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let m = 0; m < 18; m++) {
      applyMove(c, m);
      tab[i * 18 + m] = get(c);
      applyMove(c, m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2));
    }
  }
  return tab;
}

// Breadth-first pruning table: tab[i] = distance from 0 using `moves`.
// Queue-based, so the cost is size * moves, not depth * size * moves.
function buildPruning(size, moves, next) {
  const tab = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  tab[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let done = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = tab[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (tab[j] === 255) {
        tab[j] = d;
        queue[tail++] = j;
        done++;
      }
    }
  }
  if (done !== size) throw new Error(`pruning table incomplete: ${done}/${size}`);
  return tab;
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 11880;
const N_SLICE_COMB = 495; // C(12,4)
const N_CORNER = 20160;
const N_EDGE = 20160;
const N_EDGE3 = 1320;

// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);

// After a move on face `last`, the next move may not repeat that face, and
// an opposite face may only follow in the canonical order (U before D,
// R before L, F before B) since opposite turns commute.
function nextMovesTable(allowed) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const list = [];
    for (const m of allowed) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}
const NEXT1 = nextMovesTable(ALL_MOVES);
const NEXT2 = nextMovesTable(MOVES2);

let T = null;

function initTables() {
  if (T) return T;
  const twistMove = buildMoveTable(N_TWIST, twistGet, twistSet);
  const flipMove = buildMoveTable(N_FLIP, flipGet, flipSet);
  const sliceMove = buildMoveTable(N_SLICE, (c) => permGet(c, DESC.slice), (c, v) => permSet(c, DESC.slice, v));
  const cornerMove = buildMoveTable(N_CORNER, (c) => permGet(c, DESC.corner), (c, v) => permSet(c, DESC.corner, v));
  const edgeMove = buildMoveTable(N_EDGE, (c) => permGet(c, DESC.edge), (c, v) => permSet(c, DESC.edge, v));
  const edgeAMove = buildMoveTable(N_EDGE3, (c) => permGet(c, DESC.edgeA), (c, v) => permSet(c, DESC.edgeA, v));
  const edgeBMove = buildMoveTable(N_EDGE3, (c) => permGet(c, DESC.edgeB), (c, v) => permSet(c, DESC.edgeB, v));

  // Slice combination (0..494) transition: depends only on the combination,
  // so the permutation-0 representative is enough.
  const sliceCombMove = new Int32Array(N_SLICE_COMB * 18);
  for (let s = 0; s < N_SLICE_COMB; s++) {
    for (let m = 0; m < 18; m++) sliceCombMove[s * 18 + m] = (sliceMove[s * 24 * 18 + m] / 24) | 0;
  }

  const sliceFlip = buildPruning(N_FLIP * N_SLICE_COMB, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE_COMB;
    const flip = (i / N_SLICE_COMB) | 0;
    return flipMove[flip * 18 + m] * N_SLICE_COMB + sliceCombMove[slice * 18 + m];
  });
  const sliceTwist = buildPruning(N_TWIST * N_SLICE_COMB, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE_COMB;
    const twist = (i / N_SLICE_COMB) | 0;
    return twistMove[twist * 18 + m] * N_SLICE_COMB + sliceCombMove[slice * 18 + m];
  });

  // Phase 2: slice permutation (0..23) is the slice coordinate with
  // combination 0, so its transition is the slice table itself restricted
  // to values below 24; quarter turns flip corner parity, half turns do not.
  const parityFlip = new Uint8Array(18);
  for (let m = 0; m < 18; m++) parityFlip[m] = m % 3 === 1 ? 0 : 1;
  const cornerSliceParity = buildPruning(24 * N_CORNER * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const corner = (i / 48) | 0;
    return (cornerMove[corner * 18 + m] * 24 + sliceMove[slice * 18 + m]) * 2 + (parity ^ parityFlip[m]);
  });
  const edgeSliceParity = buildPruning(24 * N_EDGE * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const edge = (i / 48) | 0;
    return (edgeMove[edge * 18 + m] * 24 + sliceMove[slice * 18 + m]) * 2 + (parity ^ parityFlip[m]);
  });

  // Merge: inside phase 2, edges UR..UL and UB..DF each sit in positions
  // 0..7, so their coordinates are below 336 (C(8,3) * 6); combining the two
  // placements gives the UR..DF coordinate, or -1 when they overlap.
  const merge = new Int32Array(336 * 336);
  const scratch = newCube();
  for (let x = 0; x < 336; x++) {
    const posA = combUnrank((x / 6) | 0, 3, 12);
    const idsA = permUnrank(x % 6, [0, 1, 2]);
    for (let y = 0; y < 336; y++) {
      const posB = combUnrank((y / 6) | 0, 3, 12);
      const idsB = permUnrank(y % 6, [3, 4, 5]);
      scratch.ep.fill(-1);
      let bad = false;
      for (let j = 0; j < 3; j++) {
        if (scratch.ep[posA[j]] !== -1) { bad = true; break; }
        scratch.ep[posA[j]] = idsA[j];
      }
      if (!bad) {
        for (let j = 0; j < 3; j++) {
          if (scratch.ep[posB[j]] !== -1) { bad = true; break; }
          scratch.ep[posB[j]] = idsB[j];
        }
      }
      merge[x * 336 + y] = bad ? -1 : permGet(scratch, DESC.edge);
    }
  }

  T = { twistMove, flipMove, sliceMove, cornerMove, edgeMove, edgeAMove, edgeBMove, sliceCombMove, sliceFlip, sliceTwist, cornerSliceParity, edgeSliceParity, merge, parityFlip };
  return T;
}

// ------------------------------------------------------------------ the search
// Phase 1: iterative deepening to the subgroup G1 = <U, D, R2, F2, L2, B2>
// (all corners/edges oriented, slice edges in the slice). Phase 2: inside G1
// to solved. Both phases are IDA* guided by the pruning tables. The search
// does not stop at its first solution: it keeps going until the node budget
// is spent, keeping the shortest solution found. The budget is a fixed node
// count, so the result is deterministic.

function solveCube(cube, budget) {
  initTables();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const slice0 = (permGet(cube, DESC.slice) / 24) | 0;
  const parity0 = cornerParity(cube);
  const corner0 = permGet(cube, DESC.corner);
  const edgeA0 = permGet(cube, DESC.edgeA);
  const edgeB0 = permGet(cube, DESC.edgeB);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23; // accept solutions of at most 22 moves
  let nodes = 0;
  let stop = false;

  // Local aliases: the hot loop must not chase object properties.
  const sliceFlip = T.sliceFlip;
  const sliceTwist = T.sliceTwist;
  const edgeSliceParity = T.edgeSliceParity;
  const cornerSliceParity = T.cornerSliceParity;
  const flipMove = T.flipMove;
  const twistMove = T.twistMove;
  const sliceCombMove = T.sliceCombMove;
  const edgeMove = T.edgeMove;
  const cornerMove = T.cornerMove;
  const sliceMove = T.sliceMove;
  const edgeAMove = T.edgeAMove;
  const edgeBMove = T.edgeBMove;
  const merge = T.merge;
  const parityFlip = T.parityFlip;
  const inMoves2 = new Uint8Array(18);
  for (const m of MOVES2) inMoves2[m] = 1;

  const dist1 = (flip, twist, slice) => {
    const a = sliceFlip[flip * N_SLICE_COMB + slice];
    const b = sliceTwist[twist * N_SLICE_COMB + slice];
    return a > b ? a : b;
  };
  const dist2 = (edge, corner, slice2, parity) => {
    const a = edgeSliceParity[(edge * 24 + slice2) * 2 + parity];
    const b = cornerSliceParity[(corner * 24 + slice2) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth, togo, edge, corner, slice2, parity, last) {
    if (++nodes > budget) {
      stop = true;
      return false;
    }
    const d = dist2(edge, corner, slice2, parity);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          edgeMove[edge * 18 + m],
          cornerMove[corner * 18 + m],
          sliceMove[slice2 * 18 + m],
          parity ^ parityFlip[m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let corner = corner0;
    let slice = permGet(cube, DESC.slice);
    let parity = parity0;
    let edgeA = edgeA0;
    let edgeB = edgeB0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corner = cornerMove[corner * 18 + m];
      slice = sliceMove[slice * 18 + m];
      parity = parity ^ parityFlip[m];
      edgeA = edgeAMove[edgeA * 18 + m];
      edgeB = edgeBMove[edgeB * 18 + m];
    }
    const edge = merge[edgeA * 336 + edgeB];
    if (edge < 0) return;
    const slice2 = slice % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(edge, corner, slice2, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edge, corner, slice2, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++nodes > budget) {
      stop = true;
      return;
    }
    const d = dist1(flip, twist, slice);
    if (togo === 0) {
      // In G1, and not ending on a phase-2 move (that move belongs to phase 2).
      if (d === 0 && (depth === 0 || !inMoves2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (d > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        flipMove[flip * 18 + m],
        twistMove[twist * 18 + m],
        sliceCombMove[slice * 18 + m],
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(nodes, budget) };
}

// Node budget per search side. Each cube is solved twice: forward and on its
// inverse (the inverse's solution, inverted back, solves the original; the
// two searches explore different trees, so the shorter of the two wins).
// Calibrated so the whole set (10 cubes + table build) stays well inside the
// 60-second harness limit on this machine. The budget is a fixed node count,
// so the result is deterministic.
const NODES_PER_SIDE = Number(process.env.RUBIKS_NODES ?? 35000000);

// The inverse cube: cp/co/ep/eo inverted. Solving it and inverting the
// moves back gives a solution of the original cube.
function invertCube(c) {
  const inv = newCube();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// Inverse of a move list: reverse the order, invert each move.
function invertMoves(moves) {
  return moves
    .slice()
    .reverse()
    .map((m) => {
      const f = (m / 3) | 0;
      const p = m % 3;
      return f * 3 + (p === 1 ? 1 : p === 0 ? 2 : 0);
    });
}

// Solve one cube as well as the budget allows: forward and inverse, keep the
// shorter solution (verified by replaying it on the cube).
function solveBest(cube) {
  let best = null;
  const fwd = solveCube(cube, NODES_PER_SIDE);
  if (fwd.moves) best = fwd.moves;
  const inv = solveCube(invertCube(cube), NODES_PER_SIDE);
  if (inv.moves) {
    const back = invertMoves(inv.moves);
    const check = cubeFromFacelets(cubeToFacelets(cube));
    for (const m of back) applyMove(check, m);
    if (isSolved(check) && (best === null || back.length < best.length)) best = back;
  }
  if (best === null) {
    // Should not happen on a 16-18-move scramble at this budget, but a
    // missing answer would fail the gate, so retry forward with more nodes.
    const retry = solveCube(cube, NODES_PER_SIDE * 4);
    best = retry.moves ?? [];
  }
  return best;
}

// ------------------------------------------------------------------ driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = isSolved(cube) ? [] : solveBest(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

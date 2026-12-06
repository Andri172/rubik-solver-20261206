// Rubik's Cube solver: Kociemba's two-phase algorithm, implemented from scratch.
// Written for the make.fun rubiks-cube-solver-01-run-20261206 bounty.
//
// Usage: node main.ts [inputDir] [outputDir]
//   Defaults: /input and /output (the grader calls it with no arguments).
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR are honoured when no argv paths are given.
//
// Determinism: the search is bounded by fixed node counts only. It never reads the
// wall clock, randomness, or the environment as a source of variation, so two runs
// on the same set write byte-identical outputs.
//
// How it works:
//   Phase 1 searches (IDA*) for a short sequence taking the cube into the G1
//   subgroup (corners and edges oriented, E-slice edges in the E slice), guided by
//   two combined pruning tables (corner-twist x E-slice, edge-flip x E-slice).
//   Phase 2 searches inside G1 (only U/D quarter turns and half turns), guided by
//   two more combined pruning tables (corner-permutation x E-slice-permutation,
//   UD-edge-permutation x E-slice-permutation). Several phase-1 solutions are
//   tried and the shortest combined solution wins. All tables are generated at
//   run time from the move definitions, so the repository stays tiny.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.argv[2] ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.argv[3] ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Cube model (cubies). Corner/edge numbering is Kociemba's:
//   corners URF=0 UFL=1 ULB=2 UBR=3 DFR=4 DLF=5 DBL=6 DRB=7
//   edges   UR=0 UF=1 UL=2 UB=3 DR=4 DF=5 DL=6 DB=7 FR=8 FL=9 BL=10 BR=11
// A move is a transform {cp, co, ep, eo} with the convention
//   new.cp[to] = old.cp[m.cp[to]],  new.co[to] = (old.co[m.cp[to]] + m.co[to]) % 3
// (and the same for edges, mod 2). A move number is face*3 + power, faces
// U=0 R=1 F=2 D=3 L=4 B=5, power 0 = quarter turn, 1 = half turn, 2 = counter.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const OPP = (f) => (f + 3) % 6; // opposite face

// The six quarter turns, in the order U R F D L B.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function applyMove(st, mv) {
  const ocp = st.cp, oco = st.co, oep = st.ep, oeo = st.eo;
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = mv.cp[i]; ncp[i] = ocp[f]; nco[i] = (oco[f] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = mv.ep[i]; nep[i] = oep[f]; neo[i] = (oeo[f] + mv.eo[i]) % 2; }
  st.cp = ncp; st.co = nco; st.ep = nep; st.eo = neo;
}

function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// All 18 moves as transforms, built by repeating the quarter turn.
const MV = [];
for (let m = 0; m < 18; m++) {
  const st = identityCube();
  for (let k = 0; k <= m % 3; k++) applyMove(st, BASIC[(m / 3) | 0]);
  MV.push({ cp: st.cp, co: st.co, ep: st.ep, eo: st.eo });
}

function applyMoves(st, moves) {
  const c = { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
  for (const m of moves) applyMove(c, MV[m]);
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Merge adjacent same-face moves (U U = U2, U U' cancels). Used across the
// phase-1 / phase-2 boundary, where the two searches may meet on one face.
function simplify(moves) {
  const stack = []; // [face, quarterTurns 1..3]
  for (const m of moves) {
    const face = (m / 3) | 0, pw = (m % 3) + 1;
    const top = stack[stack.length - 1];
    if (top && top[0] === face) {
      const s = (top[1] + pw) % 4;
      if (s === 0) stack.pop();
      else top[1] = s;
    } else stack.push([face, pw]);
  }
  return stack.map(([f, p]) => f * 3 + (p - 1));
}

// ---------------------------------------------------------------------------
// Reading a facelet string (Kociemba order, faces U R F D L B).
// ---------------------------------------------------------------------------

const faceletIndex = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [faceletIndex('U', 9), faceletIndex('R', 1), faceletIndex('F', 3)],
  [faceletIndex('U', 7), faceletIndex('F', 1), faceletIndex('L', 3)],
  [faceletIndex('U', 1), faceletIndex('L', 1), faceletIndex('B', 3)],
  [faceletIndex('U', 3), faceletIndex('B', 1), faceletIndex('R', 3)],
  [faceletIndex('D', 3), faceletIndex('F', 9), faceletIndex('R', 7)],
  [faceletIndex('D', 1), faceletIndex('L', 9), faceletIndex('F', 7)],
  [faceletIndex('D', 7), faceletIndex('B', 9), faceletIndex('L', 7)],
  [faceletIndex('D', 9), faceletIndex('R', 9), faceletIndex('B', 7)],
];
const EDGE_FACELET = [
  [faceletIndex('U', 6), faceletIndex('R', 2)], [faceletIndex('U', 8), faceletIndex('F', 2)],
  [faceletIndex('U', 4), faceletIndex('L', 2)], [faceletIndex('U', 2), faceletIndex('B', 2)],
  [faceletIndex('D', 6), faceletIndex('R', 8)], [faceletIndex('D', 2), faceletIndex('F', 8)],
  [faceletIndex('D', 4), faceletIndex('L', 8)], [faceletIndex('D', 8), faceletIndex('B', 8)],
  [faceletIndex('F', 6), faceletIndex('R', 4)], [faceletIndex('F', 4), faceletIndex('L', 6)],
  [faceletIndex('B', 6), faceletIndex('L', 4)], [faceletIndex('B', 4), faceletIndex('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  // Parity checks: a real cube has even corner-twist sum, even edge-flip sum,
  // and equal permutation parity of corners and edges.
  let sC = 0, sE = 0;
  for (let i = 0; i < 8; i++) sC += co[i];
  for (let i = 0; i < 12; i++) sE += eo[i];
  if (sC % 3 !== 0 || sE % 2 !== 0) return null;
  const parity = (p) => { let inv = 0; for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) inv++; return inv % 2; };
  if (parity(cp) !== parity(ep)) return null;
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. twist 0..2186 (corner orientation, base 3 over 7 corners),
// flip 0..2047 (edge orientation, base 2 over 11 edges), slice 0..494
// (positions of the four E-slice edges among the 12 edge slots; 494 is solved),
// corner permutation 0..40319, UD-edge permutation 0..40319, E-slice
// permutation 0..23.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const CNK = [];
for (let n = 0; n <= 12; n++) { CNK[n] = []; for (let k = 0; k <= 4; k++) CNK[n][k] = binom(n, k); }

const SLICE_SOLVED = 494;

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f & 1; s += eo[i]; f >>= 1; }
  eo[11] = s % 2;
  return eo;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
function isEFromSlice(s) {
  let p3 = 0;
  for (let n = 11; n >= 3; n--) if (CNK[n][4] <= s) { p3 = n; break; }
  let r = s - CNK[p3][4];
  let p2 = 0;
  for (let n = 10; n >= 2; n--) if (CNK[n][3] <= r) { p2 = n; break; }
  r -= CNK[p2][3];
  let p1 = 0;
  for (let n = 9; n >= 1; n--) if (CNK[n][2] <= r) { p1 = n; break; }
  r -= CNK[p1][2];
  const p0 = r;
  const isE = new Array(12).fill(false);
  isE[p0] = isE[p1] = isE[p2] = isE[p3] = true;
  return isE;
}
function permToIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    p[i] = avail[q];
    avail.splice(q, 1);
    idx -= q * f;
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables (generated at run time).
// ---------------------------------------------------------------------------

const twistMove = new Int16Array(2187 * 18);
const flipMove = new Int16Array(2048 * 18);
const sliceMove = new Int16Array(495 * 18);
for (let t = 0; t < 2187; t++) {
  const st = identityCube();
  st.co = coFromTwist(t);
  for (let m = 0; m < 18; m++) {
    const c = applyMoves(st, [m]);
    twistMove[t * 18 + m] = twistOf(c.co);
  }
}
for (let f = 0; f < 2048; f++) {
  const st = identityCube();
  st.eo = eoFromFlip(f);
  for (let m = 0; m < 18; m++) {
    const c = applyMoves(st, [m]);
    flipMove[f * 18 + m] = flipOf(c.eo);
  }
}
for (let s = 0; s < 495; s++) {
  const isE = isEFromSlice(s);
  const st = identityCube();
  let u = 0, e = 8;
  for (let i = 0; i < 12; i++) st.ep[i] = isE[i] ? e++ : u++;
  for (let m = 0; m < 18; m++) {
    const c = applyMoves(st, [m]);
    sliceMove[s * 18 + m] = sliceOf(c.ep);
  }
}

// Phase 2 moves only: U, U2, U', D, D2, D', R2, F2, L2, B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const cpMove = new Int32Array(40320 * 10);
const epMove = new Int32Array(40320 * 10);
const spMove = new Int16Array(24 * 10);
for (let i = 0; i < 40320; i++) {
  const st = identityCube();
  st.cp = permFromIndex(i, 8);
  for (let j = 0; j < 10; j++) {
    const c = applyMoves(st, [P2[j]]);
    cpMove[i * 10 + j] = permToIndex(c.cp, 8);
  }
}
for (let i = 0; i < 40320; i++) {
  const st = identityCube();
  const p = permFromIndex(i, 8);
  for (let k = 0; k < 8; k++) st.ep[k] = p[k];
  for (let j = 0; j < 10; j++) {
    const c = applyMoves(st, [P2[j]]);
    epMove[i * 10 + j] = permToIndex(c.ep.slice(0, 8), 8);
  }
}
for (let i = 0; i < 24; i++) {
  const st = identityCube();
  const q = permFromIndex(i, 4);
  for (let k = 0; k < 4; k++) st.ep[8 + k] = q[k] + 8;
  for (let j = 0; j < 10; j++) {
    const c = applyMoves(st, [P2[j]]);
    spMove[i * 10 + j] = permToIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8], 4);
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first search from the solved coordinate).
// twistSlicePrun / flipSlicePrun: phase 1, indexed twist*495+slice / flip*495+slice.
// cpSlicePrun / epSlicePrun:     phase 2, indexed cp*24+slicePerm / ep*24+slicePerm.
// ---------------------------------------------------------------------------

// Breadth-first search from the solved coordinate; `step` writes the successor
// indices into the preallocated `out` array and returns how many there are.
function bfsPrun(size, start, nMoves, step) {
  const prun = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  const out = new Int32Array(nMoves);
  let head = 0, tail = 0;
  prun[start] = 0;
  q[tail++] = start;
  while (head < tail) {
    const s = q[head++];
    const d = prun[s];
    const n = step(s, out);
    for (let k = 0; k < n; k++) {
      const ns = out[k];
      if (prun[ns] === -1) { prun[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return prun;
}

const twistSlicePrun = bfsPrun(2187 * 495, SLICE_SOLVED, 18, (s, out) => {
  const tw = (s / 495) | 0, sl = s % 495, tb = tw * 18, sb = sl * 18;
  for (let m = 0; m < 18; m++) out[m] = twistMove[tb + m] * 495 + sliceMove[sb + m];
  return 18;
});
const flipSlicePrun = bfsPrun(2048 * 495, SLICE_SOLVED, 18, (s, out) => {
  const fl = (s / 495) | 0, sl = s % 495, fb = fl * 18, sb = sl * 18;
  for (let m = 0; m < 18; m++) out[m] = flipMove[fb + m] * 495 + sliceMove[sb + m];
  return 18;
});
const cpSlicePrun = bfsPrun(40320 * 24, 0, 10, (s, out) => {
  const cp = (s / 24) | 0, sp = s % 24, cb = cp * 10, sb = sp * 10;
  for (let j = 0; j < 10; j++) out[j] = cpMove[cb + j] * 24 + spMove[sb + j];
  return 10;
});
const epSlicePrun = bfsPrun(40320 * 24, 0, 10, (s, out) => {
  const ep = (s / 24) | 0, sp = s % 24, eb = ep * 10, sb = sp * 10;
  for (let j = 0; j < 10; j++) out[j] = epMove[eb + j] * 24 + spMove[sb + j];
  return 10;
});

// ---------------------------------------------------------------------------
// Search. All budgets are node counts, never the clock, so the search is
// deterministic: the same cube always yields the same solution.
// Move pruning in both phases: never the same face twice running, and two
// opposite faces only in the order U D, R L, F B (opposite turns commute, so
// the other order can never give a shorter distinct solution).
// ---------------------------------------------------------------------------

const P1_BUDGET = 3000000; // nodes per phase-1 depth per seed
const P2_BUDGET = 1500000; // nodes per phase-2 attempt (across its depths)
const P1_SOLUTIONS = 1500; // phase-1 solutions collected per depth
const P1_PER_ROTATION = 50; // solutions collected per sample seed
const P1_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]; // fixed PRNG seeds: one diverse sample each
const NODE_CAP = 25000000; // nodes per cube, shared by all its searches
const GOOD_ENOUGH = 18; // stop early once a solution this short is found
const MAX_P2_DEPTH = 20;
const MAX_P1_DEPTH = 13; // every cube reaches G1 within 12 moves; 13 allows one extra depth of sampling

let nodesUsed = 0;
let nodeCap = NODE_CAP;

// Phase 1: collect up to `limit` solutions of exactly `depth` moves that take
// (tw, fl, sl) to the G1 subgroup (twist 0, flip 0, slice 494).
// `seed` drives a fixed-seed generator that rotates the move order at every
// search node, so repeated collections at the same depth sample different
// parts of the solution tree instead of the same lexicographic few. The seed
// is fixed, so the search stays deterministic.
function phase1Collect(tw, fl, sl, depth, limit, budget, seed) {
  const sols = [];
  const path = new Array(depth);
  let nodes = 0, aborted = false;
  let rng = (seed >>> 0) || 1;
  const nextRand = () => { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return rng; };
  const rec = (tw, fl, sl, d, prevFace) => {
    if (aborted || sols.length >= limit) return;
    if (++nodes > budget || ++nodesUsed > nodeCap) { aborted = true; return; }
    if (d === depth) {
      if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) sols.push(path.slice());
      return;
    }
    const a = twistSlicePrun[tw * 495 + sl], b = flipSlicePrun[fl * 495 + sl];
    if (d + (a > b ? a : b) > depth) return;
    const rot = nextRand() % 18;
    for (let k = 0; k < 18; k++) {
      const m = (k + rot) % 18;
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace >= 0 && face === OPP(prevFace) && face < prevFace) continue;
      path[d] = m;
      rec(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], d + 1, face);
      if (aborted || sols.length >= limit) return;
    }
  };
  rec(tw, fl, sl, 0, -1);
  return { sols, aborted, nodes };
}

// Phase 2: first (hence shortest) solution of at most `maxDepth` moves that
// solves the G1 state (cp, ep, sp). Returns null when none fits in maxDepth.
function phase2Solve(cp, ep, sp, maxDepth, budget) {
  let nodes = 0, aborted = false;
  const a0 = cpSlicePrun[cp * 24 + sp], b0 = epSlicePrun[ep * 24 + sp];
  const h0 = a0 > b0 ? a0 : b0;
  for (let depth = h0; depth <= maxDepth; depth++) {
    const path = new Array(depth);
    let found = null;
    const rec = (cp, ep, sp, d, prevFace) => {
      if (aborted || found) return;
      if (++nodes > budget || ++nodesUsed > nodeCap) { aborted = true; return; }
      if (d === depth) {
        if (cp === 0 && ep === 0 && sp === 0) found = path.slice();
        return;
      }
      const a = cpSlicePrun[cp * 24 + sp], b = epSlicePrun[ep * 24 + sp];
      if (d + (a > b ? a : b) > depth) return;
      for (let j = 0; j < 10; j++) {
        const m = P2[j];
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (prevFace >= 0 && face === OPP(prevFace) && face < prevFace) continue;
        path[d] = m;
        rec(cpMove[cp * 10 + j], epMove[ep * 10 + j], spMove[sp * 10 + j], d + 1, face);
        if (aborted || found) return;
      }
    };
    rec(cp, ep, sp, 0, -1);
    if (found) return { moves: found, nodes, aborted };
    if (aborted) return { moves: null, nodes, aborted };
  }
  return { moves: null, nodes, aborted };
}

function solveCube(st, scale) {
  const tw0 = twistOf(st.co), fl0 = flipOf(st.eo), sl0 = sliceOf(st.ep);
  const a = twistSlicePrun[tw0 * 495 + sl0], b = flipSlicePrun[fl0 * 495 + sl0];
  const h1 = a > b ? a : b;
  nodesUsed = 0;
  nodeCap = NODE_CAP * scale;
  let best = null, bestLen = Infinity;
  const pool = []; // phase-1 candidates {d1, p1, cp, ep, sp, h2}

  const addToPool = (d1, p1) => {
    const st2 = applyMoves(st, p1);
    const cp2 = permToIndex(st2.cp, 8);
    const ep2 = permToIndex(st2.ep.slice(0, 8), 8);
    const sp2 = permToIndex([st2.ep[8] - 8, st2.ep[9] - 8, st2.ep[10] - 8, st2.ep[11] - 8], 4);
    const c = cpSlicePrun[cp2 * 24 + sp2], e = epSlicePrun[ep2 * 24 + sp2];
    pool.push({ d1, p1, cp: cp2, ep: ep2, sp: sp2, h2: c > e ? c : e });
  };

  // Collect distinct phase-1 solutions at one depth, sampling with several
  // fixed seeds so the collection spreads over the solution tree.
  const collectP1 = (d1) => {
    const out = [];
    const seen = new Set();
    for (const seed of P1_SEEDS) {
      if (out.length >= P1_SOLUTIONS || nodesUsed > nodeCap) break;
      const { sols, aborted } = phase1Collect(tw0, fl0, sl0, d1, P1_PER_ROTATION, P1_BUDGET * scale, seed);
      for (const s of sols) {
        const key = s.join(',');
        if (!seen.has(key)) { seen.add(key); out.push(s); }
      }
      if (aborted) break;
    }
    return out;
  };

  // Find the minimal phase-1 depth.
  let d1min = -1;
  for (let d1 = h1; d1 <= MAX_P1_DEPTH; d1++) {
    const sols = collectP1(d1);
    if (sols.length > 0) { d1min = d1; for (const p1 of sols) addToPool(d1, p1); break; }
    if (nodesUsed > nodeCap) break;
  }
  if (d1min < 0) return best;
  // Collect up to four moves deeper in phase 1 as well: a longer phase 1 can
  // allow a much shorter phase 2, so the total can still improve.
  for (let d1 = d1min + 1; d1 <= Math.min(MAX_P1_DEPTH, d1min + 4); d1++) {
    if (nodesUsed > nodeCap) break;
    const sols = collectP1(d1);
    for (const p1 of sols) addToPool(d1, p1);
  }
  // Try all pooled candidates in order of increasing d1 + h2 (the most
  // promising G1 states first); a candidate can only improve the best total.
  pool.sort((x, y) => (x.d1 + x.h2) - (y.d1 + y.h2));
  for (const cand of pool) {
    if (bestLen <= GOOD_ENOUGH || nodesUsed > nodeCap) break;
    if (cand.d1 + cand.h2 >= bestLen) continue;
    const maxD2 = Math.min(bestLen === Infinity ? MAX_P2_DEPTH : bestLen - cand.d1 - 1, MAX_P2_DEPTH);
    const r = phase2Solve(cand.cp, cand.ep, cand.sp, maxD2, P2_BUDGET * scale);
    if (r.moves) {
      const total = simplify(cand.p1.concat(r.moves));
      if (total.length < bestLen) { best = total; bestLen = total.length; }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Main: solve every cube in the input directory.
// ---------------------------------------------------------------------------

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  let moves = [];
  try {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error('cube.txt names no cube');
    // Emergency pass with larger budgets if the first pass finds nothing.
    let sol = solveCube(cube, 1);
    if (sol === null) sol = solveCube(cube, 4);
    if (sol !== null) moves = sol;
  } catch (err) {
    // A cube we cannot read or solve still gets a well-formed (empty) answer
    // so the run finishes and the other cubes are scored.
    moves = [];
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

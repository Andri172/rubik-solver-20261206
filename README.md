# Rubik's Cube Solver

A from-scratch implementation of Kociemba's two-phase algorithm that solves
scrambled 3x3x3 cubes in about 19–21 moves (half-turn metric).

## How it works

The solver works in the cubie model (corner/edge permutation + orientation)
and searches with IDA* in two phases:

1. **Phase 1** reaches the G1 subgroup — corners and edges oriented, E-slice
   edges in the E slice — guided by two combined pruning tables
   (corner-twist × E-slice, edge-flip × E-slice). Several phase-1 solutions
   are collected at the minimal depth (and one move deeper).
2. **Phase 2** solves the cube inside G1 using only U/D quarter turns and
   half turns, guided by two more combined pruning tables (corner-permutation
   × E-slice-permutation, UD-edge-permutation × E-slice-permutation).

The shortest combined solution wins. All move and pruning tables are
generated at run time, so the program is a single self-contained file.

The search is bounded by fixed node counts only — no clock, no randomness —
so two runs on the same set produce byte-identical output.

## Run

```
node main.ts [inputDir] [outputDir]
```

With no arguments it reads `/input/<id>/cube.txt` and writes
`/output/<id>/solution.txt` (space-separated moves, e.g. `R U' F2 ...`).
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` are honoured when no arguments
are given.

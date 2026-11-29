[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/tranquilnaturevista-code/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/tranquilnaturevista-code/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver

A fast, deterministic two-phase (Kociemba) solver for the 3×3×3 cube, written
in plain TypeScript with no dependencies.

**Entry for the [make.fun bounty "Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)** ($175, 50 places, closes 2026-12-02 12:00 UTC).

## How it works

`main.ts` reads one scrambled cube per instance (`/input/<id>/cube.txt`, a
54-letter Kociemba facelet string) and writes a move string to
`/output/<id>/solution.txt` (half-turn metric, one move per token).

- **Two-phase search.** Phase 1 drives the cube into the subgroup
  `<U, D, R2, F2, L2, B2>` (all corners and edges oriented, slice edges in the
  slice); phase 2 finishes inside that subgroup. Both phases are iterative
  deepening guided by pruning tables built at startup (twist/flip/slice and
  corner/edge/slice/parity tables).
- **Improvement search.** Unlike the house baseline, which stops at its first
  solution of at most 22 moves, this solver keeps searching until a fixed,
  deterministic node budget is spent, keeping the shortest solution found.
- **Forward + inverse.** Every cube is solved twice — once directly, once on
  its inverse (the inverse's solution, inverted back, solves the original) —
  and the shorter of the two wins. The two searches explore different trees.
- **Deterministic.** The search counts nodes, never the clock, and the move
  order is fixed, so two executions write byte-identical output.

## Results on the practice set

| | score | mean moves |
| --- | --- | --- |
| House baseline (two-phase 1.0.0, first solution ≤ 22) | 564,967 | 21.8 |
| This solver | **692,912** | **18.9** |

Per cube (par in brackets): i001 16 (14), i002 17 (15), i003 18 (14),
i004 21 (14), i005 19 (16), i006 19 (14), i007 20 (14), i008 19 (15),
i009 20 (16), i010 20 (15). All 10 instances solved, gate passed, in ~32 s
for the whole set (limit 60 s).

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The node budget per search side can be tuned with `RUBIKS_NODES`
(default 35,000,000).

## License

MIT — see [LICENSE](LICENSE).

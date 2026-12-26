// brook 2026-12-09 (refactor phase 4): "every bug ever fixed becomes a property test (fast-check) where the rule is
// general". One place for the run budget: a fixed seed (same cases on every run, so a failure reproduces) and a bounded
// number of runs per property. The nightly sets a new PHI_FC_SEED (scripts/test.mjs). A failure prints its seed and the
// shortest case; `PHI_FC_SEED=<seed> node --import ./tests/helpers/hermetic.mjs --test <file>` runs it again.
import fc from "fast-check";

export const SEED = Number(process.env.PHI_FC_SEED ?? 20261209);
/** Default cases per property: small enough for the commit tier (< 2 s per file). */
export const RUNS = Number(process.env.PHI_FC_RUNS ?? 300);

export const check = (property, runs = RUNS) => fc.assert(property, { seed: SEED, numRuns: runs });
export const checkAsync = (property, runs = RUNS, seed = SEED) => fc.assert(property, { seed, numRuns: runs });
export { fc };

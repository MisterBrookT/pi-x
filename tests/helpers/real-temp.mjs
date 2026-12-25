// Import this first in a test file tagged @real. hermetic.mjs skips those files (they need the real HOME), so they get its two safe
// parts here: one temp root that goes when the file ends (phi's scripts/test-temp.mjs; a runner's root is kept), and no real `agy`.
import { inTestRoot, makeTestRoot } from "../../scripts/test-temp.mjs";

if (!inTestRoot()) process.env.TMPDIR = makeTestRoot();
process.env.PHI_AGY ??= "";

# math

Renders `$…$` and `$$…$$` LaTeX (also a ```` ```latex ````/`math`/`tex` fence holding one `$$…$$`) in assistant messages as readable Unicode in the Mac TUI (display only; unknown macros stay raw).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `math.ts`. The span detector is `plugins/core/math-spans.ts`, shared with the phone page (which renders the same spans with KaTeX).

## Ownership

- **Writes:** nothing.
- **Check:** `node --test tests/math/math.test.mjs tests/math/flow-math-screen.test.mjs`.

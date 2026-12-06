# computer

Operate Mac apps and browser pages. The backend is Phi's own copy of pi-computer-use 0.5.1, trimmed to what Phi uses (macOS only, default options).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); it loads `bridge.ts` lazily on the first call.

| Files | Job |
|---|---|
| `computer-script.ts`, `computer-runner.ts`, `computer-render.ts` | the `computer` tool: the `cua` script API, running a script, rendering |
| `computer-screen.ts`, `native/*.swift` | screen OCR, clicks, keys, app shots by small Swift helpers |
| `computer-permissions.ts`, `chrome-wrapper.ts`, `wechat.ts` | TCC report, Chrome keychain shim, WeChat find |
| `bridge.ts` | backend entry: one executor per action (find, observe, search, act, read, wait, browser) |
| `bridge-session.ts`, `bridge-types.ts` | backend state, setup, shared types |
| `bridge-windows.ts`, `bridge-find.ts` | resolving and listing windows (`@r` refs) |
| `bridge-look.ts`, `bridge-observe.ts`, `bridge-read.ts` | captures, observe/search/expand/inspect, read text and wait |
| `bridge-act.ts`, `bridge-act-transaction.ts`, `actions.ts` | native input and action transactions |
| `bridge-browser.ts`, `cdp*.ts` | managed Chrome and the DevTools Protocol client |
| `outline*.ts`, `view.ts`, `note.ts`, `state.ts`, `runtime.ts`, `output.ts` | accessibility outline, diffs, notes, saved states, scheduling, output paging |
| `platform*.ts`, `macos-*.ts`, `permissions.ts`, `architecture.ts`, `coerce.ts`, `root-selection.ts`, `contract.ts` | the macOS helper client and its contract |
| `helper/` | the signed `pi-computer-use.app` (installed to `~/Applications`), its Swift source, upstream LICENSE |

## Ownership

- **Writes:** `~/Applications/pi-computer-use.app` (first use), the Chrome wrapper script, screenshots to temp.
- **Check:** `node --test tests/computer/*.test.mjs`.

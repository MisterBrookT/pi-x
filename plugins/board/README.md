# board

A whiteboard tab on the new phi page (brook 12-12: "web and file are in phi, board is a plugin"). It is a tab kind
(`tabKind`, base `phi/docs/page-plugins.md`), opened from the sidebar's + menu (New Board).

- Drawing: perfect-freehand (npm, MIT, vendored as `web/freehand.ts`) on a plain canvas. Apple Pencil pressure from
  pointer events (`pointerType` pen, `pressure`); mouse and finger get simulated pressure.
- Tools: pen, eraser (removes whole strokes it touches), 3 colours, undo/redo (also ⌘Z / ⇧⌘Z), clear.
- View: two fingers pan and zoom; space+drag pans; on the Mac the wheel pans and pinch zooms.
- Saved: `~/.phi/boards/<name>.json` (strokes, in board space) and `<name>.png` (the strokes' bounds on white), through
  `hub.ts`. Each finished stroke is appended at once; the whole board and its PNG follow 0.8 s later (autosave).
- Sync: the hub sends `board` events to every page (a finished stroke, or the whole list after undo/erase/clear); the
  last writer wins.
- Send: saves, then types the PNG's path into the terminal tab used last and switches to it.
- Open boards are a list in the page layout (`/api/term/ui`, key `boards`).

## Ownership

- **Writes:** `~/.phi/boards/`.
- **Check:** `node --test tests/board/flow-board.test.mjs` (with `PHI_PACKAGES=$PWD`).

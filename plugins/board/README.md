# board

A whiteboard tab on the phi page. Open one from the sidebar's + menu (New Board).

- **Into a terminal:** Send saves the board and types the path of its PNG into the terminal tab used last.
- **Sync:** every open page shows each finished stroke. If two pages change a board at once, the last one wins.
- **Files:** `~/.phi/boards/<name>.json` (the strokes) and `<name>.png`.

Check: `node --test tests/board/flow-board.test.mjs` (with `PHI_PACKAGES=$PWD`).

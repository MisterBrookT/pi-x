// The board tab's look: white paper filling the pane, a floating tool bar at the bottom (thumb reach on iPhone and iPad).
export default String.raw`.board{position:absolute;inset:0;background:#fff;overflow:hidden;border-radius:inherit}
.board canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair}
.board.panning canvas{cursor:grab}
.board-bar{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:4px;
  background:rgba(250,250,250,.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(0,0,0,.08);border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.14);color:#3f3f46;max-width:calc(100% - 16px)}
.board-bar button{display:inline-flex;align-items:center;gap:4px;min-width:36px;height:36px;padding:0 8px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;font-size:13px;cursor:pointer}
.board-bar button:hover{background:rgba(0,0,0,.05)}.board-bar button[aria-pressed=true]{background:rgba(0,0,0,.09);color:#000}
.board-bar .swatch{min-width:30px;padding:0}.board-bar .swatch::before{content:"";width:16px;height:16px;border-radius:50%;background:var(--c);box-shadow:0 0 0 2px #fff,0 0 0 3px rgba(0,0,0,.12)}
.board-bar .swatch[aria-pressed=true]::before{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--c)}
.board-bar .sep{width:1px;height:20px;background:rgba(0,0,0,.1);margin:0 3px}
@media (max-width:699px){.board-bar button{min-width:32px;padding:0 5px}.board-bar button span{display:none}}`;

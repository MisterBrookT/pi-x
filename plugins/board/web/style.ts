// The canvas's look: white paper filling the inspector, a floating tool bar at the bottom (thumb reach on iPhone and iPad). It
// covers the page on a phone. Beside other sections it has a fixed height.
export default String.raw`.board-box{position:relative;height:360px}#inspCanvas>h2{display:none}
body.insp-canvas .inspector:not([hidden]){display:flex;flex-direction:column;overflow:hidden}body.insp-canvas #inspWork{flex:1;min-height:0}body.insp-canvas #inspCanvas{flex:1;min-height:0;margin:0;display:flex}body.insp-canvas .board-box{flex:1;height:auto;margin:6px 0}
@media(max-width:760px){body.insp-canvas{--sheet-part:1}}@media(min-width:761px){body.insp-canvas{--insp-w:min(600px,86vw)}}@media(min-width:1000px){body.insp-canvas{--insp-w:min(600px,calc(100vw - 580px))}}
.board-note{position:absolute;left:12px;right:12px;top:12px;margin:0;text-align:center;font-size:13px;color:#3f3f46}.board-note[hidden]{display:none}.board-bar .board-close{display:none}
.board{position:absolute;inset:0;background:#fff;overflow:hidden;border-radius:inherit}
.board canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair}
.board.panning canvas{cursor:grab}
.board-bar{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:4px;
  background:rgba(250,250,250,.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(0,0,0,.08);border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.14);color:#3f3f46;max-width:calc(100% - 16px)}
.board-bar button{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:36px;height:36px;padding:0 8px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;font-size:13px;cursor:pointer}
@media(hover:hover){.board-bar button:hover{background:rgba(0,0,0,.05)}}.board-bar button[aria-pressed=true]{background:rgba(0,0,0,.09);color:#000}
.board-bar .swatch{min-width:30px;padding:0}.board-bar .swatch::before{content:"";width:16px;height:16px;border-radius:50%;background:var(--c);box-shadow:0 0 0 2px #fff,0 0 0 3px rgba(0,0,0,.12)}
.board-bar .swatch[aria-pressed=true]::before{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--c)}
.board-bar .sep{width:1px;height:20px;background:rgba(0,0,0,.1);margin:0 3px}
@media(pointer:coarse){.board-bar button{min-height:44px}}@media(max-width:760px){.board-bar button{min-width:30px;padding:0 4px}.board-bar .board-close{display:inline-flex;white-space:nowrap}}.board-bar button span{display:none}`;

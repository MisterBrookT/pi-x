// brook 12-19 (/model roles tab, page part): the Models | Roles tabs and the roles pane in the model sheet. Phone: one
// column, 44px+ targets; Mac: the same inside the sheet's 720px.
export default String.raw`
.mr-tabs{display:flex;gap:6px;padding:10px 12px 4px;position:sticky;top:0;background:var(--bg);z-index:1}
.actions .mr-tabs button{display:inline-block;width:auto;min-height:40px;padding:6px 16px;border:1px solid var(--line);border-radius:16px;border-top:1px solid var(--line)}
.actions .mr-tabs button[aria-selected="true"]{background:var(--accent);color:var(--bg);border-color:var(--accent)}
#mrPane .mr-ent{display:block;overflow-wrap:anywhere}#mrPane .mr-act{color:var(--text)}#mrPane .mr-off{opacity:.5}#mrPane i{font-style:normal;color:var(--muted)}
#mrPane .mr-row{display:flex;align-items:center;gap:6px;border-top:1px solid var(--line);padding-right:10px}
#mrPane .mr-row .mr-pick{flex:1;min-width:0;border-top:0;overflow-wrap:anywhere}
#mrPane .mr-row select{min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text);font:inherit;padding:0 6px}
.actions #mrPane .mr-ic{width:44px;min-width:44px;min-height:44px;padding:0;text-align:center;border:0}
#mrPane .mr-back{font-weight:600}#mrPane .mr-search{display:block;padding:8px 16px}
#mrPane .mr-search input{width:100%;min-height:44px;border:1px solid var(--line);border-radius:12px;padding:0 12px;background:var(--bg);color:var(--text);font:inherit}
#mrPane .mr-save{padding:10px 16px 14px;border-top:1px solid var(--line)}
.actions #mrPane .mr-savebtn{text-align:center;min-height:48px;border-radius:14px;background:var(--accent);color:var(--bg);border:0;font-weight:600}
#mrPane .mr-note{color:var(--text)}
`;

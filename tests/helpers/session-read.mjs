// The hub's one session read (GET /api/sessions/<id>?after=0&all=1), flattened to { ...meta, messages } for tests.
export const sessionUrl = (base, id) => `${base}/api/sessions/${id}?after=0&all=1`;
export const flat = r => r && r.meta ? { ...r.meta, messages: r.changed.map(x => x[1]) } : r;

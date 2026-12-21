// The desk and meta role names and the desk's timings: no imports, so the agents plugin can use them without the Phi app
// (desk.ts, which holds the claim and the board links, is the Phi app's: plugins/agents/host.ts).
export const DESK = "desk", META = "meta";
/** How often a desk checks it still is one (ms). */
export const DESK_TICK_MS = 15_000;
/** brook 12-21: a claimant gets this long to show up live on the hub before the old desk takes the desk back. */
export const CLAIM_GRACE_MS = 60_000;

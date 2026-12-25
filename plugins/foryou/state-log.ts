// Phi-only: mirrors every loop change into the one event log (state/, kind=loop). Imported by host.ts, hub.ts and the daemon,
// which all run where the Phi state log lives; plain Pi never loads it, so there the list is the only record.
import { emit } from "../shared/event-log.ts";
import { setLoopSink } from "./proactive-store.ts";

setLoopSink((id, event, fields) => { emit("loop", id, event, { source: "foryou", fields }); });

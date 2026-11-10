/** Quiet checks for every tracked wait (jobs, subagents, chat): 30, then 60 min, then the agent picks. Lives in tracker.ts (brook 11-10). */
export { WAIT_CHECKS, NO_CHECK, clock, nextCheck, type Check } from "../core/tracker.ts";

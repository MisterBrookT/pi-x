export interface JobKnobs { warnGB: number; killGB: number; everySeconds: number; maxProcs: number; heavySlots: number }
export const JOB_DEFAULTS: JobKnobs = { warnGB: 4, killGB: 8, everySeconds: 10, maxProcs: 64, heavySlots: 2 };

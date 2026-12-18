// brook 12-18: the job plugin's config part, `knobs.jobs`: the memory guard's caps (plugins/job/memory.ts).
// The base config merges it in through core/installed-config.ts.
import { num, obj, type ConfigPart } from "../core/config-nodes.ts";

export interface JobKnobs { warnGB: number; killGB: number; everySeconds: number }
export const JOB_DEFAULTS: JobKnobs = { warnGB: 4, killGB: 8, everySeconds: 10 };

export const config: ConfigPart = {
	knobs: {
		jobs: obj({
			warnGB: num(0.1, 1024, "a job whose process tree uses more memory (RSS) than this warns its session once"),
			killGB: num(0.1, 1024, "a job whose process tree uses more memory (RSS) than this is killed; its end message says why"),
			everySeconds: num(1, 3600, "how often a running job's memory is read", true),
		}),
	},
	defaults: { knobs: { jobs: JOB_DEFAULTS } },
};

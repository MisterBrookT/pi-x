// brook 11-20: "CPU/memory monitor": the sampler. process.cpuUsage()/memoryUsage() deltas, no ps. Each Phi process records a
// row a minute into phi.db (usage-store.ts, Phi-only); plain Pi only has the sampler.

const USAGE_KIND = "proc-usage";
const USAGE_MS = 60_000;
export type UsageRow = { pid: number; session?: string; name?: string; cwd: string; cpu: number; rss: number; heap: number; child?: boolean };

/** A sampler: each call returns CPU % since the previous call (100 = one full core) and memory in MB. @public */
export function usageSampler(cpu = () => process.cpuUsage(), mem = () => process.memoryUsage(), clock = () => performance.now()) {
	let lastCpu = cpu(), lastT = clock();
	return () => {
		const c = cpu(), t = clock(), wall = Math.max(1, t - lastT);
		const used = (c.user - lastCpu.user + c.system - lastCpu.system) / 1000;
		lastCpu = c; lastT = t;
		const m = mem();
		return { cpu: Math.round(used / wall * 1000) / 10, rss: Math.round(m.rss / 1048576), heap: Math.round(m.heapUsed / 1048576) };
	};
}

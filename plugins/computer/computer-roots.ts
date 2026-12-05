

/** Where a state came from, so a stale one can be found again: by pid and window id, never by name alone. */
export interface Origin { app?: string; url?: string; pid?: number; windowId?: number }

/** One window row from a roots listing. */
export interface RootRow { ref: string; pid?: number; windowId?: number; main: boolean; titled: boolean; z: number; line: string }

/** Parse `- @r1 window App pid 123 — Title (z 5, windowId 9, …, main, onscreen)` rows. */
export const parseRoots = (text: string): RootRow[] =>
	text.split("\n").filter((line) => /@r\d+/.test(line)).map((line) => ({
		ref: /@r\d+/.exec(line)![0],
		pid: Number(/\bpid (\d+)/.exec(line)?.[1]) || undefined,
		windowId: Number(/\bwindowId (\d+)/.exec(line)?.[1]) || undefined,
		main: /[(,] ?main[,)]/.test(line),
		titled: /\bwindow\b/.test(line) && !/\(untitled\)/.test(line),
		z: Number(/\bz (\d+)/.exec(line)?.[1] ?? 1e9),
		line,
	}));

/**
 * Choose one window. An exact windowId or pid wins; otherwise prefer `preferPid`, then a titled main window.
 * Finder lists its untitled desktop backdrop first, and observing that fails, so titled windows go first.
 */
export const pickRoot = (rows: RootRow[], want: { pid?: number; windowId?: number; preferPid?: number } = {}): string | undefined => {
	if (want.windowId !== undefined) {
		const exact = rows.find((r) => r.windowId === want.windowId)?.ref;
		// A replaced window keeps its process: fall back to that pid, never to another app of the same name.
		if (exact || want.pid === undefined) return exact;
	}
	const pool = want.pid !== undefined ? rows.filter((r) => r.pid === want.pid) : rows;
	const rank = (r: RootRow) => (want.preferPid !== undefined && r.pid === want.preferPid ? 0 : 4) + (r.titled ? 0 : 2) + (r.main ? 0 : 1);
	return [...pool].sort((a, b) => rank(a) - rank(b) || a.z - b.z)[0]?.ref;
};

/** A browser the tool itself launched (throwaway profile, debugging port), not the user's own. */
export const isAutomationProcess = (args: string): boolean => /--remote-debugging-port=|--user-data-dir=\S*pi-\w+-cdp-|--use-mock-keychain/.test(args);

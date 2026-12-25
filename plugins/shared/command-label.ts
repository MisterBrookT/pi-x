// pi-x's own copy of the parts it uses from phi's state/agents.ts (2026-12-25).
// ---- label: what a shell command does, in at most three words, never its arguments ----
/** Words that only set the scene; the command that does the work comes after them. */
const SCENE = new Set(["cd", "export", "set", "source", ".", "pushd", "popd", "true", ":", "unset", "umask", "ulimit", "sleep", "echo", "printf", "mkdir", "date"]);
const WRAP = new Set(["time", "nohup", "sudo", "command", "exec", "nice", "caffeinate", "stdbuf", "xargs"]);
/** Commands whose next word says what they do (npm run check, git commit). */
const SUB = new Set(["npm", "pnpm", "yarn", "npx", "git", "make", "swift", "cargo", "go", "docker", "kubectl", "gh", "brew", "uv", "pip", "pip3", "mk", "kairos", "launchctl", "wrangler", "xcodebuild"]);
const RUNS_FILE = new Set(["node", "python", "python3", "bash", "sh", "zsh", "tsx", "bun", "deno", "osascript", "ruby"]);
const base = (w: string) => w.split("/").at(-1) ?? w;
const plain = (w: string) => /^[a-z][a-z:-]{0,19}$/i.test(w);
const words = (s: string) => s.trim().replace(/^[({]+\s*/, "").split(/\s+/).filter(Boolean);

const assigns = (x: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(x);
const dropWhile = (w: string[], test: (x: string) => boolean) => { let i = 0; while (i < w.length && test(w[i]!)) i++; return w.slice(i); };
/** Without the leading assignments and wrappers (env, timeout 60, nohup): the words of the command that runs. */
function unwrap(all: string[]): string[] {
	let w = all;
	for (;;) {
		w = dropWhile(w, assigns);
		const c = w[0] && base(w[0]);
		if (c === "env") w = dropWhile(w.slice(1), x => x.startsWith("-") || assigns(x));
		else if (c === "timeout" || c === "gtimeout") {
			w = w.slice(1);
			while (w[0] && (w[0].startsWith("-") || /^\d/.test(w[0]))) w = w.slice(/^-[sk]$/.test(w[0]) ? 2 : 1);
		} else if (c && WRAP.has(c)) w = dropWhile(w.slice(1), x => x.startsWith("-"));
		else return w;
	}
}
function sshLabel(w: string[]): string {
	let i = 1;
	while (w[i]?.startsWith("-")) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(w[i]!) ? 2 : 1;
	const host = (w[i] ?? "").split("@").at(-1)!.replace(/[^\w.-]/g, "").slice(0, 24);
	const remote = commandLabel(w.slice(i + 1).join(" ").replace(/^['"]|['"]$/g, "")).split(" ")[0];
	return ["ssh", host, remote].filter(Boolean).join(" ");
}
/** The words after `npm`, `git`: what they do, two at most. */
function subWords(w: string[]): string[] {
	const out: string[] = [];
	for (const x of w.slice(1)) {
		if (out.length === 2 || !plain(x)) break;
		out.push(x);
		if (!["run", "exec", "-m"].includes(x)) break;
	}
	return out;
}
/** What `node` or `python` runs: --test, -m <module>, or the script's file name. */
function ranFile(w: string[]): string[] {
	const x = w[1];
	if (x === "--test" || x === "test") return [x];
	if (x === "-m" && w[2] && plain(w[2])) return ["-m", w[2]];
	return x && /^[\w./-]+\.(mjs|cjs|js|ts|py|sh)$/.test(x) ? [base(x).slice(0, 32)] : [];
}
function labelOf(segment: string): string | undefined {
	const w = unwrap(words(segment)), cmd = w[0] && base(w[0]).replace(/[^\w.+-]/g, "");
	if (!cmd || SCENE.has(cmd)) return undefined;
	if (cmd === "ssh") return sshLabel(w);
	return [cmd.slice(0, 24), ...(SUB.has(cmd) ? subWords(w) : RUNS_FILE.has(cmd) ? ranFile(w) : [])].join(" ");
}

/** Split at && || ; | and newlines, but not inside quotes (ssh host 'cd x && make' is one command). */
function segments(s: string): string[] {
	const out: string[] = []; let cur = "", q = "";
	for (let i = 0; i < s.length; i++) {
		const c = s[i]!;
		if (q) { if (c === q) q = ""; cur += c; }
		else if (c === "'" || c === '"') { q = c; cur += c; }
		else if (c === ";" || c === "\n" || c === "|" || (c === "&" && s[i + 1] === "&")) { out.push(cur); cur = ""; if (s[i + 1] === c) i++; }
		else cur += c;
	}
	out.push(cur);
	return out;
}

const TEST = /^(node (--test|test|test-run\.mjs|ratchet\.mjs|deploy-gate\.mjs)|(npm|pnpm|yarn) (run )?(test|check|ratchet|t)\b|pytest|python3? -m (pytest|unittest)|swift test|make (test|check|doctor)|cargo test|go test|npx playwright|xcodebuild)|^ssh \S+ (pytest|make)$/;
/** A label that names a test run. */
const isTest = (label: unknown) => typeof label === "string" && TEST.test(label);

/** `cd /tmp/x && FOO=1 timeout 60 npm run check` -> "npm run check". Of several commands, a test run wins, else the first that does work. */
export function commandLabel(command: unknown): string {
	if (typeof command !== "string") return "";
	const head = command.split(/<<-?\s*['"]?\w+/)[0]!;
	const labels = segments(head).map(labelOf).filter((x): x is string => !!x);
	return (labels.find(isTest) ?? labels[0] ?? "").slice(0, 60);
}

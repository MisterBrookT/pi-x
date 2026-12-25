// Loaded by hermetic.mjs in every test process: no test can reach the live tmux server (outage of 2026-12-24).
// - PHI_TMUX_SOCKET points product code at a socket in the test's own temp folder; PHI_HERMETIC makes it refuse without one.
// - A `tmux` first in PATH refuses any call without `-S <full path>`, and any path that may be a live server.
import { accessSync, chmodSync, constants, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const onPath = path => { for (const d of path.split(delimiter)) { if (!d) continue; const f = `${d}/tmux`; try { accessSync(f, constants.X_OK); return f; } catch {} } return ""; };
const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
const wrapper = real => `#!/bin/sh
# phi tmux guard (tests/helpers/tmux-guard.mjs)
no() { echo "tmux guard: refused: $1" >&2; exit 97; }
[ "$#" = 1 ] && [ "$1" = -V ] && exec ${q(real)} -V
sock= prev=
for a in "$@"; do
  case "$prev" in
    -S) sock=$a; prev=; continue;;
    -f) prev=; continue;;
  esac
  case "$a" in
    -S|-f) prev=$a;;
    -N) ;;
    -*) no "$a before the command; use -S <full path>";;
    *) break;;
  esac
done
case "$sock" in /*) ;; *) no "no -S <full path>";; esac
[ -L "$sock" ] && no "$sock is a link"
dir=$(cd "$(dirname "$sock")" 2>/dev/null && pwd -P) || no "the socket's folder is gone: $sock"
[ "$(basename "$sock")" = phi-hub ] && no "$sock is named like the live server"
case "$(basename "$dir")" in tmux-[0-9]*) no "$dir holds live servers";; esac
unset TMUX TMUX_TMPDIR
exec ${q(real)} "$@"
`;

export function guardTmux(env = process.env) {
	delete env.TMUX; delete env.TMUX_TMPDIR;
	// A child test process inherits its parent's socket, wrapper and PATH.
	if (env.PHI_HERMETIC && env.PHI_TMUX_SOCKET) return;
	env.PHI_HERMETIC = "1";
	const dir = mkdtempSync(join(tmpdir(), "x-")), real = onPath(env.PATH ?? "");
	env.PHI_TMUX_SOCKET = join(dir, "main");
	if (!real) return;
	writeFileSync(`${dir}/tmux`, wrapper(real)); chmodSync(`${dir}/tmux`, 0o755);
	env.PATH = `${dir}${delimiter}${env.PATH}`;
}

// A hub in its own process for tests/agents/flow-hub-runs.test.mjs, so a test can SIGKILL it mid-run and start another
// on the same port: the phone hub (remote-hub.ts) with only the agents plugin, workflows on, subagents in the test's tmux.
// argv: <port> <token> <tmux socket> <workflows module>. Prints "port <n>" once it listens.
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";
import { agentsHub } from "../../../plugins/agents/hub.ts";
import { tmuxSessions } from "../../../plugins/agents/tmux.ts";
import agents from "../../../agents.config.ts";

const [port, token, socket, wfFile] = process.argv.slice(2);
const workflows = (await import(wfFile)).default;
let bound = Number(port);
const plugin = agentsHub({ enabled: () => true, sessions: tmuxSessions(socket), load: async () => ({ agents, workflows }), watchMs: 150, beatMs: 0, closeAfterMs: 100, hubPort: () => bound });
const hub = await startRemoteHub({ token, port: Number(port), transports: [], plugins: [plugin], timing: { staleMs: 60_000, sweepMs: 60_000 } });
bound = hub.port;
console.log(`port ${hub.port}`);

// Files that only tests use (scripts/checks.mjs knip). knip.config.js counts a test as a user, so dead code with a test stayed.
import all from "./knip.config.js";
export default {
	...all,
	node: false, // knip's Node plugin adds every test file as an entry
	entry: [
		...all.entry.filter(e => !e.startsWith("tests/")),
		"plugins/account/accounts-cli.ts", // run by hand (its README)
		"plugins/foryou/daemon.ts", // the 4u daemon, started by launchd (dev.brook.phi-proactive)
		"plugins/foryou/people-cli.ts", // `people` (npm run people:install)
	],
};

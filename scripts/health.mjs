#!/usr/bin/env node
// /health as JSON, for phi's Health page: phi runs this and never imports this package.
//   health.mjs [view] [argument]
// view: none for the summary, dev, agents, mac, rhythm, or a name from `repos`. argument: for agents (week, day, a repo,
// usage; "week phi" is one argument) and rhythm (days: 7, 14, 30 or 90).
// Prints one JSON object: {view, views, repos, sections} (Section in plugins/health/view.ts). A part that cannot be read is a
// red section or line in it. Exit 0 = done, also for an unknown view. Exit 2 = refused: only {"error"}. Exit 1 = crashed.
// It only reads the last saved result, with its time; the background health run makes them (plugins/health/saved-views.ts).
import { devRepos } from "../plugins/health/dev-store.ts";
import { VIEWS } from "../plugins/health/home.ts";
import { savedView } from "../plugins/health/saved-views.ts";

const print = (body, code = 0) => { process.exitCode = code; process.stdout.write(`${JSON.stringify(body)}\n`); };
const [name = "", argument = "", ...more] = process.argv.slice(2);
if (more.length) print({ error: "health takes a view and one argument" }, 2);
else print({ view: name, views: ["", ...VIEWS], repos: devRepos().map(r => r.name), sections: savedView(`${name} ${argument}`.trim()) });

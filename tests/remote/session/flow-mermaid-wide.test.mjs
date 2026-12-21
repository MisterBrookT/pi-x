// @area ui-phone @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/remote/session/flow-mermaid-wide.test.mjs with the plugins they test.
// brook 11-05: a 4u mermaid diagram too wide for any layout showed as raw source on the phone.
// Now the phone gets a readable outline (groups, items, arrows) that fits the screen, never the ```mermaid source.
import assert from "node:assert/strict";
import test from "node:test";
import { renderRemoteMarkdown } from "../../../plugins/remote/session/remote-markdown.ts";
import { renderFitted } from "../../../plugins/core/mermaid.ts";

const src = `flowchart TB
  subgraph You["You (Mac, iPhone, iPad)"]
    phi[Phi: agent workbench, phone remote, 4u]
  end
  subgraph Mac["Mac helpers"]
    kaji[Kaji: menu bar account rings]
    netkit[netkit: several Tailscale networks]
    securekit[securekit: read-only security check]
    mactools[mactools: Mac health]
  end
  subgraph ML["ML work (DGX, A800s)"]
    mlkit[mlkit: job queue, serving, watch, deploy]
    dashkit[dashkit: experiments and results page]
  end
  subgraph Side["Side tools"]
    pinpoint[pinpoint: comment on a preview site]
    dockit[dockit: test docs with fresh agents]
    yiyi[yiyi: translation app]
    taptalk[taptalk: tap to talk]
  end
  phi --> mlkit
  dashkit --> mlkit
  kaji --> phi`;



// brook 11-05 (reopen): the raw source was on the Mac TUI. Same diagram through the Mac's markdown transform at pane widths.
test("Mac TUI: the same wide diagram becomes the fitted outline at typical pane widths, never raw source", async () => {
	const { transformMermaidBlocks: transform } = await import("../../../plugins/mermaid/index.ts");
	const { host } = await import("../../../plugins/mermaid/host.ts");
	const transformMermaidBlocks = (text, width) => transform(text, width, host().render);
	for (const w of [80, 120, 160]) {
		const out = transformMermaidBlocks("Your kits.\n\n```mermaid\n" + src + "\n```\n", w).replace(/\x1b\[[0-9;]*m/g, "");
		assert.doesNotMatch(out, /```mermaid|subgraph|flowchart TB/, `no raw source at ${w}`);
		const body = out.split("```text\n")[1].split("\n```")[0].split("\n");
		assert.ok(Math.max(...body.map(l => [...l].length)) <= w, `fits ${w}`);
		assert.match(out, /Side tools/); assert.match(out, /Kaji → Phi/);
	}
});

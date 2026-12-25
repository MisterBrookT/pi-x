// 4u on the phone page: its pieces, through the public web API (core/hub-plugin.ts WebPieces). The page builder
// (plugins/remote/web/build.ts) places each one right after the base piece it names, so the page is the same as before.
import type { WebPieces } from "../shared/hub-plugin.ts";
import fyCssSessions from "./web/css/00-foryou-sessions.ts";
import fyCssChat from "./web/css/00-foryou-chat.ts";
import fyCssStrip from "./web/css/00-foryou-strip.ts";
import fyCssIcons from "./web/css/00-foryou-icons.ts";
import fyCssColours from "./web/css/00-foryou-colours.ts";
import c06 from "./web/css/04-feed-detail.ts";
import c09 from "./web/css/07-foryou-ask.ts";
import c16 from "./web/css/13b-timeline.ts";
import c17 from "./web/css/13c-foryou-detail.ts";
import c24 from "./web/css/19-foryou-feed.ts";
import c24b from "./web/css/19b-foryou-log.ts";
import c24c from "./web/css/19c-people.ts";
import c27 from "./web/css/22-job-cards.ts";
import j05 from "./web/js/04b-foryou-time.ts";
import j07 from "./web/js/06-live-strip.ts";
import jInsp from "./web/js/36-inspector-section.ts";
import j08 from "./web/js/07a-timeline.ts";
import jHooks from "./web/js/02b-foryou-hooks.ts";
import j09 from "./web/js/07b-foryou-feed.ts";
import j09b from "./web/js/07c-foryou-log.ts";
import j09c from "./web/js/07d-people.ts";
import jAct from "./web/js/07e-foryou-act.ts";
import j15 from "./web/js/11-job-cards.ts";
import jMem from "./web/js/17-memory-sheet.ts";
import j20 from "./web/js/16-foryou-click.ts";
import jV2 from "./web/js/50-v2-foryou.ts";
import cV2 from "./web/css/50-v2-foryou.ts";

export const web: WebPieces = {
	css: [
		{ feature: "foryou", file: "foryou/web/css/00-foryou-colours.ts", after: "core/css/00-theme.ts", text: fyCssColours },
		{ feature: "foryou", file: "foryou/web/css/00-foryou-sessions.ts", after: "core/css/02-sessions.ts", text: fyCssSessions },
		{ feature: "foryou", file: "foryou/web/css/00-foryou-chat.ts", after: "core/css/03-chat.ts", text: fyCssChat },
		{ feature: "foryou", file: "foryou/web/css/00-foryou-strip.ts", after: "core/css/09-model-chip-strip.ts", text: fyCssStrip },
		{ feature: "foryou", file: "foryou/web/css/00-foryou-icons.ts", after: "core/css/12-icons.ts", text: fyCssIcons },
		{ feature: "foryou", file: "foryou/web/css/04-feed-detail.ts", after: "core/css/03-chat.ts", text: c06 },
		{ feature: "foryou", file: "foryou/web/css/07-foryou-ask.ts", after: "core/css/06-composer.ts", text: c09 },
		{ feature: "foryou", file: "foryou/web/css/13b-timeline.ts", after: "core/css/12-icons.ts", text: c16 },
		{ feature: "foryou", file: "foryou/web/css/13c-foryou-detail.ts", after: "core/css/12-icons.ts", text: c17 },
		{ feature: "foryou", file: "foryou/web/css/19-foryou-feed.ts", after: "features/snip/css/18-snip.ts", text: c24 },
		{ feature: "foryou", file: "foryou/web/css/19b-foryou-log.ts", after: "features/snip/css/18-snip.ts", text: c24b },
		{ feature: "foryou", file: "foryou/web/css/19c-people.ts", after: "features/snip/css/18-snip.ts", text: c24c },
		{ feature: "foryou", file: "foryou/web/css/22-job-cards.ts", after: "features/passkey/css/38-passkey.ts", text: c27 },
		// The new page (brook 12-19): the same 4u styles after its board-tree piece, plus the card and view layout.
		{ feature: "foryou", file: "foryou/web/css/v2/00-foryou-colours.ts", after: "core/css/07-board-tree.ts", text: fyCssColours },
		{ feature: "foryou", file: "foryou/web/css/v2/13b-timeline.ts", after: "core/css/07-board-tree.ts", text: c16 },
		{ feature: "foryou", file: "foryou/web/css/v2/19b-foryou-log.ts", after: "core/css/07-board-tree.ts", text: c24b },
		{ feature: "foryou", file: "foryou/web/css/v2/04-feed-detail.ts", after: "core/css/07-board-tree.ts", text: c06 },
		{ feature: "foryou", file: "foryou/web/css/v2/13c-foryou-detail.ts", after: "core/css/07-board-tree.ts", text: c17 },
		{ feature: "foryou", file: "foryou/web/css/50-v2-foryou.ts", after: "core/css/07-board-tree.ts", text: cV2 },
	],
	js: [
		{ feature: "foryou", file: "foryou/web/js/02b-foryou-hooks.ts", after: "core/js/02-stream.ts", text: jHooks },
		{ feature: "foryou", file: "foryou/web/js/04b-foryou-time.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j05 },
		{ feature: "foryou", file: "foryou/web/js/06-live-strip.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j07 },
		{ feature: "foryou", file: "foryou/web/js/07a-timeline.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j08 },
		{ feature: "foryou", file: "foryou/web/js/07b-foryou-feed.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j09 },
		{ feature: "foryou", file: "foryou/web/js/07c-foryou-log.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j09b },
		{ feature: "foryou", file: "foryou/web/js/07d-people.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: j09c },
		{ feature: "foryou", file: "foryou/web/js/07e-foryou-act.ts", after: "features/exp-doodle/js/04a-doodle.ts", text: jAct },
		{ feature: "foryou", file: "foryou/web/js/11-job-cards.ts", after: "features/ask-cards/js/10-ask-cards.ts", text: j15 },
		{ feature: "foryou", file: "foryou/web/js/16-foryou-click.ts", after: "core/js/15-shell-ui.ts", text: j20 },
		{ feature: "foryou", file: "foryou/web/js/36-inspector-section.ts", after: "features/workspace/js/36b-inspector.ts", text: jInsp },
		{ feature: "foryou", file: "foryou/web/js/17-memory-sheet.ts", after: "core/js/17-sheets-memory.ts", text: jMem },
		// The new page (brook 12-19): the shared 4u drawing, then its views, sidebar card and Inbox rows.
		{ feature: "foryou", file: "foryou/web/js/v2/04b-foryou-time.ts", after: "term/script/06-details.ts", text: j05 },
		{ feature: "foryou", file: "foryou/web/js/v2/07a-timeline.ts", after: "term/script/06-details.ts", text: j08 },
		{ feature: "foryou", file: "foryou/web/js/v2/07c-foryou-log.ts", after: "term/script/06-details.ts", text: j09b },
		{ feature: "foryou", file: "foryou/web/js/v2/07e-foryou-act.ts", after: "term/script/06-details.ts", text: jAct },
		{ feature: "foryou", file: "foryou/web/js/50-v2-foryou.ts", after: "term/script/06-details.ts", text: jV2 },
	],
};

// brook 12-10 (repo split, PR 2): 4u's config part: the `foryou` section and its model roles.
// Listed in shared/config.ts.
import { PROVIDERS } from "../shared/provider-ids.ts";
import { bool, list, num, obj, oneOf, str, type ConfigPart } from "../shared/config-nodes.ts";

import { FORYOU_DEFAULTS, type ForyouSettings } from "./defaults.ts";
export { FORYOU_DEFAULTS, type ForyouSettings };

export const config: ConfigPart = {
	fields: {
		// brook 12-06 (item 5): 4u's settings, folded in from ~/.phi/proactive/config.json.
		foryou: obj({
			me: str(/^.{1,80}$/, "name", "brook's name as his chats show it"),
			meAliases: list(str(/^.{1,80}$/, "name", "another name the user shows up under in chats"), "the user's other sender names", { unique: true }),
			intervalSec: num(60, 86400, "seconds between 4u rounds", true),
			wechatWorkGroups: list(str(/^.{1,80}$/, "text", "a WeChat group name part or id"), "WeChat groups 4u reads (others are muted)", { unique: true }),
			sources: list(obj({
				kind: oneOf(["feishu", "feishu-all", "feishu-meeting", "dingtalk", "dingtalk-all", "wechat", "wechat-all", "gmail", "docs-comments", "command"], "the source adapter"),
				id: str(/^\S{1,200}$/, "id", "the chat or source id"),
				name: str(/^.{1,200}$/, "text", "the name shown"),
				project: str(/^\S/, "path", "a project folder for its items"),
				host: str(/^[a-z0-9.-]+$/i, "host", "the Feishu tenant host for links (feishu-meeting)"),
				profile: str(/^[a-z0-9_-]+$/i, "profile", "the lark-cli profile"),
				chat: oneOf(["group", "private"], "the chat type"),
				me: str(/^.{1,80}$/, "name", "brook's name in this source"),
				days: num(1, 30, "days to look back", true),
				max: num(1, 1000, "chats to read at most", true),
				exclude: list(str(/^.{1,200}$/, "text", "a chat name"), "chats to skip"),
				always: bool("every message is for brook (no filter)"),
				command: str(/^\S/, "command", "the command a command source runs"),
				file: str(/^\S/, "path", "the file a docs-comments or WeChat source reads (WeChat: msgsync's msg.db, default ~/data/msg/msg.db)"),
				query: str(/^.{1,500}$/, "query", "the Gmail search"),
				account: str(/^\S+$/, "account", "the mail account (required for a gmail source)"),
				root: str(/^\S/, "path", "the source's root folder"),
			}), "the chats and sources 4u reads each round"),
		}),
	},
	// brook 12-18 (inspector split): 4u adds only its own parts: the 4u section to the base's Info tab, and a Feed tab (the
	// section 'feed') after Info, Board, Files. The inspector is phi's key: phi merges them by tab name.
	defaults: { foryou: FORYOU_DEFAULTS, inspector: { tabs: [{ name: "Info", icon: "info", sections: ["foryou"] }, { name: "Feed", icon: "list", sections: ["feed"] }] } },
	roles: {
		"4u-round": { provider: PROVIDERS.codex.current, family: "luna", version: "newest" },
		"helper-fallback": { provider: PROVIDERS.anthropic.current, family: "haiku", version: "newest" },
	},
};

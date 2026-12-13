// brook 12-10 (repo split, PR 2): 4u's config part: the `foryou` section, the weekly review knob and its model roles.
// The base config merges it in through plugins/installed-config.ts.
import { bool, DAYS, hhmm, list, num, obj, oneOf, str, type ConfigPart } from "../core/config-nodes.ts";

interface ForyouSource { kind: string; id: string; name: string; [k: string]: unknown }
export interface ForyouSettings { me: string; intervalSec: number; wechatWorkGroups: string[]; sources: ForyouSource[] }
export interface WeeklyAt { day: typeof DAYS[number]; time: string }
export const FORYOU_DEFAULTS: ForyouSettings = {
	me: "brook",
	intervalSec: 600,
	wechatWorkGroups: ["Mango", "mango", "Kestrel", "新闻", "舆情", "VAI", "实验室", "课题组", "研究生", "可视化", "10000000007@chatroom", "10000000005@chatroom"],
	sources: [],
};
export const WEEKLY_DEFAULT: WeeklyAt = { day: "Sat", time: "20:00" };

export const config: ConfigPart = {
	knobs: { "4u": obj({ weeklyAt: obj({ day: oneOf(DAYS, "weekday of the 4u weekly filter review"), time: hhmm("time of the weekly review (Shanghai)") }) }) },
	fields: {
		// brook 12-06 (item 5): 4u's settings, folded in from ~/.phi/proactive/config.json.
		foryou: obj({
			me: str(/^.{1,80}$/, "name", "brook's name as his chats show it"),
			intervalSec: num(60, 86400, "seconds between 4u rounds", true),
			wechatWorkGroups: list(str(/^.{1,80}$/, "text", "a WeChat group name part or id"), "WeChat groups 4u reads (others are muted)", { unique: true }),
			sources: list(obj({
				kind: oneOf(["feishu", "feishu-all", "feishu-meeting", "dingtalk", "dingtalk-all", "wechat", "wechat-all", "gmail", "docs-comments", "command"], "the source adapter"),
				id: str(/^\S{1,200}$/, "id", "the chat or source id"),
				name: str(/^.{1,200}$/, "text", "the name shown"),
				project: str(/^\S/, "path", "a project folder for its items"),
				profile: str(/^[a-z0-9_-]+$/i, "profile", "the lark-cli profile"),
				chat: oneOf(["group", "private"], "the chat type"),
				me: str(/^.{1,80}$/, "name", "brook's name in this source"),
				days: num(1, 30, "days to look back", true),
				max: num(1, 1000, "chats to read at most", true),
				exclude: list(str(/^.{1,200}$/, "text", "a chat name"), "chats to skip"),
				always: bool("every message is for brook (no filter)"),
				command: str(/^\S/, "command", "the command a command source runs"),
				file: str(/^\S/, "path", "the file a docs-comments source reads"),
				query: str(/^.{1,500}$/, "query", "the Gmail search"),
				account: str(/^\S+$/, "account", "the mail account (required for a gmail source)"),
				root: str(/^\S/, "path", "the source's root folder"),
			}), "the chats and sources 4u reads each round"),
		}),
	},
	// brook 12-13: the 4u feed is the inspector section 'feed'; with 4u installed the default tabs add a Feed tab (after the base's Info, Board, Files).
	defaults: { knobs: { "4u": { weeklyAt: WEEKLY_DEFAULT } }, foryou: FORYOU_DEFAULTS, inspector: { tabs: [
		{ name: "Info", icon: "info", sections: ["info", "helpers", "cron", "todo", "foryou"] }, { name: "Board", icon: "users", sections: ["board"] }, { name: "Files", icon: "folder", sections: ["files"] }, { name: "Feed", icon: "list", sections: ["feed"] }] } },
	roles: {
		"4u": { provider: "phi-codex", family: "sol", version: "newest" },
		"4u-round": { provider: "phi-codex", family: "luna", version: "newest" },
		"helper-fallback": { provider: "phi-anthropic", family: "haiku", version: "newest" },
	},
};

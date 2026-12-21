// 4u's settings shape and defaults. Pure data, so plain Pi can read them; config.ts (the Phi config part) re-exports them.
interface ForyouSource { kind: string; id: string; name: string; [k: string]: unknown }
export interface ForyouSettings { me: string; intervalSec: number; wechatWorkGroups: string[]; sources: ForyouSource[] }
export const FORYOU_DEFAULTS: ForyouSettings = {
	me: "brook",
	intervalSec: 600,
	wechatWorkGroups: ["Mango", "mango", "Kestrel", "新闻", "舆情", "VAI", "实验室", "课题组", "研究生", "可视化", "10000000007@chatroom", "10000000005@chatroom"],
	sources: [],
};

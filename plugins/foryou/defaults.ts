// 4u's settings shape and defaults. Pure data, so plain Pi can read them; config.ts (the Phi config part) re-exports them.
interface ForyouSource { kind: string; id: string; name: string; [k: string]: unknown }
export interface ForyouSettings { me: string; meAliases: string[]; intervalSec: number; wechatWorkGroups: string[]; sources: ForyouSource[] }
export const FORYOU_DEFAULTS: ForyouSettings = {
	me: "brook",
	meAliases: [],
	intervalSec: 600,
	wechatWorkGroups: [],
	sources: [],
};

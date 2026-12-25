// brook 12-19 (/model roles tab): the roles view's state, pure (no Pi, no file, no terminal), so its logic is tested
// without a screen. The selector (selector.ts) maps keys to these actions and renders the state.
// Levels: roles (every role and its list) -> role (one role's ordered list: change, effort, add, remove, reorder, auto)
// -> models (search all models, signed-in first) -> sign-in (an unsigned provider) | effort (off..xhigh) -> back to role.
// brook 12-19: one row per model in a role. A model already in the role is `in list`; picking it edits that row's effort.
import { sameProvider } from "../shared/provider-ids.ts";
import { resolveEntry, STANDARD_ROLES, THINKING, type RoleModel, type RoleTable } from "../shared/role-models.ts";

/** The roles shown: the standard ones, then any other key in the file. */
export function rolesOf(table: Record<string, unknown>): string[] {
	return [...STANDARD_ROLES, ...Object.keys(table).filter(k => !(STANDARD_ROLES as readonly string[]).includes(k))];
}

/** The model an entry means now (a family -> its newest version): among signed-in models in scope, else signed-in, else all. */
export function shownEntry<T extends { provider: string; id: string }>(m: T, models: readonly { provider: string; id: string; signed: boolean; eligible?: boolean }[]): T {
	for (const pool of [models.filter(x => x.signed && x.eligible), models.filter(x => x.signed), models]) {
		const r = resolveEntry(m, pool);
		if (r !== m) return r;
	}
	return m;
}

export interface ModelInfo { provider: string; id: string; name?: string; signed: boolean; eligible?: boolean }
export type Action =
	| "up" | "down" | "enter" | "back" | "save" | "remove" | "moveUp" | "moveDown"
	| { type: "type"; text: string } | "backspace";
export type Effect =
	| { type: "save"; role: string; list: RoleModel[] | null }
	| { type: "signin"; provider: string }
	| { type: "exit" }
	| undefined;

type Level = "roles" | "role" | "models" | "signin" | "effort";
const ADD = -1, AUTO = -2;

export class RolesState {
	level: Level = "roles";
	cursor = 0;
	role = "";
	/** The role's list being edited; null = auto (the key is deleted, the default list applies). */
	draft: RoleModel[] | null = null;
	dirty = false;
	query = "";
	/** The entry the model pick replaces (ADD = a new fallback at the end). */
	editing = ADD;
	/** The row the effort pick writes: `editing`, or the existing row of an in-list model. */
	target = ADD;
	picked: ModelInfo | undefined;
	private roleCursor = 0;

	table: RoleTable;
	roles: string[];
	models: ModelInfo[];
	defaults: (role: string) => RoleModel[] | undefined;
	constructor(table: RoleTable, roles: string[], models: ModelInfo[], defaults: (role: string) => RoleModel[] | undefined = () => undefined) {
		this.table = table; this.roles = roles; this.models = models; this.defaults = defaults;
	}

	/** What a role resolves to now (its own key, else the default list). */
	listOf(role: string): RoleModel[] | undefined { return this.table[role] ?? this.defaults(role); }
	isAuto(role: string): boolean { return !this.table[role]; }
	/** The entry with its family resolved to the model it means now. */
	resolve<T extends { provider: string; id: string }>(m: T): T { return shownEntry(m, this.models); }
	private same(entry: { provider: string; id: string }, m: { provider: string; id: string }): boolean { const r = this.resolve(entry); return sameProvider(r.provider, m.provider) && r.id === m.id; }
	signed(m: { provider: string; id: string }): boolean { return this.models.some(x => x.signed && this.same(m, x)); }
	/** The first signed-in entry of a list (the active one). */
	activeIndex(list: RoleModel[] | null | undefined): number { return list?.findIndex(m => this.signed(m)) ?? -1; }

	/** The role level's rows: each entry, then "add a fallback", then "auto". */
	roleRows(): number[] { return [...(this.draft ?? []).map((_, i) => i), ADD, AUTO]; }
	/** The models matching the search, signed-in first, then by provider and id. */
	filtered(): ModelInfo[] {
		const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
		const hay = (m: ModelInfo) => `${m.provider}/${m.id} ${m.name ?? ""}`.toLowerCase();
		return this.models.filter(m => words.every(w => hay(m).includes(w)))
			.sort((a, b) => Number(b.signed) - Number(a.signed) || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
	}
	rowCount(): number {
		switch (this.level) {
			case "roles": return this.roles.length;
			case "role": return this.roleRows().length;
			case "models": return this.filtered().length;
			case "effort": return THINKING.length;
			case "signin": return 1;
		}
	}
	rowKind(): number { return this.roleRows()[this.cursor] ?? ADD; }
	/** The row already holding this model, other than the one being changed; -1 = not in the list. */
	inList(m: { provider: string; id: string }): number {
		return (this.draft ?? []).findIndex((x, i) => i !== this.editing && this.same(x, m));
	}

	act(a: Action): Effect {
		if (typeof a === "object") return this.type(a.text);
		const n = this.rowCount();
		switch (a) {
			case "up": if (n) this.cursor = (this.cursor - 1 + n) % n; return;
			case "down": if (n) this.cursor = (this.cursor + 1) % n; return;
			case "backspace": return this.type(null);
			case "enter": return this.enter();
			case "back": return this.back();
			case "save": return this.save();
			case "remove": return this.remove();
			case "moveUp": return this.move(-1);
			case "moveDown": return this.move(1);
		}
	}

	private type(text: string | null): Effect {
		if (this.level !== "models") return;
		this.query = text === null ? this.query.slice(0, -1) : this.query + text;
		this.cursor = 0;
	}

	private open(role: string) {
		this.role = role;
		this.draft = this.table[role] ? this.table[role]!.map(m => ({ ...m })) : null;
		this.dirty = false;
		this.level = "role";
		this.cursor = 0;
	}

	private enter(): Effect {
		switch (this.level) {
			case "roles": {
				const role = this.roles[this.cursor];
				if (!role) return;
				this.roleCursor = this.cursor;
				this.open(role);
				return;
			}
			case "role": {
				const kind = this.rowKind();
				if (kind === AUTO) { this.draft = null; this.dirty = true; this.cursor = 0; return; }
				this.editing = kind;
				this.query = "";
				this.level = "models";
				const current = kind >= 0 ? this.draft![kind] : undefined;
				const at = current ? this.filtered().findIndex(m => this.same(current, m)) : -1;
				this.cursor = Math.max(0, at);
				return;
			}
			case "models": {
				const m = this.filtered()[this.cursor];
				if (!m) return;
				this.picked = m;
				const at = this.inList(m);
				this.target = at >= 0 ? at : this.editing;
				if (at >= 0) { this.toEffort(); return; }
				if (!m.signed) { this.level = "signin"; this.cursor = 0; return; }
				this.toEffort();
				return;
			}
			case "signin": return { type: "signin", provider: this.picked!.provider };
			case "effort": return this.pickEffort(THINKING[this.cursor]!);
		}
	}

	private pickEffort(thinking: RoleModel["thinking"]): undefined {
		const list = this.draft ?? [], old = list[this.target], picked = this.picked!;
		// The row's own model picked again is an effort change: a family entry stays a family, under the name it was written with.
		const { provider, id } = old && this.same(old, picked) ? old : picked, m: RoleModel = { provider, id, thinking };
		if (old) list[this.target] = m;
		else list.push(m);
		this.draft = list;
		this.dirty = true;
		this.level = "role";
		this.cursor = this.target >= 0 ? this.target : list.length - 1;
	}

	private toEffort() {
		const old = this.target >= 0 ? this.draft?.[this.target] : undefined;
		this.level = "effort";
		this.cursor = Math.max(0, THINKING.indexOf(old?.thinking ?? "medium"));
	}

	private back(): Effect {
		switch (this.level) {
			case "roles": return { type: "exit" };
			case "role": this.level = "roles"; this.cursor = this.roleCursor; this.draft = null; this.dirty = false; return;
			case "models": this.level = "role"; this.cursor = Math.max(0, this.editing); return;
			case "signin": this.level = "models"; this.cursor = Math.max(0, this.filtered().indexOf(this.picked!)); return;
			case "effort": this.level = "models"; this.cursor = Math.max(0, this.filtered().indexOf(this.picked!)); return;
		}
	}

	private save(): Effect {
		if (this.level === "roles" || !this.role) return;
		const list = this.draft && this.draft.length ? this.draft.map(m => ({ ...m })) : null;
		if (list) this.table = { ...this.table, [this.role]: list };
		else { const { [this.role]: _gone, ...rest } = this.table; this.table = rest; }
		this.dirty = false;
		this.level = "role";
		return { type: "save", role: this.role, list };
	}

	private remove(): Effect {
		const kind = this.rowKind();
		if (this.level !== "role" || kind < 0 || !this.draft) return;
		this.draft.splice(kind, 1);
		this.dirty = true;
		this.cursor = Math.min(this.cursor, this.roleRows().length - 1);
	}

	private move(d: number): Effect {
		const kind = this.rowKind(), list = this.draft;
		if (this.level !== "role" || kind < 0 || !list) return;
		const to = kind + d;
		if (to < 0 || to >= list.length) return;
		[list[kind], list[to]] = [list[to]!, list[kind]!];
		this.dirty = true;
		this.cursor = to;
	}
}

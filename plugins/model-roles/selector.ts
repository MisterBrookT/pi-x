// brook 12-19 (/model roles tab): Pi's own model selector with a third scope. Pi's ModelSelectorComponent has no hook for a
// tab, so this subclasses it: all and scoped stay Pi's code (keys, search, sorting, Enter = this session, Ctrl+S = Pi's
// default); Tab cycles all -> scoped -> roles (scoped skipped when there are none, as Pi does); in roles the list is
// replaced by the roles view (state.ts). It relies on Pi's private `scope`, `scopeText`, `setScope` and `handleInput`;
// tests/model-roles/pin.test.mjs fails loudly when a Pi update moves them.
import { DynamicBorder, keyText, ModelSelectorComponent } from "@earendil-works/pi-coding-agent";
import { getKeybindings, matchesKey, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { formatEntry, THINKING, type RoleModel } from "../shared/role-models.ts";
import { RolesState, type Action, type Effect } from "./state.ts";

type Ctor = ConstructorParameters<typeof ModelSelectorComponent>;
export interface Paint { fg(color: string, text: string): string; bold(text: string): string }
export interface RolesHooks {
	state: RolesState;
	/** Save a role (null = auto: delete its key). Returns an error to show, or undefined. */
	save(role: string, list: RoleModel[] | null): string | undefined;
	/** An unsigned provider was picked: sign in (Accounts' path). */
	signIn(provider: string): void;
	/** The session follows a role and has its own pick: Ctrl+R clears it. Undefined = no override now. */
	followRole?: () => void;
	paint: Paint;
}

interface PiPrivate { scope: string; scopeText?: Text; scopeHintText?: Text; scopedModelItems: unknown[]; setScope(s: string): void; children: unknown[] }

/** The roles view's action for a key (Pi's keybindings for move, confirm, cancel and save). */
function rolesAction(data: string, level: RolesState["level"]): Action | undefined {
	const kb = getKeybindings();
	// Alt+arrow is not a Pi keybinding action; handle it before named matches so terminal escape sequences cannot be consumed as navigation.
	if (matchesKey(data, "alt+up")) return "moveUp";
	if (matchesKey(data, "alt+down")) return "moveDown";
	const named: [string, Action][] = [["tui.select.up", "up"], ["tui.select.down", "down"], ["tui.select.confirm", "enter"], ["tui.select.cancel", "back"], ["app.models.save", "save"]];
	const hit = named.find(([k]) => kb.matches(data, k as never));
	if (hit) return hit[1];
	if (level === "role" && (matchesKey(data, "delete") || matchesKey(data, "backspace"))) return "remove";
	if (level !== "models") return undefined;
	if (matchesKey(data, "backspace")) return "backspace";
	return data.length === 1 && data >= " " ? { type: "type", text: data } : undefined;
}

export class RolesModelSelector extends ModelSelectorComponent {
	private rolesNote = "";
	private readonly hooks: RolesHooks;
	private readonly cancel: () => void;

	constructor(hooks: RolesHooks, ...args: Ctor) {
		super(...args);
		this.hooks = hooks;
		this.cancel = args[5];
		const self = this as unknown as PiPrivate;
		if (!self.scopeText) {
			// Pi shows no scope line without scoped models; ours always has roles to Tab to.
			self.scopeText = new Text(this.scopeLine(), 0, 0);
			self.children.splice(2, 0, self.scopeText);
		} else self.scopeText.setText(this.scopeLine());
		if (self.scopeHintText) self.scopeHintText.setText(this.hintLine());
	}

	get rolesScope(): boolean { return (this as unknown as PiPrivate).scope === "roles"; }

	private scopeLine(): string {
		const p = this.hooks.paint, s = (this as unknown as PiPrivate).scope, hasScoped = (this as unknown as PiPrivate).scopedModelItems.length > 0;
		const tab = (name: string) => p.fg(s === name ? "accent" : "muted", name);
		return `${p.fg("muted", "Scope: ")}${[tab("all"), ...(hasScoped ? [tab("scoped")] : []), tab("roles")].join(p.fg("muted", " | "))}`;
	}
	private hintLine(): string {
		const p = this.hooks.paint;
		return `${p.fg("dim", keyText("tui.input.tab"))}${p.fg("muted", " scope (all/scoped/roles)")}${this.hooks.followRole ? `${p.fg("dim", "  ctrl+r")}${p.fg("muted", " follow role")}` : ""}`;
	}

	private nextScope(): void {
		const self = this as unknown as PiPrivate, hasScoped = self.scopedModelItems.length > 0;
		const order = hasScoped ? ["all", "scoped", "roles"] : ["all", "roles"];
		const next = order[(order.indexOf(self.scope) + 1) % order.length]!;
		if (next === "roles") self.scope = "roles";
		else { if (self.scope === "roles") self.scope = next === "all" ? "scoped" : "all"; self.setScope(next); }
		this.hooks.state.level = "roles";
		this.hooks.state.cursor = 0;
		this.rolesNote = "";
		self.scopeText?.setText(this.scopeLine());
		self.scopeHintText?.setText(this.hintLine());
	}

	override handleInput(data: string): void {
		const kb = getKeybindings();
		const st = this.hooks.state;
		if (kb.matches(data, "tui.input.tab") && (!this.rolesScope || st.level === "roles")) return this.nextScope();
		if (!this.rolesScope) {
			if (this.hooks.followRole && matchesKey(data, "ctrl+r")) { this.dispose(); return this.hooks.followRole(); }
			return super.handleInput(data);
		}
		const action = rolesAction(data, st.level);
		const effect: Effect = action ? st.act(action) : undefined;
		this.rolesNote = "";
		this.runEffect(effect);
	}

	private runEffect(effect: Effect): void {
		if (effect?.type === "exit") { this.dispose(); return this.cancel(); }
		if (effect?.type === "signin") { this.dispose(); return this.hooks.signIn(effect.provider); }
		if (effect?.type === "save") {
			const err = this.hooks.save(effect.role, effect.list);
			this.rolesNote = err ?? (effect.list ? `Saved ${effect.role}; its sessions switch now (busy ones at turn end).` : `${effect.role} is auto now: its key is gone, so it uses the default list.`);
		}
	}

	override render(width: number): string[] {
		if (!this.rolesScope) return super.render(width) as string[];
		const self = this as unknown as PiPrivate;
		const border = new DynamicBorder().render(width);
		const lines = [...border, "", self.scopeText?.render(width)[0] ?? "", self.scopeHintText?.render(width)[0] ?? "", "", ...this.rolesLines(), ...border];
		return lines.map(l => truncateToWidth(l, width, ""));
	}

	private rolesLines(): string[] {
		const st = this.hooks.state, p = this.hooks.paint;
		const arrow = (i: number) => (i === st.cursor ? p.fg("accent", "→ ") : "  ");
		const entry = (m: RoleModel, active: boolean) => {
			const now = st.resolve(m), text = `${formatEntry(m)}${now.id === m.id ? "" : ` (${now.id})`}`;
			return st.signed(m) ? (active ? p.fg("accent", text) : text) : p.fg("dim", `${text} (not signed in)`);
		};
		const out: string[] = [];
		const hint = (s: string) => out.push("", p.fg("dim", `  ${s}`));
		if (st.level === "roles") {
			st.roles.forEach((role, i) => {
				const list = st.listOf(role) ?? [], active = st.activeIndex(list);
				const shown = list.map((m, j) => entry(m, j === active)).join(p.fg("muted", " > "));
				out.push(`${arrow(i)}${i === st.cursor ? p.fg("accent", role.padEnd(8)) : role.padEnd(8)} ${shown || p.fg("dim", "(none)")}${st.isAuto(role) ? p.fg("muted", "  (auto)") : ""}`);
			});
			hint("enter edit role, esc close, first signed-in model is active");
		} else if (st.level === "role") {
			out.push(p.bold(`  ${st.role}`) + (st.draft ? "" : p.fg("muted", "  auto: no key in models.yaml, so the default list applies")) + (st.dirty ? p.fg("warning", "  (unsaved)") : ""));
			const list = st.draft ?? [], active = st.activeIndex(list);
			if (!st.draft) (st.defaults(st.role) ?? []).forEach(m => out.push(p.fg("dim", `     ${formatEntry(m)}`)));
			st.roleRows().forEach((kind, i) => {
				const label = kind >= 0 ? `${String(kind + 1).padStart(2)}. ${entry(list[kind]!, kind === active)}${kind === active ? p.fg("success", " ✓ active") : ""}` : kind === -1 ? p.fg("muted", "+ add a fallback") : p.fg("muted", "auto (clear this role: use the default list)");
				out.push(`${arrow(i)}${label}`);
			});
			hint(`enter change, del remove, alt+↑/↓ reorder, ${keyText("app.models.save")} save to ${st.role}, esc back`);
		} else if (st.level === "models") {
			out.push(`  ${p.fg("muted", "search:")} ${st.query}${p.fg("accent", "▏")}`);
			const all = st.filtered(), start = Math.max(0, Math.min(st.cursor - 5, all.length - 10));
			all.slice(start, start + 10).forEach((m, k) => {
				const i = start + k, text = `${m.id} ${p.fg("muted", `[${m.provider}]`)}`, mark = st.inList(m) >= 0 ? p.fg("muted", " in list") : "";
				out.push(`${arrow(i)}${m.signed ? (i === st.cursor ? p.fg("accent", m.id) + ` ${p.fg("muted", `[${m.provider}]`)}` : text) : p.fg("dim", `${m.id} [${m.provider}] not signed in`)}${mark}`);
			});
			if (!all.length) out.push(p.fg("muted", "  No matching models"));
			else if (all.length > 10) out.push(p.fg("muted", `  (${st.cursor + 1}/${all.length})`));
			hint("type to search, enter pick (in list: set that row's effort), esc back");
		} else if (st.level === "effort") {
			out.push(`  ${st.picked!.provider}/${st.picked!.id}: effort`);
			THINKING.forEach((t, i) => out.push(`${arrow(i)}${i === st.cursor ? p.fg("accent", t) : t}`));
			hint("enter pick, esc back");
		} else {
			out.push(`  ${st.picked!.provider} is not signed in.`);
			out.push(`${arrow(0)}${p.fg("accent", `Sign in to ${st.picked!.provider}`)}`);
			hint("enter sign in (Accounts), esc back");
		}
		if (this.rolesNote) out.push("", p.fg(this.rolesNote.startsWith("Saved") || this.rolesNote.includes("auto now") ? "success" : "error", `  ${this.rolesNote}`));
		out.push("");
		return out;
	}
}

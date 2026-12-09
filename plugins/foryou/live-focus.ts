import { isKeyRelease, matchesKey, type KeyId } from "@earendil-works/pi-tui";

export type LiveAction = "reply" | "show" | "close" | "do";

/** Input ownership for the existing strip, not a second editor or renderer. */
export function createLiveFocus(options: {
	rows(): { id: string }[];
	render(): void;
	act(id: string, verb: LiveAction): void;
	gone(): void;
	/** d / Backspace, after "Drop N? y/n" and y: drop those rows (undoable). */
	remove?(ids: string[]): void;
	/** Enter with marks: act on all marked rows at once. */
	actMany?(ids: string[]): void;
}) {
	let selectedId: string | undefined, detailId: string | undefined, confirm: string[] | undefined;
	const marked = new Set<string>();
	const reset = () => {
		selectedId = undefined;
		detailId = undefined;
		confirm = undefined;
		marked.clear();
		options.render();
	};
	return {
		get selectedId() {
			return selectedId;
		},
		/** s: the selected row's full detail, plain text; Esc goes back to the list. */
		get detailId() {
			return detailId;
		},
		/** Rows marked with Space, in list order. */
		get marked() {
			return options.rows().map(r => r.id).filter(id => marked.has(id));
		},
		/** While asking "Drop N? y/n": the ids it would drop. */
		get confirming() {
			return confirm;
		},
		reset,
		select(id: string) {
			selectedId = id;
			options.render();
		},
		focus(): boolean {
			const first = options.rows()[0];
			if (!first) return false;
			selectedId = first.id;
			options.render();
			return true;
		},
		handleInput(data: string): { consume: true } | undefined {
			if (!selectedId) return undefined;
			if (isKeyRelease(data)) return { consume: true };
			if (detailId) {
				if (matchesKey(data, "escape")) {
					detailId = undefined;
					options.render();
				} else if (matchesKey(data, "ctrl+c")) {
					reset();
					return undefined;
				}
				return { consume: true };
			}
			if (matchesKey(data, "escape")) {
				reset();
				return { consume: true };
			}
			if (matchesKey(data, "ctrl+c")) {
				reset();
				return undefined;
			}
			const rows = options.rows(),
				index = rows.findIndex((row) => row.id === selectedId);
			// Never reinterpret an old selection as the next row after phone actions or expiry.
			if (index < 0) {
				reset();
				options.gone();
				return { consume: true };
			}
			// "Drop N? y/n": y drops, anything else cancels. Never drops without the y.
			if (confirm) {
				const ids = confirm.filter(id => rows.some(r => r.id === id));
				confirm = undefined;
				if (matchesKey(data, "y") && ids.length && options.remove) {
					const rest = rows.filter(r => !ids.includes(r.id));
					selectedId = rest.length ? rest[Math.min(index, rest.length - 1)].id : undefined;
					for (const id of ids) marked.delete(id);
					options.remove(ids);
				}
				options.render();
				return { consume: true };
			}
			if (options.remove && (matchesKey(data, "d") || matchesKey(data, "backspace"))) {
				const m = rows.map(r => r.id).filter(id => marked.has(id));
				confirm = m.length ? m : [selectedId];
				options.render();
				return { consume: true };
			}
			if (matchesKey(data, "space")) {
				marked.has(selectedId) ? marked.delete(selectedId) : marked.add(selectedId);
				options.render();
				return { consume: true };
			}
			const step =
				matchesKey(data, "down") || matchesKey(data, "right")
					? 1
					: matchesKey(data, "up") || matchesKey(data, "left")
						? -1
						: 0;
			if (step) {
				selectedId = rows[(index + step + rows.length) % rows.length].id;
				options.render();
			} else {
				const number = rows
					.slice(0, 9)
					.findIndex((_, i) => matchesKey(data, String(i + 1) as KeyId));
				if (number >= 0) {
					selectedId = rows[number].id;
					options.render();
				} else {
					if (matchesKey(data, "s")) {
						detailId = selectedId;
						options.render();
						return { consume: true };
					}
					const verb = matchesKey(data, "enter")
						? "do"
						: undefined;
					if (verb) {
						const id = selectedId, many = rows.map(r => r.id).filter(x => marked.has(x));
						reset();
						if (many.length && options.actMany) options.actMany(many);
						else options.act(id, verb);
					}
				}
			}
			// Selection keys must not leak into brook's unchanged draft.
			return { consume: true };
		},
	};
}

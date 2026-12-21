import {
	CustomEditor,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { setEditorFocused } from "../shared/editor-focus.ts";
import { CURSOR_MARKER, matchesKey, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
	continuedListMarker,
	createImageLabel,
	expandSmartMarkers,
	type ImageReference,
	pastedImagePath,
} from "./smart-editor.ts";
import { WordCompletion } from "./word-completion.ts";

/** Wrap ghost text by words: the first line has `firstWidth` columns, later lines `width`; ends with … when cut. */
function wrapGhost(text: string, firstWidth: number, width: number, maxLines: number): string[] {
	const lines: string[] = [];
	let current = /^\s/.test(text) ? " " : "";
	let room = firstWidth;
	const flush = () => { lines.push(current); current = ""; room = width; };
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const candidate = current && current !== " " ? `${current} ${word}` : `${current}${word}`;
		if (visibleWidth(candidate) <= room) { current = candidate; continue; }
		if (current) flush();
		if (lines.length >= maxLines) { current = word; break; }
		current = visibleWidth(word) <= room ? word : sliceByColumn(word, 0, room, true);
	}
	if (current && lines.length < maxLines) { lines.push(current); current = ""; }
	if (current && lines.length) {
		const last = lines[lines.length - 1];
		const lastWidth = lines.length === 1 ? firstWidth : width;
		lines[lines.length - 1] = visibleWidth(last) < lastWidth ? `${last}…` : `${sliceByColumn(last, 0, lastWidth - 1, true)}…`;
	}
	return lines;
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const isNewline = (data: string): boolean =>
	matchesKey(data, "shift+enter") ||
	matchesKey(data, "alt+enter") ||
	data === "\n" ||
	data === "\x1b[13;2~";

/**
 * Inline completion: the rest of the current word (dictionary). Never history, never more than one line.
 */
export function completionSuggestion(text: string, wordCompletion: Pick<WordCompletion, "suffix">): string | undefined {
	if (!text || text.trimStart().startsWith("/")) return undefined;
	const suffix = wordCompletion.suffix(text);
	return suffix && !/\s/.test(suffix) ? suffix : undefined;
}

/** brook 12-19 (/model roles tab): `/model`, `/model <term>` and Ctrl+L go to plugins/model-roles first (pi.events);
 * when nothing takes them (that plugin off, or not in the TUI) they stay Pi's. Returns true when taken. */
export const MODEL_OPEN_EVENT = "phi:model-selector:open";
export function openModelSelector(pi: Pick<ExtensionAPI, "events">, search?: string): boolean {
	const req: { search?: string; handled?: boolean } = { search };
	pi.events.emit(MODEL_OPEN_EVENT, req);
	return req.handled === true;
}
/** The search term when `text` is Pi's /model command, else undefined (null = bare /model). */
export function modelCommand(text: string): string | null | undefined {
	const t = text.trim();
	if (t === "/model") return null;
	return t.startsWith("/model ") ? t.slice(7).trim() || null : undefined;
}

export default function smartEditor(pi: ExtensionAPI) {
	const images = new Map<number, ImageReference>();
	let nextImageId = 1;

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setEditorComponent((tui, editorTheme, keybindings) => {
			class SmartEditor extends CustomEditor {
				private smartPasteBuffer: string | undefined;
				private readonly wordCompletion = new WordCompletion(undefined, pi);

				constructor() {
					super(tui, editorTheme, keybindings);
					// Pi sets focused when a picker or dialog takes the keys and back when it closes; share it (↓ for 4u).
					let on = (this as any).focused === true;
					Object.defineProperty(this, "focused", { configurable: true, enumerable: true, get: () => on, set: (v: boolean) => { on = v; setEditorFocused(v); } });
					this.wordCompletion.onUpdate = () => tui.requestRender();
					// Pi sets onSubmit after this factory returns: wrap whatever it sets so /model reaches ours first.
					let submit: ((text: string) => void) | undefined;
					Object.defineProperty(this, "onSubmit", {
						configurable: true, enumerable: true, get: () => (submit ? this.submitFirst : undefined),
						set: (fn: ((text: string) => void) | undefined) => { submit = fn; },
					});
					this.submitFirst = (text: string) => {
						const term = modelCommand(text);
						if (term !== undefined && openModelSelector(pi, term ?? undefined)) return;
						submit?.(text);
					};
				}

				private submitFirst: (text: string) => void = () => {};

				private inlineSuggestion(): string | undefined {
					const lines = this.getLines();
					const cursor = this.getCursor();
					if (cursor.line !== lines.length - 1 || cursor.col !== (lines.at(-1)?.length ?? 0)) return undefined;
					const text = this.getText();
					return completionSuggestion(text, this.wordCompletion);
				}

				override render(width: number): string[] {
					const suggestion = this.inlineSuggestion();
					const lines = super.render(width);
					const cursorAt = suggestion ? lines.findIndex((line) => line.includes(CURSOR_MARKER)) : -1;
					if (!suggestion || cursorAt < 0) return lines.map((line) => truncateToWidth(line, width, ""));

					const beforeCursor = lines[cursorAt].slice(0, lines[cursorAt].indexOf(CURSOR_MARKER));
					const available = Math.max(0, width - visibleWidth(beforeCursor));
					const [first = ""] = wrapGhost(suggestion, available, Math.max(1, width), 1);
					const ghost = (text: string, room: number) => `${editorTheme.selectList.description(text)}${" ".repeat(Math.max(0, room - visibleWidth(text)))}`;
					return lines.map((line, index) => (index === cursorAt ? `${beforeCursor}${CURSOR_MARKER}${ghost(first, available)}` : truncateToWidth(line, width, "")));
				}

				/** An image path becomes a short label; any other paste goes to Pi, which folds a large one into [paste #N]. */
				private insertPastedValue(text: string): void {
					const imagePath = pastedImagePath(text);
					if (!imagePath) {
						super.handleInput(`${PASTE_START}${text}${PASTE_END}`);
						return;
					}
					const id = nextImageId++;
					const label = createImageLabel(id, imagePath);
					images.set(id, { id, path: imagePath, label });
					super.insertTextAtCursor(label);
				}

				override insertTextAtCursor(text: string): void {
					const imagePath = pastedImagePath(text);
					if (!imagePath) return super.insertTextAtCursor(text);
					this.insertPastedValue(text);
				}

				override handleInput(data: string): void {
					if (keybindings.matches(data, "app.model.select") && openModelSelector(pi)) return;
					if (matchesKey(data, "tab")) {
						const suggestion = this.inlineSuggestion();
						if (suggestion) {
							this.insertTextAtCursor(suggestion);
							return;
						}
					}

					if (this.smartPasteBuffer !== undefined) {
						this.smartPasteBuffer += data;
						const end = this.smartPasteBuffer.indexOf(PASTE_END);
						if (end >= 0) {
							const pasted = this.smartPasteBuffer.slice(0, end);
							const remainder = this.smartPasteBuffer.slice(end + PASTE_END.length);
							this.smartPasteBuffer = undefined;
							this.insertPastedValue(pasted);
							if (remainder) super.handleInput(remainder);
						}
						return;
					}

					const start = data.indexOf(PASTE_START);
					if (start >= 0) {
						if (start > 0) super.handleInput(data.slice(0, start));
						this.smartPasteBuffer = data.slice(start + PASTE_START.length);
						const end = this.smartPasteBuffer.indexOf(PASTE_END);
						if (end >= 0) {
							const pasted = this.smartPasteBuffer.slice(0, end);
							const remainder = this.smartPasteBuffer.slice(end + PASTE_END.length);
							this.smartPasteBuffer = undefined;
							this.insertPastedValue(pasted);
							if (remainder) super.handleInput(remainder);
						}
						return;
					}

					if (!isNewline(data)) {
						super.handleInput(data);
						return;
					}

					const cursor = this.getCursor();
					const marker = continuedListMarker(
						this.getLines()[cursor.line] ?? "",
						cursor.col,
					);
					super.handleInput(data);
					if (marker) super.insertTextAtCursor(marker);
				}
			}

			return new SmartEditor();
		});
	});

	pi.on("input", (event) => {
		const text = expandSmartMarkers(event.text, images);
		if (text !== event.text) return { action: "transform", text };
		return { action: "continue" };
	});
}

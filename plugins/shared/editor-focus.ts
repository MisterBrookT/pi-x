/**
 * Whether Pi's message editor has the keyboard right now. Pi moves focus to a picker, dialog or overlay while one is open
 * (question tool, ctx.ui.select/confirm/custom), so plain-editor shortcuts (↓ opens 4u) must check this first.
 * Shared on globalThis because each plugin is loaded on its own.
 */
const KEY = Symbol.for("phi.editorFocused");
type Store = { focused?: boolean };
const store = (): Store => ((globalThis as any)[KEY] ??= {}) as Store;
export const setEditorFocused = (on: boolean) => { store().focused = on; };
/** Unknown (no smart editor yet) counts as focused, the old behavior. */
export const editorHasKeyboard = () => store().focused !== false;

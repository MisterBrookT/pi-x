// The board's hub side (brook 12-12, plugins/board/README.md): each board is ~/.phi/boards/<name>.json (its strokes) and
// <name>.png (what it looks like, for a terminal agent). Pages save here and hear each other's changes as `board` events.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HubPlugin, RelayRule } from "../shared/hub-plugin.ts";

export const boardsDir = () => join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "boards");
const NAME = "[A-Za-z0-9_-]{1,60}";
const one = new RegExp(`^/api/board/(${NAME})$`), stroke = new RegExp(`^/api/board/(${NAME})/stroke$`);

type Stroke = { id: string; color: string; size: number; pen: boolean; pts: number[][] };
type Board = { name: string; strokes: Stroke[]; updated: number };
const isStroke = (s: Partial<Stroke> | undefined): s is Stroke => !!s && typeof s.id === "string" && s.id.length < 80 && typeof s.color === "string" && s.color.length < 20 && typeof s.size === "number" && Array.isArray(s.pts) && s.pts.length < 20000;

const file = (name: string, ext: string) => join(boardsDir(), `${name}.${ext}`);
const write = (path: string, data: string | Buffer) => { mkdirSync(boardsDir(), { recursive: true }); writeFileSync(path + ".tmp", data); renameSync(path + ".tmp", path); };
export function readBoard(name: string): Board {
	try { const b = JSON.parse(readFileSync(file(name, "json"), "utf8")); return { name, strokes: Array.isArray(b.strokes) ? b.strokes : [], updated: b.updated ?? 0 }; } catch { return { name, strokes: [], updated: 0 }; }
}
const saveBoard = (b: Board) => write(file(b.name, "json"), JSON.stringify(b));
const listBoards = () => { try { return readdirSync(boardsDir()).filter(f => f.endsWith(".json")).map(f => ({ name: f.slice(0, -5), updated: statSync(join(boardsDir(), f)).mtimeMs })); } catch { return []; } };

type Publish = (event: string, data: unknown) => void;
// The whole board (after undo, erase, clear) and its picture; the last writer wins.
async function saveAll(name: string, b: { strokes?: unknown[]; png?: unknown; from?: unknown } | undefined, publish: Publish) {
	if (!Array.isArray(b?.strokes) || !b.strokes.every(x => isStroke(x as Partial<Stroke>))) return { status: 400, body: { error: "bad strokes" } };
	const board = { name, strokes: b.strokes as Stroke[], updated: Date.now() };
	saveBoard(board);
	if (typeof b.png === "string" && b.png.startsWith("data:image/png;base64,")) write(file(name, "png"), Buffer.from(b.png.slice(22), "base64"));
	publish("board", { name, strokes: board.strokes, from: b.from });
	return { status: 200, body: { ok: true, png: file(name, "png") } };
}
// One finished stroke, appended and sent to the other pages at once.
function append(name: string, b: { stroke?: Partial<Stroke>; from?: unknown } | undefined, publish: Publish) {
	const board = readBoard(name);
	const add = b?.stroke;
	if (!isStroke(add)) return { status: 400, body: { error: "bad stroke" } };
	if (!board.strokes.some(s => s.id === add.id)) board.strokes.push(add);
	board.updated = Date.now(); saveBoard(board);
	publish("board", { name, add, from: b?.from });
	return { status: 200, body: { ok: true } };
}

export const boardHub = (): HubPlugin => hub => ({
	async route(method, path, body) {
		const publish: Publish = (e, d) => hub.publish(e, d);
		if (method === "GET" && path === "/api/board") return { status: 200, body: { dir: boardsDir(), boards: listBoards() } };
		const m = one.exec(path), s = stroke.exec(path);
		if (m && method === "GET") return { status: 200, body: { ...readBoard(m[1]), png: file(m[1], "png") } };
		if (m && method === "POST") return saveAll(m[1], await body(), publish);
		if (s && method === "POST") return append(s[1], await body(), publish);
		return undefined;
	},
});

export const relay: RelayRule = (path, method) =>
	(method === "GET" && (path === "/api/board" || one.test(path))) || (method === "POST" && (one.test(path) || stroke.test(path)));
export const hub = boardHub();

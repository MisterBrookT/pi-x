/**
 * brook 11-17: "it rendered. But just after some action like quit and reopen or reconnects. It's gone." The open
 * pickers live here, once per Pi process (globalThis survives an extension /reload, which drops bus listeners and the
 * remote plugin's own state while the picker stays on screen). phi's remote plugin reads the same map on every
 * snapshot, so the phone card is there for as long as the picker is; answer/cancel reach the picker directly, not through the bus.
 */
interface OpenQuestion {
	id: string; session?: string; question: string; context?: string;
	options: { label: string; description?: string }[];
	questions?: { header: string; question: string; context?: string; options: { label: string; description?: string }[] }[];
	answer: (text: string) => void; cancel: () => void;
}
const openRegistry: Map<string, OpenQuestion> = ((globalThis as { __phiOpenQuestions?: Map<string, OpenQuestion> }).__phiOpenQuestions ??= new Map());
/** Register an open picker; returns the remove. */
export function trackQuestion(q: OpenQuestion): () => void { openRegistry.set(q.id, q); return () => { if (openRegistry.get(q.id) === q) openRegistry.delete(q.id); }; }
/** Open pickers of this session (all when session is empty), oldest first. */
export function openQuestions(session?: string): OpenQuestion[] { return [...openRegistry.values()].filter(q => !session || !q.session || q.session === session); }

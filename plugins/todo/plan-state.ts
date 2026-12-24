/**
 * The update_plan state shape (brook 11-10: "todo we also use update_plan, that's simpler way to understand").
 * The plan text, the rows the widget draws, and the plan stored in a tool result; old `todo` snapshots migrate on read.
 * Phi's page reads the same result shape: { plan: [{ step, status, after?, job? }], explanation? }.
 */
type Status = "pending" | "in_progress" | "completed";
/** One step. `after` holds 1-based step numbers that must finish first. */
export interface Step { step: string; status: Status; after?: number[]; job?: string }
export interface PlanDetails { plan: Step[]; explanation?: string }
/** One widget row: 1-based id, status, and the unfinished prerequisites as " (after 1, 2)". */
interface PlanRow { id: string; text: string; status: "pending" | "active" | "done"; dependsOn?: string[]; after?: string }
export interface PlanPart { done: number; total: number; now: string; items: PlanRow[] }

const MARK: Record<Status, string> = { completed: "[✓]", in_progress: "[→]", pending: "[ ]" };
const unmet = (s: Step, plan: Step[]) => s.status === "completed" ? [] : (s.after ?? []).filter(n => plan[n - 1]?.status !== "completed");

/** "[✓] step", "[→] step", "[ ] step (after 2)": unfinished prerequisites inline; none means it can start now. */
export const formatPlan = (plan: Step[]): string => plan.map(s => {
	const u = unmet(s, plan);
	return `${MARK[s.status]} ${s.step}${s.job ? ` (waits on job ${s.job})` : ""}${u.length ? ` (after ${u.join(", ")})` : ""}`;
}).join("\n");

/** The widget's part: counts, the step to do now, and the rows (at most 60). Undefined for an empty plan. */
export function planPart(plan: Step[]): PlanPart | undefined {
	if (!plan.length) return undefined;
	const items: PlanRow[] = plan.map((s, i) => {
		const open = unmet(s, plan);
		return { id: String(i + 1), text: s.step.slice(0, 300), status: s.status === "completed" ? "done" : s.status === "in_progress" ? "active" : "pending",
			...(s.after?.length ? { dependsOn: s.after.map(String) } : {}), ...(open.length ? { after: ` (after ${open.join(", ")})` } : {}) };
	});
	const now = items.find(i => i.status === "active") ?? items.find(i => i.status === "pending");
	return { done: items.filter(i => i.status === "done").length, total: items.length, now: now?.text ?? "", items: items.slice(0, 60) };
}

/** Old `todo` items ({ id, text, status: pending|active|done, dependsOn: ids, parentId, agent }) as plan steps. */
type OldTodo = { id?: unknown; text?: unknown; status?: unknown; dependsOn?: unknown; job?: unknown } | undefined;
const migrateTodoItems = (items: OldTodo[]): Step[] => {
  const index = new Map(items.map((item, i) => [String(item?.id), i + 1]));
  return items.map(item => {
    const after = (Array.isArray(item?.dependsOn) ? item.dependsOn : []).map((id: unknown) => index.get(String(id))).filter((n: unknown): n is number => typeof n === "number");
    return {
      step: String(item?.text ?? ""),
      status: item?.status === "done" ? "completed" : item?.status === "active" ? "in_progress" : "pending",
      ...(after.length ? { after } : {}),
      ...(item?.job ? { job: String(item.job) } : {}),
    };
  });
};

/** The plan stored in a tool result: update_plan details, or an old todo snapshot migrated on read. */
export const planFromResult = (toolName: string, result: unknown): Step[] | undefined => {
  const details = result as { plan?: Step[]; items?: OldTodo[] } | undefined;
  if (toolName === "update_plan" && Array.isArray(details?.plan)) return details.plan;
  if (toolName === "todo" && Array.isArray(details?.plan)) return details.plan;
  if (toolName === "todo" && Array.isArray(details?.items)) return migrateTodoItems(details.items);
  return undefined;
};


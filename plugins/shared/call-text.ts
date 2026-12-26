/** An argument as one line for a tool's call line. A call is drawn while it streams, before Pi checks its arguments, so any value can
 *  be there: an object would make String() or join() throw. Only text and numbers are shown. */
export const callText = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "").replace(/\s+/g, " ").trim();

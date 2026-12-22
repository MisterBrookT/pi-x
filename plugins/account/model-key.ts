/** A provider-qualified model only separates at its first slash. */
export function splitModelKey(value: string): [provider: string, id: string] {
	const slash = value.indexOf("/");
	return slash < 0 ? [value, ""] : [value.slice(0, slash), value.slice(slash + 1)];
}

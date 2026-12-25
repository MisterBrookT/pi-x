import { PixApp } from "../../apps/pix/client.ts";

/** pix.app when it can do computer use; otherwise why not, and the older helper app is used. */
export type PixChoice = { app: PixApp } | { app?: undefined; why: string };

export async function choosePix(app = new PixApp()): Promise<PixChoice> {
	if (!app.installed) return { why: `pix.app is not installed (${app.path})` };
	try {
		const have = await app.permissions();
		const missing = [have.accessibility ? "" : "Accessibility", have.screen ? "" : "Screen Recording"].filter(Boolean);
		if (!missing.length) return { app };
		return { why: `pix.app is missing ${missing.join(" and ")}. At the Mac, run: ${app.setupCommand}` };
	} catch (error) {
		return { why: `pix.app does not answer: ${error instanceof Error ? error.message : String(error)}` };
	}
}

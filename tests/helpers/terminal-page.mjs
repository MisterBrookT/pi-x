import { crateBinary } from "../../plugins/remote/hub/rust-bin.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

// The first tab request otherwise builds the Rust host inside the browser's page-ready timeout.
export async function startTerminalHub(options) {
	await crateBinary("phi-term-host");
	return startRemoteHub(options);
}

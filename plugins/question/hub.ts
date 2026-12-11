// The public hub API (core/hub-plugin.ts): Settings > Behavior on the phone.
import { behaviorHub, behaviorRelayAllowed } from "./behavior.ts";
export const hub = behaviorHub();
export const relay = behaviorRelayAllowed;

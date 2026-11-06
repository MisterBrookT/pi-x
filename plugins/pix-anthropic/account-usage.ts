// Moved to accountkit (refreshAll); this shim keeps the old import path working.
import { refreshAll } from "../../packages/accountkit/index.ts";
import { readClaudeToken } from "./claude-auth.ts";

export const pollAccountUsage = (signal: AbortSignal): Promise<void> => refreshAll(signal, readClaudeToken);

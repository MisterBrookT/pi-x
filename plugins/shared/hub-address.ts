// Where phi's hub listens on this Mac and the file with its token. Without phi nothing answers there, and callers say so or go on.
import { homedir } from "node:os";
import { join } from "node:path";

export const hubHost = "127.0.0.1";
export const hubPort = 8787;
export const hubTokenPath = join(homedir(), ".pi/agent/phi-remote/token");

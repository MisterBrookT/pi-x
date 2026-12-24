# model-roles

Pi's `/model` with a third scope, `roles` (brook 12-19). `Scope: all | scoped | roles`, Tab cycles (scoped only when there are scoped models).

- **all / scoped**: Pi's own selector code (subclass of `ModelSelectorComponent`). Enter = this session, Ctrl+S = Pi's default (settings.json). Ctrl+R = follow role (shown only when this session has its own pick).
- **roles**: auto (Auto's order), desk, meta, plain, worker, scout and any other key in `~/.phi/models.yaml`, each with its ordered list (`provider/id:effort`, first signed-in = active, unsigned dimmed). Enter a role: Enter changes an entry (search, then effort), `+ add a fallback`, Del removes, Alt+↑/↓ reorders, `auto` deletes the key (the default list applies). Ctrl+S saves to the role. Picking an unsigned model offers sign-in (`/login <provider>` put in the editor). Esc goes back a level.
- **Apply in place**: a save stamps `models-apply.json` {roles: {role: at}}; every live session of that role (phi-agent role, plain pi = `plain`) applies the first signed-in entry and its effort once per stamp: at once when idle, at turn end when busy. A session's own `/model` or Ctrl+P pick wins until follow role.

- **Page (Ctrl+L / the strip's model, Mac and phone)**: the page keeps the base model sheet’s All/Scoped toggle and adds `Models | Roles` (Tab toggles with a keyboard). Roles works like the TUI: change (search, signed-in first), effort per entry, ↑/↓, ✕, `+ add fallback`, `auto`, Save. An unsigned pick offers Sign in through Settings › Accounts.

## How it is built

`index.ts` (the extension; the editor plugin hands it `/model`, `/model <term>` and Ctrl+L over `pi.events` `phi:model-selector:open`), `selector.ts` (the subclass and roles render), `state.ts` (pure roles-view state), `apply.ts` (stamp check, override). `hub.ts` (GET/POST `/api/model-roles`, relayed for the phone; signed-in state from `models-seen.json`, which each session writes from Pi's registry, else Pi's ModelRuntime over `~/.pi/agent` auth), `web.ts` + `web/` (the page tab, through `hooks.on('model')` after base `core/js/27-model.ts`; no base change). The writer is `plugins/shared/role-models.ts` (`setRole`, `clearRole`: comments kept, validated, tmp + rename).

## Ownership

- **Scope and roles:** Pi's `~/.pi/agent/settings.json` `enabledModels` is the opt-in list; `--models` takes precedence. To use a newly registered ID, add `provider/id` there and `provider/id:effort` in the ordered role in `~/.phi/models.yaml`. A role does not grant scope, and saving it never rewrites `enabledModels`. Explicit empty, invalid or unresolved scope does not expand eligibility. An out-of-scope pin stays selected; Auto routes only within its eligible role and does not replace the selection.
- **Newest of a family:** an entry may name a family instead of an id: `phi-anthropic/opus:medium`, `phi-codex/sol`, `antigravity-acp/neon`. It means the highest version of that family that is signed in and in scope. Use the same form in `enabledModels`, or the new version is out of scope. An exact id pins. `/model` roles shows the id it means now, and saving keeps the family; picking another version pins that one. Sessions that follow their role move to a new version at the start of their next turn.
- **Refresh:** Native cycling and the native Scoped picker use Pi's session scope. Refresh it with `/scoped-models` or restart/resume; `/reload` does not re-resolve the native list. Auto resolves changed settings before choosing its next physical request. Role settings are read when choosing, not used to switch live sessions.
- **Context:** `~/.pi/agent/context-limit.json` (linked from `agent-config/context.json`) sets a 350,000-token default and exact `overrides` by `provider/id`. All physical models use the lesser of native window and configured limit; the Claude Code multiplier is not used by Pi. Invalid edits keep the last valid policy. While Auto is selected, display follows the last successful physical response; the idle Auto hint is only the next route.
- **Writes:** `~/.phi/models.yaml`, `~/.phi/models-apply.json`, `~/.phi/models-seen.json`, Pi's `settings.json` default (Ctrl+S in all/scoped), a `phi-model-override` session entry.
- **For phi:** `scripts/model-roles.mjs` (`read`, `set`) prints the roles as JSON; its header has the arguments and exit codes.
- **Check:** `node scripts/test.mjs tests/model-roles/*.test.mjs` (pin test fails when Pi's selector changes its private bits).

# model-roles

Pi's `/model` with a third scope, `roles` (brook 12-19). `Scope: all | scoped | roles`, Tab cycles (scoped only when there are scoped models).

- **all / scoped**: Pi's own selector code (subclass of `ModelSelectorComponent`). Enter = this session, Ctrl+S = Pi's default (settings.json). Ctrl+R = follow role (shown only when this session has its own pick).
- **roles**: auto (Auto's order), desk, meta, plain, worker, scout and any other key in `~/.phi/models.yaml`, each with its ordered list (`provider/id:effort`, first signed-in = active, unsigned dimmed). Enter a role: Enter changes an entry (search, then effort), `+ add a fallback`, Del removes, Alt+↑/↓ reorders, `auto` deletes the key (the default list applies). Ctrl+S saves to the role. Picking an unsigned model offers sign-in (`/login <provider>` put in the editor). Esc goes back a level.
- **Apply in place**: a save stamps `models-apply.json` {roles: {role: at}}; every live session of that role (phi-agent role, plain pi = `plain`) applies the first signed-in entry and its effort once per stamp: at once when idle, at turn end when busy. A session's own `/model` or Ctrl+P pick wins until follow role.

- **Page (Ctrl+L / the strip's model, Mac and phone)**: the base model sheet has one list and no all/scoped tabs, so the page adds `Models | Roles` (Tab toggles with a keyboard). Roles works like the TUI: change (search, signed-in first), effort per entry, ↑/↓, ✕, `+ add fallback`, `auto`, Save. An unsigned pick offers Sign in through Settings › Accounts.

## How it is built

`index.ts` (the extension; the editor plugin hands it `/model`, `/model <term>` and Ctrl+L over `pi.events` `phi:model-selector:open`), `selector.ts` (the subclass and roles render), `state.ts` (pure roles-view state), `apply.ts` (stamp check, override). `hub.ts` (GET/POST `/api/model-roles`, relayed for the phone; signed-in state from `models-seen.json`, which each session writes from Pi's registry, else Pi's ModelRuntime over `~/.pi/agent` auth), `web.ts` + `web/` (the page tab, through `hooks.on('model')` after base `core/js/27-model.ts`; no base change). The writer is `plugins/shared/role-models.ts` (`setRole`, `clearRole`: comments kept, validated, tmp + rename).

## Ownership

- **One model rule (brook 12-20)**: every role, `auto` included, is an ordered list; a session uses the first entry that is signed in and not out of quota (the account layer's `decide()`, the same rule as Auto) at that entry's effort. On a limit error a role session re-picks at the turn boundary (the failed request is dropped, the turn continues); after the reset it returns to the earlier entry at the next turn end or idle check. A pin wins: `/model`, Ctrl+P, or `pi --model X` at launch. Subagent children keep their launch model. Saving `auto` also writes Pi's `settings.json` `enabledModels` = `[phi-auto/auto, ...auto]` (Pi's Ctrl+P cycle); nothing routes from it.
- **Writes:** `~/.phi/models.yaml`, `~/.phi/models-apply.json`, `~/.phi/models-seen.json`, Pi's `settings.json` default (Ctrl+S in all/scoped), a `phi-model-override` session entry.
- **Check:** `node scripts/test.mjs tests/model-roles/*.test.mjs` (pin test fails when Pi's selector changes its private bits).

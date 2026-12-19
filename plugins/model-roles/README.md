# model-roles

Pi's `/model` with a third scope, `roles` (brook 12-19). `Scope: all | scoped | roles`, Tab cycles (scoped only when there are scoped models).

- **all / scoped**: Pi's own selector code (subclass of `ModelSelectorComponent`). Enter = this session, Ctrl+S = Pi's default (settings.json). Ctrl+R = follow role (shown only when this session has its own pick).
- **roles**: desk, meta, plain, worker, scout and any other key in `~/.phi/models.yaml`, each with its ordered list (`provider/id:effort`, first signed-in = active, unsigned dimmed). Enter a role: Enter changes an entry (search, then effort), `+ add a fallback`, Del removes, Alt+↑/↓ reorders, `auto` deletes the key (the default list applies). Ctrl+S saves to the role. Picking an unsigned model offers sign-in (`/login <provider>` put in the editor). Esc goes back a level.
- **Apply in place**: a save stamps `models-apply.json` {role, at}; every live session of that role (phi-agent role, plain pi = `plain`) applies the first signed-in entry and its effort once per stamp: at once when idle, at turn end when busy. A session's own `/model` or Ctrl+P pick wins until follow role.

## How it is built

`index.ts` (the extension; the editor plugin hands it `/model`, `/model <term>` and Ctrl+L over `pi.events` `phi:model-selector:open`), `selector.ts` (the subclass and roles render), `state.ts` (pure roles-view state), `apply.ts` (stamp check, override). The writer is `plugins/shared/role-models.ts` (`setRole`, `clearRole`: comments kept, validated, tmp + rename).

## Ownership

- **Writes:** `~/.phi/models.yaml`, `~/.phi/models-apply.json`, Pi's `settings.json` default (Ctrl+S in all/scoped), a `phi-model-override` session entry.
- **Check:** `node scripts/test.mjs tests/model-roles/*.test.mjs` (pin test fails when Pi's selector changes its private bits).

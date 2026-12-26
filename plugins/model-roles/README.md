# model-roles

Which models each role uses. `/model` shows it: Tab goes to `roles`, where you change a role's list and save with Ctrl+S. The file is `~/.phi/models.yaml`.

```yaml
plain: [phi-anthropic/opus:medium, phi-codex/sol]
scout: [phi-codex/gpt-6.3-astra:low]
```

The first entry that is signed in and has quota is used.

- **Family or exact version:** `phi-anthropic/opus` is the newest version you are signed in to; sessions move to a new one at their next turn. `phi-codex/gpt-6.3-astra` stays on that version.
- **To add a model:** if Pi's `enabledModels` (`~/.pi/agent/settings.json`) is set, add the model there too, in the same form. A role does not allow a model by itself. Pi's own list needs `/scoped-models` or a restart to see it.
- **Who wins:** your `/model` pick in a session, then the role's list. Ctrl+R in `/model` follows the role again. A subagent keeps the model it started with.
- **Context:** `~/.pi/agent/context-limit.json` limits every model's context; `overrides` sets one model.

For phi, `scripts/model-roles.mjs` reads and sets the roles as JSON. Check: `node scripts/test.mjs tests/model-roles/*.test.mjs`; its pin test fails when a new Pi changes the parts of its selector we build on.

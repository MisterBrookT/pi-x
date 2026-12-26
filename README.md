# Pi extensions

Run shell jobs, delegate work to subagents and search the web from Pi. The package also integrates with Phi, but installing it does not install the app.

## Try it in Pi

With Node 22.19 or newer and Pi installed, run from this checkout:

```sh
npm ci
npm run test:standalone
pi -e "$PWD"
```

Pi discovers the entries in `package.json` under `pi.extensions`. Providers still need their own sign-in. Features that use the Phi hub, phone UI or shared state need a running host.

## Test the Phi integration

Use a separate Phi checkout at its newest `main`. Install its dependencies there first. Then from this checkout:

```sh
npm run link-base -- /path/to/phi
npm test
npm run check
```

The link step is explicit. CI tests this package alone and, in a separate job, with Phi's newest `main`. A release links its own app checkout and loads the package beside it.

In a PR, a new or changed test file must fail on the base's code. If it is right that it passes there, add `// @passes-on-base <reason>` to the file in the same PR. That check cannot tell whether a test covers the real case, so a PR about restarts, reloads or message delivery also says which real run it had.

To test on another Pi than the pinned one, name its exact version. `npm ci` goes back to the pinned one.

```sh
npm run use-pi -- 1.12.0
npm test
```

[Roles and workflows](docs/agents.md) | [Models and accounts](docs/method/models.md) | [Tools and Mac UI](docs/method/tools.md) | [Alerts](docs/method/alerts.md)

## License

[MIT](LICENSE). Code copied or adapted from other projects keeps its own licence: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

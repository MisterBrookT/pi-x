# Pi extensions

Run shell jobs, delegate work to subagents and search the web from Pi. The package also integrates with Phi, but installing it does not install the app.

## Try it in Pi

With Node 22 or newer and Pi installed, run from this checkout:

```sh
npm ci
npm run test:standalone
pi -e "$PWD"
```

Pi discovers the entries in `package.json` under `pi.extensions`. Providers still need their own sign-in. Features that use the Phi hub, phone UI or shared state need a running host.

## Test the Phi integration

Use a separate Phi checkout at the revision in `package.json` under `phi.base`. Install its dependencies there first. Then from this checkout:

```sh
npm run link-base -- /path/to/phi
npm test
npm run check
```

The link step is explicit. CI tests standalone Pi first, then checks the pinned pair. A release links its own app checkout and loads the package beside it. Moving the integration pin alone does not change the npm lock.

[Roles and workflows](docs/agents.md) | [Models and accounts](docs/method/models.md) | [Tools and Mac UI](docs/method/tools.md) | [Alerts](docs/method/alerts.md)

## License

[MIT](LICENSE). Code copied or adapted from other projects keeps its own licence: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

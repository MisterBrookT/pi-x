# pix.app

The one Mac app that holds every macOS permission pix needs. It has no window and no Dock icon; opened by hand it does nothing.

| Permission | For |
|---|---|
| Accessibility | reading windows, clicks and keys |
| Screen & System Audio Recording | seeing windows |
| Full Disk Access | background jobs that read other apps' files |

macOS counts a child process under the app that started it. So the app starts the helpers and jobs itself:

- **Computer use:** `plugins/computer` starts the app in the background and asks it over a socket in `~/Library/Caches/pix`, which only your user can
  open. The app runs the pi-computer-use backend and a fixed list of helpers.
- **Background jobs:** a launchd job runs `~/Applications/pix.app/Contents/MacOS/pix --run <command> [args]`. It passes signals on and returns the
  exit code.

## Install and grant

```sh
node apps/pix/app.mjs install --sign "<certificate>"   # needs Xcode's command line tools and a code signing certificate
node ~/Applications/pix.app/Contents/Resources/setup.ts setup
```

`install` shows nothing and starts nothing. `setup` opens the settings page of each missing permission, one after the other, and waits until you
have turned it on. Without `setup` it only prints what is missing. `setup.ts files <path...>` says if the app can read those paths.

A self-signed certificate is enough. Keep it: macOS ties the permissions to it.

## Updating

macOS remembers a permission by bundle id and certificate, not by the app's contents. `app.mjs install` therefore signs with the certificate
of the installed app and refuses a build whose designated requirement differs. A pix update does not touch the app; `app.mjs status` says when
it is older than its source. `app.mjs back` puts the build before in place again. Jobs under `--run` use a new build after their next start.

## Files

| File | Job |
|---|---|
| `main.swift` | the app: `--run`, the server, the permission checks |
| `desk.swift` | helper for apps and windows, without AppleScript |
| `client.ts` | asks the app; used by the plugin and by `setup.ts` |
| `setup.ts` | what is missing, and the way to grant it. The app carries a copy of this and `client.ts` |
| `app.mjs` | build, install, back, status |

The other helpers are `plugins/computer/native/*.swift`. The backend is pi-computer-use 0.5.1, unchanged: the build downloads its source at a fixed
commit and checks each file's hash. Its licence is inside the app.

# macOS computer helper

Computer use needs the helper app at `~/Applications/pi-computer-use.app` (bundle id `com.injaneity.pi-computer-use`).
The plugin never installs, copies or re-signs it: when the app is missing, it stops with this path named.

The app and its Swift source (`native/macos/`) come from the npm package `@injaneity/pi-computer-use` 0.5.1. This folder
keeps that package's MIT `LICENSE` (credits Zane Chee), because our TypeScript backend is adapted from it.

**Installing that package replaces the app.** Its postinstall puts its own build at `~/Applications/pi-computer-use.app`.
If the signature differs from the app you had, macOS can drop its Accessibility and Screen Recording permissions, and you
must grant them again. To read the source or unpack the app without touching the installed one, use
`npm pack @injaneity/pi-computer-use@0.5.1`, which runs no install script.

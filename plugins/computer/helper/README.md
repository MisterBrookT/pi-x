# macOS computer helper

This folder ships the helper's Swift source (`bridge.swift`) and its upstream MIT `LICENSE` (credits Zane Chee), not a
signed app. Computer use needs the app at `~/Applications/pi-computer-use.app` (bundle id `com.injaneity.pi-computer-use`).
The plugin never installs, copies or re-signs it: when the app is missing, it stops with this path named.

Install it once from a build you trust. Re-signing changes the identity macOS uses for Accessibility and Screen
Recording, so grants made to an older build do not carry over; grant them again when asked.

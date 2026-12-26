# MainActivity accepts a forgeable CHANGE_SERVER action

Filed 2026-12-26, found while fixing WR-03 in phase 13.

## What

`MainActivity` is exported, as a LAUNCHER activity must be, and an explicit
intent ignores intent filters, so any installed app can send it
`com.rentular.app.CHANGE_SERVER`. Both `onCreate` and `onNewIntent` act on it by
calling `openServerSetup()`, which opens `ServerSetupActivity`. That activity is
declared `android:exported="false"` precisely so other apps cannot open it, and
this branch defeats that.

The damage is one screen appearing, not a credential, so it is low severity. But
the screen asks for a server URL, which makes it a plausible first step in
pointing somebody's app at an attacker's host.

## Why it was not fixed with WR-03

The launcher shortcut in `res/xml/shortcuts.xml` targets
`ServerSetupActivity` directly via `android:targetClass`, so the two
`MainActivity` branches look dead. Proving that needs a device: if some launcher
ignores `targetClass` and delivers the action to the main component instead,
removing the branches breaks the long-press shortcut.

## What to do

On the device pass (13-11), long-press the app icon and check the change-server
shortcut still works with both branches removed. If it does, remove them. If it
does not, the shortcut needs rewriting to target the activity properly first.

A token like the one `handleHandoffReturn` now uses cannot help here: the
launcher sends this intent and cannot hold an app-private secret.

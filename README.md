![Project Suggest](docs/banner.png)

# Project Suggest

A Hermes Desktop plugin that offers to save a repeatedly used local chat folder as a Hermes Project. It is opt-in: off until you enable **Project Suggest** in Desktop's plugin settings.

When an established, idle primary chat in a local profile is using a folder you have already chatted in (a distinct, older session in the same folder), a small banner above the composer offers **Save as Project** and **Not now**.

Platforms: macOS, Linux (including Windows' WSL2) and Windows. A folder can qualify only beneath a user home: `/Users/<name>/<folder>/…` on macOS, `/home/<name>/<folder>/…` on Linux and WSL, or a drive's `\Users\<name>\<folder>\…` on Windows (backslash paths). Other volumes and drives, Windows network/UNC paths, `/mnt/c/…` Windows folders seen from WSL, `/root`, the user's home itself and Windows shared profiles never qualify.

## When it appears

- The focused composer is the active, primary chat in a **local** connection and profile: the runtime and durable session IDs, session owner, focused profile, gateway profile, gateway readiness and the plugin-visible connection must all agree, and no Hermes cloud serving may be reported.
- The chat is idle (not busy, not awaiting a response, and its per-session busy flag is clear).
- The composer's folder is a specific user folder: home itself, generic containers (`Developer`, `dev`, `src`, `repos`, `work`, `workspace`, `GitHub`, `Documents/GitHub`, `Pictures`, `Music`, `Videos`, `Templates`, `Public`, `projects`, `code`, `Documents`, `Desktop`, `Downloads`, …), `~/Library`, `/Users/Shared`, Linux `snap` state, Windows `AppData` (and its legacy aliases), Windows shared profiles (`Public`, `Default`, `Default User`, `All Users`), the `Documents/Codex` data path, hidden components, and working-state folders (`scratch`, `cache`, `tmp`, `temp`, `node_modules`) never qualify.
- The folder was used in a **distinct earlier** persisted session that also has this exact `cwd`, is live in the running Desktop (open or restored since the desktop started) and is corroborated by `session.list`.
- No Project exists for the folder or an ancestor (checked with `projects.for_cwd`).
- Activity in other chats (their busy flags changing) never affects, cancels or re-reads this chat's offer.

Malformed, failing or ambiguous evidence hides the banner instead of guessing.

## What it reads and writes

Reads, through the public `@hermes/plugin-sdk` and `host.request` only — no transcript text, no model calls, no network requests, no polling:

- the SDK's watched state atoms: active and focused session IDs, focused session owner, focused profile, gateway profile, connection, gateway readiness, the composer's `cwd`, busy/awaiting-response flags, and the gateway activation epoch;
- `session.list` (limit 50) for exact persisted session IDs under the same profile;
- `host.listPersistedSessions` (limit 50, local connection, same profile) for creation-ordered rows with `cwd`;
- `projects.for_cwd` for the exact folder and profile.

Writes:

- One `projects.create` call, only after an explicit click: `{ name: <folder basename>, folders: [cwd], primary_path: cwd, profile, use: false }`. It leaves the chat, draft, project selection and branch alone.
- One plugin-local storage flag (`dismissed:<connection/profile/session/folder>`) when you click **Not now**.

## Saving

- A click rechecks the same chat, folder, profile, connection, epoch and the folder's Projects state immediately before the write. A click on a previously rendered banner cannot save a different folder.
- A reservation prevents repeated clicks and remounts from dispatching a second `projects.create`.
- Success is shown only when `projects.for_cwd` reads back the exact returned project ID with the same primary path and folder. Otherwise the banner says it could not confirm the save and points at Projects.
- A create that fails with a clean read-back (no Project for the folder) brings the banner back with a notice so you can retry by hand; nothing retries automatically. Once a write may have committed, no automatic or later click retries it in that chat.
- If a chat turn starts while the save is pending, the result is still shown in the same chat; only a change of chat, folder, profile, connection or activation epoch drops it. The status stays until your next turn in that chat.
- **Not now** hides the offer for that chat, profile and folder across remounts and reloads of the registration.

## Known limitations

- **Archived projects are invisible to the SDK.** `projects.for_cwd` does not return archived Projects, so a folder whose Project was archived can be offered again, and a click creates a new active Project.
- **Only a live earlier chat counts as corroboration.** Hermes Desktop 1.1.1's `session.list` lists the gateway's live sessions (`scope: "live"`). An older chat in the folder that exists only in storage (never opened or restored in this Desktop run) is not counted until it is opened once; the persisted list alone is not enough.
- **Dismissal is per chat, not per folder.** A new chat in the same folder asks again.
- **WSL drive mounts and network shares are not offered.** A folder reached as `/mnt/c/Users/…` inside WSL, a UNC path (`\\server\share` or `\\wsl.localhost\…`) or a drive path outside `Users` never qualifies. Windows folders qualify only as `C:\Users\<name>\<folder>\…` with backslashes (the spelling Hermes stores on Windows); forward-slash Windows paths are not offered.
- **Paths are used exactly as Hermes reports them.** Container and shared-profile names are matched case-insensitively, and the plugin never normalizes a path to make it qualify or to save it; every comparison is against the session's own `cwd` spelling.
- **A folder whose own name is a generic container (`work`, `library`, `code`, `projects`, `OneDrive - <Org>`, …) is never offered, wherever it sits.** Folders inside it qualify; a real project that is itself named one of those words does not.
- The Desktop sidebar refresh after a save is left to Hermes's own `projects.changed` handling; this plugin does not touch the sidebar. A live run on Desktop 1.1.1 confirmed the new Project appears grouped in the sidebar without a reload.

## Install

Copy the plugin folder (with `plugin.yaml` and `desktop/plugin.js` inside) to `$HERMES_HOME/plugins/project-suggest/`, then enable **Project Suggest** in Desktop's plugin settings. For a bare disk-plugin trial, place `desktop/plugin.js` at `$HERMES_HOME/desktop-plugins/project-suggest/plugin.js` instead. If you manually installed the v0.1 skill, don't preload it with this version.

Requires Hermes `>=1.1.1`, the Desktop release this revision was run live on (below). The plugin imports only `@hermes/plugin-sdk`, `react` and `react/jsx-runtime`; every SDK symbol it uses is present in the installed Desktop 1.1.1 SDK bundle (`sdk-DApAKlUd.js`). It has not been run on older Desktop releases.

Live check on Hermes Desktop 1.1.1 in isolated profiles:

- **macOS (packaged app):** the banner appeared in the later of two chats in one folder and not in the folder's oldest chat or a single-chat folder; **Save as Project** created exactly one Project with the right primary folder and showed “Saved as a Project.” while leaving the composer draft and chat messages untouched; the sidebar regrouped under the new Project; **Not now** hid the banner across chat switches and a page reload and created nothing; switching chats right after clicking Save cancelled the save before any write and the offer came back on return; chats in the already-saved folder got no offer.
- **Linux/WSL2 (Desktop 1.1.1 built from the same source, running in WSL2 Ubuntu on Windows 11 through WSLg):** with two seeded chats in `/home/tony/ps-live-b`, the banner appeared in the later chat as `Save ps-live-b as a Project?`, **Save as Project** created exactly one Project with `primary_path` `/home/tony/ps-live-b` and showed “Saved as a Project.”, and the folder name came from the POSIX basename.
- **Windows native:** not run live; the test machine had Hermes only in WSL2. `C:\Users\…` path handling (including `AppData`, shared profiles and malformed paths) is covered by the unit tests only.

The 1.1.1 gateway's `session.list` proved to be live-scope only on both (see Known limitations).

![Offer above the composer](docs/live-offer.png)

![Saved, with the draft kept and the new Project in the sidebar](docs/live-saved.png)

![Offer in Hermes Desktop on Linux/WSL2](docs/live-offer-linux.png)

![Saved in Hermes Desktop on Linux/WSL2](docs/live-saved-linux.png)

## Development

No dependencies. From the repository root:

```sh
node --test tests/plugin.test.mjs
node --check desktop/plugin.js
hermes plugins validate --require-sdk .
```

The suite uses `node:module` `registerHooks` (Node 22.15+/24+): 37 tests pass on Node 26.12.0. Tests load the real `desktop/plugin.js` against an SDK stub (atoms call listeners with `(value, oldValue)`, as nanostores does) and a React stub that — like React — only re-renders a mounted view when the store notifies. They cover the macOS, Linux and Windows path allowlists, every local/profile/gateway/owner/session/idle gate, malformed evidence, dismissal persistence and storage failures, exact bounded reads and payload, double clicks, stale clicks, route and folder changes, read-back mismatches, definite-failure retry, uncertain saves, other-chat activity, unmount/remount during a save, listener cleanup and turns that start during a save. 62 selected mutations (guards, macOS/Linux/Windows path rules and shipped behaviours disabled or inverted one at a time) are caught by the suite.

MIT licensed; see [LICENSE](LICENSE).
# Ultron and Nimbus for OpenCode 2.5.1

Ultron is an OpenCode plugin with an animated face, agent attention and inspection,
measured context and quota status, and keyboard-driven detail panels. Nimbus
surfaces local Git/check evidence and optional read-only Gerrit/Bitbucket review data.
See [compatibility](COMPATIBILITY.md).

## Install from a source checkout

From the cloned repository root, install the pinned dependencies and run the
installer:

```sh
bun install --frozen-lockfile --ignore-scripts
./install-ultron.sh --dry-run
./install-ultron.sh
```

The installer links this combined server/TUI plugin into OpenCode's global
plugin directory; the source is loaded directly from this checkout. No extra
plugin entry in `opencode.json(c)` or `cli.json` is needed. Use `/reload` after
installing or updating. `--update` checks or creates the owned link;
`--uninstall` removes only that link and leaves the checkout and stored view
state in place.

This repo is distributed from GitHub, not npm (`private: true`). It has no
`LICENSE` file; public visibility does not grant permission to reuse the code.
An explicit license is needed before accepting outside contributions or granting
reuse rights.

The optional [agent and command templates](examples/) are separate from the
plugin. Select the templates you want and place them in the project's
`.opencode/agents/` and `.opencode/commands/`. The templates inherit your model
selection; review their permissions in the context of your project.

## Keys and modes

Ctrl+P opens the host palette; search for **Ultron**. Session slash commands:

| Command | Opens or does |
|---|---|
| `/ultron-dashboard` | Dashboard and keyboard routes to details |
| `/ultron` | Agent timeline; Enter opens the host child view |
| `/ultron-model` | Selected and last-requested IDs, observed cache and cost |
| `/ultron-workspace` | Repository picker, Git/worktree details, file churn and check evidence |
| `/ultron-reviews`, `/ultron-track` | Review evidence, manual selection |
| `/ultron-alerts`, `/ultron-status` | Pending requests/blockers, redacted plain status |
| `/ultron-view` | Sprite, motion, density, palette, glyph, footer and notification preferences |
| `/ultron-refresh`, `/ultron-help` | Request a rate-limited refresh, keyboard and state legend |

The Dashboard panel also includes **View presets**: Auto, Focus (compact with
detail sections hidden), and Full, plus a jump-to-next-blocked-session action.
On wider sidebars, telemetry adds a context
health bar (green below 50%, yellow from 50% to under 75%, red from 75%),
provider limits with remaining-capacity bars (tightest window first),
time-to-first-token and turn duration. Model details include session/tool
rollups and frequently touched files. Agent rows include observed per-session
spend and generated tokens when available; Workspace reports each scanned
worktree's ahead/behind divergence from the current HEAD.

Inside an Ultron panel, Up/Down, Home/End and Page Up/Down navigate; Right opens
details, Left collapses them, and Page Up/Down scrolls the expanded body. Escape
closes the panel. `f` toggles host panel/fullscreen presentation where supported;
`r` requests a refresh. Enter on a child opens OpenCode's child viewer. In 2.5.1
the host may hide inactive child sessions by default: Ctrl+A in that viewer
shows inactive children, Escape returns to the originating composer, and
reopening the timeline remembers the selected row.

Between the top telemetry module and the lower Workspace module, `AGENTS`
shows `active/total` and a bounded tree using each child session's actual
agent type (for example `worker`, `scout`, `reviewer`, `planner` or `general`).
Running branches, their ancestors and the latest failed/stopped child stay in
the foreground; other completed agents collapse into a background count.
`/ultron` opens the full timeline.

The sidebar is clickable (hover underlines a row; a click is a left
press+release on the same row):

| Click | Opens / does |
|---|---|
| Face, title or status | Dashboard panel |
| Alerts row | Alerts panel (pending host inputs first) |
| MODEL / CACHE / LIMITS / HIT / TREND | Model details |
| AGENTS summary or background count | Agent timeline |
| A tree row (`worker`, `scout`, …) | That child session in the host viewer |
| Workspace heading / REPO / GIT / LOCAL / TREES | Workspace panel at that entry |
| INDEX / WORK / source-footer / top-five file rows | Workspace panel for full details and file diffs |
| REVIEWS heading or a review card | Reviews panel at that review |
| Hint row | Alerts/Dashboard, or return to origin when in a child |

Panel entries are clickable too: hover selects, click activates the same
action as Enter. Every clickable action also has the keyboard/palette route
listed above.

In roomy compact/full layouts, Workspace shows source-footer coverage and the
five files with the most observed staged/unstaged churn inline. Select a file
only to open its details or diff.

The detailed face stays in the sidebar when it has at least 32 content cells
and 14 usable rows. In short layouts the face remains above attention, agent,
limit and context status; lower-priority details stay in the Workspace and
Reviews panels. The centred ONLINE/THINKING status has a bouncing `0` track
directly below it, for example:

```text
   THINKING
  (····0····)
```

Thinking eyes blink red; waiting eyes blink yellow; host-reported compaction
turns them blue. Motion `off` holds a steady state color. Theme defaults to
`auto`, so Ultron follows the host theme live; choose `charcoal` or `gruvbox` in
`/ultron-view` only for a fixed palette. The sidebar's usable height is
conservatively estimated from terminal height; the detail panel measures its own
scroll viewport. On small terminals OpenCode may hide the sidebar; use the
palette. Motion settings: subtle by default, full, or off.
`ULTRON_REDUCED_MOTION=1` forces static rendering for the TUI without changing
saved preferences. `NO_COLOR` or the mono preference removes plugin colors;
ASCII mode uses plain punctuation/graphs instead of the illustrated face.
Host-supplied UI and file names can still be Unicode.
Context and provider-limit bars use Ultron's fixed green/amber/red status colors
rather than inheriting OpenCode theme accents; monochrome mode still suppresses
color.

## Where the numbers come from

- Served model identity is unavailable. The plugin does not inspect response
  bodies or guess identity from aliases. The host owns Context and MCP.
- Spend uses the OpenCode session ledger plus coverage from completed messages.
  Team spend is a partial subtotal if any observed family's ledger is unavailable.
  Cache uses per-message prompt/cache figures from the host context-usage
  endpoint. Turn grouping is chronological; partial or stale history is marked in
  Model Details. Cache age is historical and makes no claim about the next request.
- Context health uses the host's measured context window, not a prompt-size
  estimate. Output speed and TTFT use assistant message timing/token metadata;
  they are unavailable when the host has not supplied those measurements.
  Tool history and hot files cover the bounded synchronized message history.
- LIMITS shows provider-reported quota windows when available. Bars represent
  remaining allowance: green above 50%, yellow from 25–50%, red below 25%.
  Reset countdowns appear only for windows with 50% or less remaining; the
  details panel includes every available window and its exact reset time. Session
  spend remains in Model Details. Codex limits are
  requested from the local Codex CLI app-server (the plugin does not read or
  persist its OAuth tokens); OpenCode Go/Console limits come from OpenCode's
  usage-limits API. These are account/workspace allowances, not a count of
  Ultron's own requests. OpenCode's anonymous/free network allowance has no
  live percentage endpoint; NanoGPT is not queried until configured.
- Local checks use observed recognized shell commands and actual exit status;
  previous or unbound worktree results are marked stale. Scans do not run checks.
  Git uses bounded local reads, so upstream counts reflect the stored tracking ref.
  Worktree inventory can include paths the host has not authorized Nimbus to scan.
  Churn is separated into staged and unstaged additions/deletions; binary and
  untracked line totals are unknown. Footer coverage and observed tool edits are
  reports, not authorship or repository policy assertions.

## Optional review providers

To opt in, set `ULTRON_REVIEW_PROVIDERS` to `gerrit`, `bitbucket`, or `gerrit,bitbucket`
in the OpenCode **server** environment. The optional settings are:

| Provider | Server environment |
|---|---|
| Gerrit | `GERRIT_BASE_URL` (HTTPS origin), `GERRIT_USER`, `GERRIT_HTTP_PASSWORD` |
| Bitbucket Data Center | `BITBUCKET_HOST` (HTTPS origin), `BITBUCKET_TOKEN` |

Set `ULTRON_LOCAL_ONLY=1` to force zero review HTTP requests. Use a server
credential injection mechanism; don't save credentials in the dotfiles. Reviews
query only configured origins, reject redirects, and use finite paging and polling
budgets. Bitbucket approval without a current reviewed-commit field remains
unknown. After reconfiguring an origin, explicitly track the review again.
Notifications are opt-in, silent by default and controlled by the host. Review
actions are evidence and suggested next steps; the plugin sends no review writes.

## Developer checks

Bun 1.3.12 was used for local test and build verification. From the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run build
```

Tests use disposable Git repositories and injected, offline review responses.
OpenTUI fixture frames run with the `browser` condition to select Solid's reactive
runtime. The public repository does not include machine-specific terminal captures.

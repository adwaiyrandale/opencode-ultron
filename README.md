# Ultron

**See what needs you, what your agents are doing, and which limit is closest—without leaving OpenCode.**

Ultron is an OpenCode plugin for agent attention, session inspection, context and
provider limits. **Nimbus** adds local Git, check, and optional read-only review
evidence. The sidebar keeps the important signals close; panels provide the
details when you need them.

> Targets **OpenCode 2.5.1**. See [compatibility and data boundaries](COMPATIBILITY.md).

## What you get

- **A persistent Ultron face** with stateful eyes: red while thinking, yellow
  while an agent awaits your input, blue during host-reported compaction.
- **Attention first:** the oldest observed permission or question shows its
  agent, type, age when known, and how many requests remain. Opening it takes
  you to OpenCode's native prompt.
- **An agent inspector:** filter by `Needs input`, `Active`, or `All`; search
  launches; preview observed activity; open the native child session.
- **Measured context and provider limits:** unavailable readings stay
  unavailable, stale readings are labeled, and the closest quota is prioritized.
- **Nimbus evidence in the sidebar:** source-footer coverage and the five
  files with the most observed staged/unstaged churn are visible inline in
  roomy layouts. Open a file only when you want its details or Git diff.
- **Keyboard-first routes** to alerts, agents, model details, Workspace, and
  reviews.

The compact sidebar stays focused on attention, agents, limits, and context.
Roomier layouts show more Workspace evidence. The Context Radar lives in the
expanded Agents panel; it uses measured readings and marks missing or stale data.

## Install from GitHub

Clone the repository and install the pinned dependencies:

```sh
git clone https://github.com/adwaiyrandale/opencode-ultron.git
cd opencode-ultron
bun install --frozen-lockfile --ignore-scripts
./install-ultron.sh --dry-run
./install-ultron.sh
```

The installer creates a global OpenCode plugin-directory link to this checkout.
It refuses to replace a different existing plugin path. Reload OpenCode after
installing or updating:

```text
/reload
```

To update, pull the repository and rerun `./install-ultron.sh --update`. To
remove the plugin link without deleting the checkout or stored preferences, run
`./install-ultron.sh --uninstall`.

The optional [agent and command templates](examples/) are separate from the
plugin. Copy only the templates you want into your project's
`.opencode/agents/` and `.opencode/commands/`, then review their permissions.

## Use it

Open the OpenCode command palette with **Ctrl+P** and search for Ultron, or use
these session commands:

| Command | Purpose |
|---|---|
| `/ultron-dashboard` | Dashboard and detail routes |
| `/ultron` | Agent inspector and timeline |
| `/ultron-alerts` | Pending host requests and blockers |
| `/ultron-model` | Model identity, performance and observed spend |
| `/ultron-limits` | Provider allowance, freshness and reset countdowns |
| `/ultron-context` | Measured context window and observed compactions |
| `/ultron-cache` | Latest completed request's cache reads, writes and measurement age |
| `/ultron-workspace` | Git changes, checks, file evidence and diffs |
| `/ultron-reviews` | Review evidence |
| `/ultron-track` | Track a configured review |
| `/ultron-view` | Density, motion, colors, glyph, and sidebar preferences |
| `/ultron-refresh` | Request a rate-limited refresh |
| `/ultron-help` | Keys and state legend |
| `/ultron-return` | Return from a child session to its origin |

### Agent inspector keys

| Key | Action |
|---|---|
| `↑` / `↓` | Move through agents |
| `s` | Cycle `All` → `Needs input` → `Active` |
| `/` | Search agent name or session ID |
| `Tab` | Focus the preview when the layout has two panes |
| `c` | Toggle the Context Radar |
| `v` | Open observed-edit evidence in Workspace |
| `Enter` | Open the selected child in OpenCode |
| `Esc` | Close the panel |

Inside other panels, `Right` expands details, `Left` collapses them, and
Page Up/Down scrolls. The host command palette remains available as an
alternative to sidebar clicks.

In metric panels, `m` opens Model, `l` Limits, `c` Context, and `k` Cache.
Sidebar Limits and Context rows open their corresponding details directly.
Short layouts combine limits and context into one row: click it for Limits,
then press `c` for Context.

Cache reuse is measured per completed assistant request, not inferred from elapsed
time or aggregated turns. Missing usage stays unavailable, and stale or partial
history is labeled. Request age is time since request start; snapshot age is time
since the host usage was fetched. Neither is a cache-expiry countdown: expiry and
warm/cold state remain unknown unless a reliable source becomes available.

### Agent deployment

Ultron observes host child sessions; it does not automatically launch agents or
choose their models. Use OpenCode's delegation tools or a separate orchestrator
such as Nexus for deployment. A useful policy is to keep small changes local,
delegate bounded investigations or tests selectively, and parallelize complex
work only when subtasks have independent file ownership. Add review for
high-risk changes rather than launching a full team for every request.

## Signals and their limits

| Signal | Meaning |
|---|---|
| Red eyes | Agent thinking; also the idle eye color |
| Yellow eyes | A permission or question needs your response |
| Blue eyes | OpenCode reported that context compaction started |
| Context percentage | Host-measured context window, not an estimate |
| Quota bar | Provider-reported remaining allowance |
| File churn | Local staged/unstaged Git changes; not authorship |
| Check status | An observed recognized shell command and its exit status |
| Review status | Read-only data from explicitly configured Gerrit/Bitbucket origins |

Thinking and waiting states are labeled in text as well as color. Missing
measurements are shown as unavailable, not as zero. Stale values are marked;
high context usage is never used to infer compaction.

Context colors: green below 50% used, yellow from 50% to under 75%, red at 75%
or above. Quota colors refer to **remaining** allowance: green above 50%, yellow
from 25% through 50%, red below 25%. Reset countdowns appear only when 50% or
less remains.

### Data and privacy

- Nimbus reads Git locally and read-only. Staged and unstaged changes remain
  separate. Untracked and binary line counts are unknown.
- Workspace detection follows the current session directory, including nested
  repository folders. A manual repository choice applies to that session's
  current workspace; moving the session restores automatic detection. While
  session data loads, Nimbus uses the TUI location when available.
- An observed tool edit is evidence that an edit event occurred; it does not
  prove who authored the current working-tree change.
- Check results can become stale after the repository changes. Nimbus does not
  run checks for you.
- Codex limits are read from the local Codex CLI app-server. They may belong to
  a different account than OpenCode's. OpenCode limits are used where its API
  reports them; unsupported quotas remain unavailable.
- Gerrit and Bitbucket Data Center are opt-in. Ultron sends review requests
  only to configured origins, uses server-side credentials, and performs no
  review writes. Never put credentials in this repository.
- Ultron does not inspect response bodies to infer which model served a reply.

For optional provider setup and the full measurement notes, see
[compatibility and data boundaries](COMPATIBILITY.md).

### Optional review providers

Set `ULTRON_REVIEW_PROVIDERS` in the OpenCode **server** environment to
`gerrit`, `bitbucket`, or `gerrit,bitbucket`.

| Provider | Environment variables |
|---|---|
| Gerrit | `GERRIT_BASE_URL` (HTTPS origin), `GERRIT_USER`, `GERRIT_HTTP_PASSWORD` |
| Bitbucket Data Center | `BITBUCKET_HOST` (HTTPS origin), `BITBUCKET_TOKEN` |

Use `ULTRON_LOCAL_ONLY=1` to disable review HTTP requests. Use your server's
credential-injection mechanism; do not save secrets in project files.

## Accessibility and appearance

- Motion can be `subtle`, `full`, or `off`; `ULTRON_REDUCED_MOTION=1` forces
  static TUI animation without changing saved preferences.
- Monochrome mode keeps state labels and indicators readable without relying on
  color. ASCII mode replaces the illustrated face and Unicode graph glyphs.
- Set `NO_COLOR` or choose monochrome in `/ultron-view` to suppress Ultron's
  colors. Context and quota tones otherwise use fixed status colors across
  themes.
- On small terminals OpenCode may hide the sidebar. Use Ctrl+P or the slash
  commands to reach the same panels.

## Develop and test

Requires Bun. From the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run build
```

Tests use disposable Git repositories, offline review fixtures, and terminal
render fixtures. The build output is written to the ignored `dist/` directory.

## License

This repository currently has **no `LICENSE` file**. It is public for inspection
and installation, but public visibility does not grant permission to reuse,
modify, or redistribute the code. A license must be chosen before accepting
outside contributions or granting reuse rights.

# Compatibility and data boundaries

## OpenCode

This release targets **OpenCode 2.5.1**. It uses OpenCode's plugin lifecycle,
sidebar and session-panel slots, keymap/palette commands, session events, and
plugin RPC. Other OpenCode versions are not claimed compatible until the
typecheck, automated tests, and keyboard navigation are verified against them.

## Observations

- Context usage is shown only when OpenCode reports a measured window. Missing
  measurements stay unavailable; high usage is not treated as a compaction event.
- Compaction color is driven by host compaction events. Permissions and questions
  are answered by OpenCode's native prompt, not by Ultron.
- Git reads are local, bounded, and read-only. Staged and unstaged changes are
  kept distinct. An observed agent edit is not a claim that the current Git
  change was authored by that agent.
- Check and review state can become stale. Stale observations are labeled rather
  than presented as current.
- Gerrit and Bitbucket Data Center reads are optional, read-only, and restricted
  to configured origins. Credentials belong in the OpenCode server environment,
  not in project files.

## Verification

From the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run build
```

The test suite includes disposable Git repositories, offline provider fixtures,
terminal render fixtures, and the child-session return-route contract. Live
OpenCode UI checks are still needed after a host-version upgrade.

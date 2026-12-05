# Keeping T4 in sync with upstream T3 Code

T4 is a fork of `pingdotgg/t3code`. Upstream owns the server, protocols, providers,
clients, security fixes, and release infrastructure; T4 adds company/teammate
features. T4 only receives upstream work when it is merged explicitly, so sync is
a recurring operation, not a one-time port.

## Cadence

Merge upstream `main` at least once a month, and before shipping a T4 build to
machines. A long gap makes conflicts harder: upstream rewrites user-facing strings
and shared clients, and T4's own rebrand touches the same lines.

## Workflow

1. Run `./scripts/sync-upstream.sh` from this checkout. It fetches upstream,
   creates a worktree at `../t4-sync` on a dated branch from upstream `main`, and
   merges the T4 branch into it.
2. Resolve conflicts, then stage them and run `git rerere` in the sync worktree.
   `rerere` is enabled repo-wide by the script; recording a resolution once means
   the same conflict resolves itself on the next sync.
3. Run `vp run check:changed` and the focused migration tests from the sync
   worktree. Confirm the client/server protocol version still matches across web,
   desktop, and mobile.
4. Commit the merge into the T4 branch. Tag the commit and build every machine
   from that tag with `scripts/migrate-to-t4.sh`.

## Conflict rules

- **Shared code**: take the upstream side for branding, user-facing strings, and
  framework refactors. T4's in-code rebrand is the largest recurring conflict;
  keep T4 naming in T4-only UI and in assets, not in shared strings.
- **T4 modules**: keep the T4 side for `companyBrain/`, `companyChannels/`,
  `muse/`, `connectors/`, `agentBridge/`, and the settings/toolkit registration
  points that expose them.
- **Migrations**: upstream owns ids up to its head. Give T4-only migrations ids
  above that head and update the import plus entry in
  `apps/server/src/persistence/Migrations.ts`. Never reuse an upstream id: the
  migrator refuses a database whose migration name differs at a known id.
- **Events and contracts**: when upstream adds event types, add them to the
  contracts and projection switches in the same commit. Do not rely on skipping
  unknown event types except as a temporary bridge for an old database.

## Reducing future conflicts

The fork currently modifies hundreds of shared files, mostly for branding. Move
T4-only code into dedicated modules with a small number of registration points,
and generate branding at build time instead of committing string rewrites. Each
sync then touches a handful of files instead of hundreds.

## Install scripts

`scripts/migrate-to-t4.sh` / `.ps1` expect migration head 130 (MuseBridge on top
of upstream's 129). Build every machine from the same forward-port commit so
heads match; a database newer than 130 must sync upstream first.

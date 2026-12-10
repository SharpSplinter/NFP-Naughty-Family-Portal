# Multi-faction tenant-isolation audit

**Audit baseline:** production `main` at `b6d14d77cb00101c806e26b416c45675500ad6f1`  
**Reviewed:** 2026-12-09  
**Production D1 migration ledger:** `0045_tornstats_battle_stats.sql` (read-only verification)  
**Disposition:** the organization registry and per-faction credentials are in place, but the legacy data plane is not yet uniformly tenant-aware. Do not treat organization registration alone as proof that every legacy faction feature is ready for a new tenant.

## Existing isolation foundations

- `organizations`, `organization_factions`, `organization_members`, and `organization_credentials` are present in migration `0043_organization_faction_registry.sql`.
- `organization_factions.faction_id` is a primary key, so a faction can be attached to only one organization. Active primary-faction uniqueness is enforced by a partial unique index.
- Torn and TornStats credentials are scoped by `organization_id + faction_id + provider`; ciphertext and IV are stored rather than plaintext credentials.
- Faction performance, weekly report, TornStats, ranked-war, roster, membership-interval, and company-rank snapshot tables carry `faction_id`. The globally unique faction ID is the natural tenant key for those records; a second `organization_id` column is not required if every read and write validates the active faction-to-organization registration.
- Member company data, private-live snapshots, gym-training history, Halloween logs, and Christmas Town logs are keyed by member identity and are intentionally member-owned. They must not be copied into an organization-wide pool or exposed merely because the member belongs to a faction.
- The authenticated player row stores the member's current `faction_id`. Torn membership is singular at a point in time; sister-faction organization membership and organization administrator roles remain distinct concepts.

## Additional P1 implementation in the follow-up branch

The follow-up branch extends tenant isolation for the company-directory module:

- The director-directory sync now accepts an explicit faction ID for its roster cache, completion state, and ranking snapshot.
- The `/api/faction/directors` and `/api/faction/compare` endpoints derive scope from the authenticated member's current faction and require an active organization registration.
- Directory refresh uses that faction's encrypted organization Torn credential; the legacy Worker service key remains a fallback only for faction 8317.
- Director history now carries faction lineage. Migration `0046_faction_director_tenant_lineage.sql` backfills only rows whose player/company relationship is still proven by the existing directory cache. Ambiguous history remains unassigned instead of being guessed.
- Weekly star-count history now uses a composite `faction_id + week_key + star_rating` key. The legacy rows are safely attributed to faction 8317 because the old collector sourced them exclusively from that faction's directory cache.
- The membership revalidation sweep now considers all active organization factions. When a member leaves a non-legacy tenant, cleanup removes only that tenant's Private Live credential/snapshots and directory cache row; it preserves the member's portal session, login key, company history, training history, and personal event logs. Existing Naughty Souls departure behavior remains unchanged.
- Added regression coverage for tenant-scoped directory queries, migration lineage, the route gate, and non-destructive departure cleanup.

This enables the directory/compare module for registered tenants only. It does **not** yet remove the global tenant feature gate for the remaining faction modules.

## Confirmed issue fixed in this branch

### Daily snapshot cache readiness was hard-coded to faction 8317

`src/worker/daily-read-cache.ts` fingerprinted cached query results with their bound parameters, which kept cached result rows separate, but its readiness probe used a literal `faction_id = '8317'`. The readiness memo/KV key was shared across factions. A completed Naughty Souls capture could therefore mark another faction's daily snapshot query as ready before that other faction's own lock-in was complete.

The branch changes the readiness probe to bind the requesting faction ID and includes that ID in both the isolate-local readiness key and the shared KV readiness key. Queries without a valid bound faction ID fail closed and bypass the cache. Regression coverage verifies that a second faction cannot inherit the first faction's readiness marker.

## Tenant-aware faction modules verified in the follow-up branch

The following shared faction modules now derive their tenant from the authenticated session, require an active organization/faction registration, and scope their data queries by that faction ID:

- `/api/faction/activity`
- `/api/faction/weekly-history`
- `/api/faction/weekly-rankings`
- `/api/faction/weekly-battle-stats`
- `/api/faction/rw-rankings`
- `/api/faction/performance`
- `/api/faction/stats`
- `/api/faction/directors`
- `/api/faction/compare`

The performance, personal-stat, gym-energy, faction-wide-stat, TornStats, weekly-boundary, battle-stat, and weekly-report scheduler paths now enumerate active registered factions. Credential loading is faction-specific; TornStats inheritance is limited to an Alliance sister faction whose active primary faction has a valid donor credential. The legacy Worker service-key fallbacks remain restricted to faction 8317.

The queue consumers for these faction performance and TornStats runs load the credential using the run's persisted faction ID. For non-legacy factions, the credential lookup itself requires the faction and organization to remain active, so a removed/suspended faction cannot continue using a stale encrypted organization credential.

The tenant feature gate still blocks any shared faction endpoint not explicitly listed as migrated. This is intentional; do not expand the allowlist merely because an organization exists.

## Remaining confirmed legacy-only execution paths

The remaining single-faction assumptions are concentrated in legacy administration/recovery and seasonal aggregate acceptance:

- **Halloween historical collection and live event snapshots:** member-owned Halloween log and attack-metrics queue workers verify the member's Torn faction and require that faction to be an active registered organization faction before every continuation. The scheduled live-snapshot producer now enumerates all active registered factions; each queued snapshot re-verifies the member's current faction before collection. The live leaderboard remains scoped to the viewer's current faction and applies each member's private-data visibility preference. Historical records remain member-owned. Real-account consent and cross-tenant acceptance are still required before treating shared Halloween views as production-ready for additional organizations.
- **Christmas Town historical collection:** historical-key connection and each queue continuation now require current membership in an active registered organization faction. Christmas Town records remain member-owned and are not converted into organization-shared records.
- **Gym-training historical collection:** historical-key connection and each queue continuation now require current membership in an active registered organization faction. Gym history remains member-owned and is never exposed to organization administrators by this change.
- **Scheduled company-directory refresh:** the follow-up branch now replaces the legacy single-faction cron call with daily and weekly iteration over active registered organization factions. Each refresh loads that faction's encrypted Torn credential (with the legacy service-key fallback restricted to faction 8317), and weekly queue continuations revalidate and retain faction scope.
- **Legacy dashboard member list and admin recovery diagnostics:** `/api/dashboard-members` and selected admin-only weekly-boundary recovery/diagnostic operations retain Naughty Souls-specific predicates. Keep these behind their existing global-admin/tenant gates until they are deliberately redesigned for organization administrators.
- **Private Live:** member-owned connection and snapshot APIs now require an active organization faction and scope reads/writes by the signed-in member and current faction. The data remains owner-controlled; broader visibility is governed by the member's central sharing preference. Do not make Private Live records ordinary organization data.
- **Service-key permission audit:** the Worker service-key owner check remains a legacy production-owner check for faction 8317. It is not a generic onboarding test and must not be broadened to accept arbitrary tenant credentials.

The following schema/semantic exceptions still require explicit treatment:

- `faction_director_snapshots` legacy identity is `player_id + company_id + snapshot_day`. Migration 0046 adds faction lineage and only attributes old rows where the previous cache proves the relationship; ambiguous history remains unassigned. A director changing factions must not relabel old observations.
- `faction_star_weekly_counts` legacy identity had only `week_key + star_rating`. Migration 0046 creates faction-scoped replacement history and attributes legacy rows only to faction 8317, the sole source of the old collector.
- `faction_member_private_live_snapshots` has player and faction IDs, but the record remains member-private and must be authorized by the owner's visibility preferences, not exposed as ordinary faction data.

## Remaining migration and route audit

The P1 directory lineage and scheduled-refresh work is implemented on this branch:

- Migration 0046 adds faction lineage to director history and replaces the unscoped weekly star-count key with a faction-scoped key. Historical director rows are attributed only when the existing cache proves the player/company/faction relationship; ambiguous rows remain unassigned.
- Daily and weekly scheduled company-directory refreshes enumerate active registered organization factions. Each faction uses its own validated organization Torn credential, except the explicitly retained legacy service-key fallback for faction 8317.
- Weekly queue payloads persist the faction ID. Every continuation and retry revalidates active organization registration, reloads that faction's credential, and scopes directory sync, completion state, ranking snapshots, and weekly star counts to that faction.
- A removed or suspended faction cannot continue a queued directory refresh. Its historical directory records are retained.

The following boundaries remain intentionally incomplete and must stay gated:

1. **Shared seasonal aggregates.** Halloween event snapshots and historical member logs, Christmas Town logs, and gym-training history remain member-owned. The current changes validate current registered-faction membership for collection, but do not authorize organization-wide aggregation. Consent-filtered shared seasonal views, producer/consumer eligibility, retention, and cross-tenant isolation still need an end-to-end review before any faction aggregate is enabled.
2. **Legacy administration and diagnostics.** `/api/dashboard-members` and selected admin-only weekly-boundary recovery/diagnostic operations retain Naughty Souls-specific predicates. Keep these behind the existing global-admin/tenant gates until deliberately redesigned.
3. **Two-organization integration fixtures.** Existing regression coverage verifies tenant-scoped SQL/route contracts and faction-carrying scheduled continuations. A D1-backed fixture covering two organizations, an active sister faction, a removed faction, and a member changing factions is still required before declaring the full multi-faction data plane complete.
4. **Real-account acceptance.** Dyhr's first production admin sign-in, non-admin denial, faction-permission admin behavior, Private Live consent, seasonal consent, TornStats source/fallback, API budget, mobile accessibility, and retry/write-budget checks require consenting real accounts and remain unchecked in `docs/PRODUCTION-ACCEPTANCE-CHECKLIST.md`.
5. **Production release controls.** Migration 0046 has not been applied to production. Backup rehearsal, migration replay against the latest production backup, D1/Queue quota checks, Queue binding reconciliation, and production Worker/Pages release gates remain required.

## Acceptance criteria

- No organization can read another organization's faction reports, rankings, company directory, activity, or shared event aggregates.
- A faction ID cannot be claimed by two organizations; removed/suspended faction credentials stop working while historical data remains retained.
- A member's company, Private Live, training, Halloween, and Christmas Town records remain member-owned and respect their independent consent settings.
- Scheduled faction-directory jobs carry and revalidate the faction ID through every continuation and retry, use that faction's credential, and scope all directory state and snapshots.
- Cache readiness and cache entries are independently scoped by faction; incomplete data for one faction cannot unlock another faction's cache.
- All new tenant paths pass tests with at least two organizations and no live production data is modified during test setup.
- Shared seasonal aggregates remain disabled for additional organizations until their consent and tenant-isolation acceptance is complete.

## Safe migration and release sequence

1. Finish the two-organization D1-backed isolation fixture and remaining shared seasonal aggregate review.
2. Complete the real-account checklist with sanitized pass/fail evidence only.
3. Verify migration 0046 and the complete migration chain against the latest encrypted production backup; do not run migrations against production during rehearsal.
4. Reconcile configured Queue bindings and verify D1/Queue usage headroom before any production writes.
5. Merge only after all code-only checks and required reviews are clean. Keep production D1 migration, Worker deployment, Queue reconciliation, and Pages deployment behind their explicit release gates.
6. Retain the rollback path and member-owned historical records through the audited release window.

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

The remaining single-faction assumptions are concentrated in member event-history eligibility/aggregation and older scheduled directory automation:

- **Halloween historical collection and live event snapshots:** member-owned Halloween log and attack-metrics queue workers now verify the member's Torn faction and require that faction to be an active registered organization faction before every continuation. Live Halloween snapshots use the same active-faction check. Historical records remain keyed to the member and are not made organization-visible by this change. The live seasonal producer and multi-tenant aggregate UI still require an end-to-end real-account acceptance pass before enabling faction-shared Halloween views for additional organizations.
- **Christmas Town historical collection:** historical-key connection and each queue continuation now require current membership in an active registered organization faction. Christmas Town records remain member-owned and are not converted into organization-shared records.
- **Gym-training historical collection:** historical-key connection and each queue continuation now require current membership in an active registered organization faction. Gym history remains member-owned and is never exposed to organization administrators by this change.
- **Scheduled company-directory refresh:** the older cron path still uses the legacy service-key directory refresh and is not yet fully scheduled per registered faction. The authenticated `/api/faction/directors` refresh is faction-scoped and uses the registered faction credential.
- **Legacy dashboard member list and admin recovery diagnostics:** `/api/dashboard-members` and selected admin-only weekly-boundary recovery/diagnostic operations retain Naughty Souls-specific predicates. Keep these behind their existing global-admin/tenant gates until they are deliberately redesigned for organization administrators.
- **Private Live:** member-owned connection and snapshot APIs now require an active organization faction and scope reads/writes by the signed-in member and current faction. The data remains owner-controlled; broader visibility is governed by the member's central sharing preference. Do not make Private Live records ordinary organization data.
- **Service-key permission audit:** the Worker service-key owner check remains a legacy production-owner check for faction 8317. It is not a generic onboarding test and must not be broadened to accept arbitrary tenant credentials.

The following schema/semantic exceptions still require explicit treatment:

- `faction_director_snapshots` legacy identity is `player_id + company_id + snapshot_day`. Migration 0046 adds faction lineage and only attributes old rows where the previous cache proves the relationship; ambiguous history remains unassigned. A director changing factions must not relabel old observations.
- `faction_star_weekly_counts` legacy identity had only `week_key + star_rating`. Migration 0046 creates faction-scoped replacement history and attributes legacy rows only to faction 8317, the sole source of the old collector.
- `faction_member_private_live_snapshots` has player and faction IDs, but the record remains member-private and must be authorized by the owner's visibility preferences, not exposed as ordinary faction data.

## Remaining migration and route audit

The following items remain gated until each legacy route and scheduled path is traced end-to-end. Existing historical rows must remain intact; no production backfill or schema mutation is included in this audit change.

1. **Legacy director/company directory history.** `faction_director_snapshots` is keyed by `player_id + company_id + snapshot_day` and has no explicit faction ID. Establish whether each read is constrained through the currently verified roster and member ownership; if the same director changes faction, old observations must not be attributed to the new faction. Prefer a lineage-preserving association/backfill over destructive rewrites.
2. **Weekly star distribution.** `faction_star_weekly_counts` is keyed by `week_key + star_rating`, without a faction ID. Confirm whether it is a global benchmark or a faction-only aggregate. If global, rename/document its semantics and keep it out of tenant-scoped endpoints; if faction-specific, introduce a faction-keyed replacement and preserve the legacy table as historical evidence.
3. **Faction membership and shared roster routes.** Trace every query using `players.faction_id`, `faction_member_cache`, and membership intervals. Request parameters must never select an arbitrary tenant. The authenticated session's verified faction and active `organization_factions` registration must determine scope.
4. **Shared event archives.** Halloween and Christmas Town source logs are member-keyed. Verify every leaderboard/aggregate route applies the explicit sharing/consent policy and current-faction boundary before aggregation. Do not bulk-migrate personal event logs into organization scope.
5. **Scheduled jobs and Queue messages.** Every queued faction job must carry a faction ID, validate that the faction is still active in its organization before each continuation, and use that faction's own credential (or the explicitly configured same-alliance TornStats Donor Key inheritance). A removed/suspended faction must stop collecting without deleting retained history.
6. **Service-key and acceptance workflows.** Separate Naughty Souls-only legacy smoke tests from generic multi-faction validation. Any workflow that asserts the service-key owner must be faction 8317 must be explicitly labelled as a legacy production-owner check, not used as the acceptance contract for newly registered factions.
7. **Cache and request-budget isolation.** Include faction/organization scope in readiness, deduplication, throttling, and idempotency keys wherever the underlying work is tenant-scoped. Keep member-private throttles keyed by player ID and preserve existing D1/Queue write budgets.

## Safe migration sequence

1. Complete a route/query inventory for each table above, including Worker route, SQL, session-derived scope, consent check, scheduled producer, Queue consumer, and retention behavior.
2. Add read-only fixtures containing at least two organizations, one primary and one sister faction, a removed faction, and members who change faction. Assert that each faction sees only its own shared records and that member-private records remain private.
3. Add new tenant-aware tables or columns alongside legacy tables. Backfill only where source lineage can be proven; leave ambiguous rows quarantined/legacy rather than guessing ownership.
4. Dual-read or shadow-compare the new scoped path against the legacy path for the original faction. Record counts and mismatches without increasing high-volume writes.
5. Enable new tenants only after all affected routes, jobs, caches, and admin diagnostics pass the two-tenant isolation suite.
6. Retain legacy tables and source rows through an audited rollback window. Any production D1 migration or deployment requires the existing explicit release approvals.

## Acceptance criteria

- No organization can read another organization's faction reports, rankings, company directory, activity, or shared event aggregates.
- A faction ID cannot be claimed by two organizations; removed/suspended faction credentials stop working while historical data remains retained.
- A member's company, private-live, training, Halloween, and Christmas Town records remain member-owned and respect their independent consent settings.
- Faction jobs revalidate current organization membership and credentials before continuing.
- Cache readiness and cache entries are independently scoped by faction; incomplete data for one faction cannot unlock another faction's cache.
- All new tenant paths pass tests with at least two organizations and no live production data is modified during test setup.

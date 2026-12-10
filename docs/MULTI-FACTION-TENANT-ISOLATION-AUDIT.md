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

## Confirmed legacy single-faction execution paths

The production Worker still contains a broad legacy Naughty Souls execution path. This is not a claim that every route leaks data; it means the new organization registry is not yet the routing authority for all features.

- The scheduled membership revalidation sweep selects candidates using the original faction constant. A newly registered faction is not covered by that legacy sweep.
- The legacy faction performance scheduler, faction-stat scheduler, weekly boundary/report finalizer, and parts of the faction company-directory refresh build run keys or SQL predicates using the original faction constant.
- The directory refresh path writes `faction_member_cache` rows and `faction_directory_sync_state` using literal faction ID `8317`; the corresponding director ranking and star-count readers also select that faction explicitly.
- Faction Dashboard routes for activity, weekly reports, ranked wars, director rankings, and related comparisons contain Naughty Souls-only session gates and/or bind the original faction ID directly.
- Private Live routes explicitly restrict use and snapshot lookup to Naughty Souls. This may be a deliberate rollout policy, but it is not yet a tenant-generic feature.
- Halloween shared/faction views and several event aggregation paths use the original faction constant. Member-owned event logs remain keyed by player ID, but aggregate visibility still requires route-level consent and faction scoping.
- The legacy TornStats Worker secret and the shared service-key fallback are deliberately limited to the original faction. Other factions must use their own organization credential or an explicitly configured same-alliance TornStats Donor Key; the fallback must not be broadened globally.
- The service-key permission audit workflow also checks that the service-key owner is in faction 8317. Keep this as a clearly labelled legacy production-owner check, not as a universal onboarding test.

The following schema exceptions need semantic confirmation before a migration is designed:

- `faction_director_snapshots` has `player_id + company_id + snapshot_day` identity and no faction ID. Reads currently need to prove ownership through the authenticated/current roster and historical lineage; moving a player between factions must not relabel old snapshots.
- `faction_star_weekly_counts` has only `week_key + star_rating` and no faction ID. Determine whether it represents a global reference distribution or a single-faction aggregate. Do not assign it to an organization until its source semantics are confirmed.
- `faction_member_private_live_snapshots` has both player and faction IDs, but the record remains member-private and must be authorized by the owner’s visibility preferences, not exposed as ordinary faction data.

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

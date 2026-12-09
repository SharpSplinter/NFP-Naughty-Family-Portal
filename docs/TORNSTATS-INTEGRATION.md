# TornStats faction battle-stat integration

## Scope

The faction weekly rankings use TornStats as the source for the two battle-stat CORE metrics:

- **Battle Stats Gained** — ending total battle stats minus the first valid weekly baseline.
- **% Battle Stat Change** — weekly battle-stat gain divided by the baseline total, multiplied by 100.

The total is the sum of strength, defense, speed, and dexterity when TornStats does not return an explicit total. These metrics are independent of the 18 public Torn personal-stat counters and gym-energy snapshots.

## Endpoints

The Worker uses the TornStats v2 API:

- \`GET /api/v2/{key}/spy/faction/{faction_id}\` once per collection run to obtain the faction roster and its fixed personal-stat sample.
- \`GET /api/v2/{key}/spy/user/{user_id}\` only for members whose faction response does not contain a usable fresh battle-stat spy.

TornStats documents the spy age in \`compare.spy.difference\` (for example, \`18 hours ago\`). It documents the personal-stat sample time in \`compare.timestamp\` and \`personalstats.timestamp\`. The timestamps are intentionally treated as separate sources: the compare timestamp is not substituted for the spy timestamp.

Official API documentation: https://www.tornstats.com/api

## Freshness and fallback policy

- Personal-stat values from TornStats are fresh for one hour.
- Battle-stat spies are fresh for 24 hours. A stale or undated spy is retained for diagnostics but excluded from weekly battle-stat rankings.
- Personal-stat freshness is evaluated per field, not only against one shared timestamp.
- \`spy/user\` only returns personal-stat fields enabled in the API-key owner's TornStats profile comparison settings. Missing fields are unknown, never zero.
- If either required war-activity field (Xanax Taken or Refills) is missing or its source timestamp is stale/unknown, the Worker requests \`GET /v2/user/{id}/personalstats?cat=popular\` from Torn for that member only.
- The direct Torn fallback fills the required fields and records its own fetch time/source. It does not rewrite a stale TornStats timestamp.
- The Worker does **not** call the TornStats settings endpoint and does not change the API-key owner's comparison preferences.

The public Torn fallback cannot refresh a battle-stat spy. If a spy is stale, the battle-stat value remains unranked until a newer TornStats spy exists.

## Collection and storage

- Collections are scheduled on the same four-hour UTC cadence as faction public personal-stat collection.
- A bulk faction lookup is followed by targeted user lookups in resumable batches of five.
- Requests are paced at least 800 ms apart to stay below TornStats' documented 100 requests/minute limit.
- One JSON snapshot row stores all member results and field-level source timestamps per run. The queue updates the active checkpoint after each page rather than writing a row per member or per metric.
- Completed snapshot rows are immutable. Historical reports calculate battle-stat metrics from the completed source snapshots; older finalized weekly report rows are not rewritten.
- A repeated cached spy timestamp does not count as a new ending sample. Two distinct fresh spy timestamps are required before a weekly gain is ranked.

## Runtime credentials and alliance sharing

TornStats Donor Keys are configured in the Portal Administration workspace under **Organization → API Connections**. Each faction can have its own Donor Key. The Worker encrypts the key with the portal's `KEY_ENCRYPTION_SECRET` and stores ciphertext, IV, a four-character hint, validation state, and audit metadata in D1. The plaintext key is never returned to the browser or written to logs.

For an organization whose type is **Alliance**, a sister faction without its own TornStats credential automatically inherits the organization's primary faction Donor Key. This inheritance is limited to active sister factions in that same alliance; it is never used for standalone factions or across organizations. Collection requests the sister faction's own `/spy/faction/{faction_id}` endpoint using the inherited key. TornStats must have the Main Faction and Sister Faction relationship configured and grant that key access to the sister faction. If TornStats does not return that faction's roster, the collection fails visibly rather than recording an empty or successful snapshot. A sister faction may instead save its own Donor Key.

The legacy `TORNSTATS_API_KEY` Worker secret is retained only as a backwards-compatibility fallback for the original Naughty Souls faction (8317). It is not required when that faction's Donor Key is configured in the Portal, and it is never used as a global key for other factions. The optional `TORNSTATS_API_BASE_URL` and `TORNSTATS_API_FIXTURE` bindings are for controlled test environments only.

Apply migrations `0042_tornstats_battlestats.sql` through `0045_tornstats_battle_stats.sql` before enabling the current Worker code. Production migration and deployment remain separate approval gates.

## Data-quality states

Missing values remain \`null\`. The API/UI distinguishes:

- \`waiting_for_baseline\` — no valid battle-stat sample yet.
- \`waiting_for_update\` — only one distinct fresh spy timestamp exists.
- \`stale\` — one or both endpoint samples are older than the freshness limit.
- \`partial\` — values exist but a usable source timestamp is unavailable.
- \`anomaly\` — the ending total is lower than the baseline.
- \`complete\` — both source timestamps are distinct and fresh.

The weekly summary reports fresh Battle Stats coverage separately from the existing public-counter completeness count.

## Verification

The backend test suite covers faction and user response parsing, comparison-setting omissions, stale timestamp fallback, field-level Torn fallback provenance, rate-limit-safe API errors, weekly gain/percentage calculations, and duplicate/stale spy suppression. A live TornStats check requires a valid per-faction credential saved through the Administration Portal and is intentionally not attempted by source-only CI.

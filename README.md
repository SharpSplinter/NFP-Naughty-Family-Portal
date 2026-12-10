# Naughty Family Portal

A React + Vite multi-tenant portal for Torn faction and alliance workspaces. The portal brings company operations, faction intelligence, seasonal workspaces, training tools, account privacy controls, and role-protected administration together under one authenticated member session.

## Workspaces

- `/` — member portal
- `/company` — existing company operations dashboard
- `/halloween` — current-year and historical Halloween intelligence
- `/faction` — weekly rankings and history, faction totals, live member status, recent faction activity, director directory, company income history, and weekly star distribution
- `/settings` — personal API connections and account settings
- `/admin` — administrator workspace

All workspaces use the same authenticated member session and a member-owned Torn API key for identity and personal data. Sign-in verifies the key owner and the member's current faction membership against the registered organization. Faction and alliance integrations use separately managed, encrypted per-faction credentials; organization roles do not grant access to member-private company, training, Halloween, or Christmas Town records.

## Faction performance roadmap

The product specification, verified API contract, data model, and historical implementation evidence are maintained in [docs/FACTION-PERFORMANCE-DASHBOARD-PLAN.md](docs/FACTION-PERFORMANCE-DASHBOARD-PLAN.md). The deployed platform includes scheduled faction roster, public-stat, gym-energy and TornStats collection; Sunday 00:00 UTC weekly reporting; immutable completed-week reports; faction company rankings; Cyberdeck leaderboards; Ranked War hit matrices; public member status; a bounded activity feed; and audited weekly-boundary recovery. Additional registered factions remain gated where legacy data paths have not yet been migrated to complete organization isolation; see [the multi-faction tenant-isolation audit](docs/MULTI-FACTION-TENANT-ISOLATION-AUDIT.md). Member-owned company keys and private seasonal/training records remain separate from faction credentials and faction sharing.

## Discord bot installation

The Discord bot's four account commands are globally registered for user-installed applications and the bot's DM. See [the Discord user-install setup](docs/DISCORD-BOT-USER-INSTALL.md) for the one-time Developer Portal setting and user install link.

## Local development

- Install Node.js 20 or later.
- Run `npm ci`.
- Run `npm run dev` to start the frontend.
- Run `npm run typecheck` to check TypeScript.
- Run `npm test` to run backend regression tests.
- Run `npm run build` to create the production static site in `dist/`.

## Cloudflare Pages

The live portal is the `naughtyfamily` Pages project at `https://naughtyfamily.pages.dev`, deployed from `main` and backed by the production API Worker at `https://naughtyfamily-api.kboone801.workers.dev`.

- Build command: `npm run build`
- Build output directory: `dist/`
- Root directory: repository root
- Production build variable: `VITE_API_BASE_URL=https://naughtyfamily-api.kboone801.workers.dev`
- Production branch: `main`
- Production and preview deployments: manual only

The Cloudflare account is maintained as a production-only dashboard stack. Acceptance/staging Workers, Pages projects, D1 databases, Queues and their test-only supporting resources have been retired. The unused legacy Pages projects were also removed; `naughtyfamily.pages.dev` is the sole dashboard portal.

## Account security and Torn API

Members create one primary portal key on their own Torn account. The recommended Custom API key builder link is shown on sign-in. The primary key's Torn owner ID is checked against the authenticated session. Company profile/employee/stock reads use that primary key by default, with optional encrypted secondary company keys scoped to the company ID returned by Torn. A secondary company key does not have to belong to the portal member's Torn player ID: it must successfully return a company profile, and the resulting company ID is saved under the authenticated portal account. Secondary keys do not replace the primary login credential or grant director permissions. Company-refresh acceptance on staging passed for primary and secondary Custom API keys. Private bars/cooldowns, optional detailed networth and Halloween summaries/logs continue to use the primary portal credential. The member separately opts into faction sharing of private bars/cooldowns and separately opts into detailed networth or historical Halloween log collection. The key is AES-GCM encrypted at rest and is never shared. Only the latest private live snapshot is retained; the owner may refresh it manually or disable its sharing, which deletes the current private snapshot. Replacing or deleting the portal key invalidates private-live/Halloween opt-in metadata and removes company-key records tied to that primary credential, while retaining company records and already-contributed Halloween archive history. Optional secondary company keys remain separate and can be removed individually in Account Settings. A shared 30-second server-side throttle applies to private-live connect and refresh attempts. The production Worker secret `TORN_API_KEY_SERVICE` is the service-owned key for shared Torn data. It is preferred for global-company directory/ranking requests and is used for service-only Halloween market/history operations; `TORN_API_KEY_CUSTOM` remains a fallback for public global rankings, and `TORN_FACTION_API_KEY` remains dedicated to scheduled public faction collection. None of these service secrets is a substitute for a member's own key. Halloween exchange estimates use the public Torn v2 `market -> itemmarket` selection with `TORN_API_KEY_SERVICE`, never a member's personal key. Its average price and Torn `cache_timestamp` are cached by item ID in D1 and displayed with the snapshot time. The estimate is gross reward value only; it does not subtract treats spent or transaction fees.

 Christmas Town has a separate opt-in personal archive: the member explicitly enables unrestricted User → Log access, and collected seasonal logs are visible only to that member. Christmas Town history is collected in bounded December 1–31 windows for each season overlapping the selected date range. Disconnecting the feature cancels future collection but retains already collected records; rotating or removing the portal key invalidates its collection permission, and confirmed faction departure purges the personal archive. The faction-wide Halloween archive is shared with authenticated Naughty Souls members. Missing collection coverage must remain distinguishable from a true zero. Removing a saved credential must not silently erase event records already contributed to the shared archive. Each member records the Trick or Treat start time they selected in Torn: any 15-minute slot from 10:00 through 16:00 TCT (UTC). Their personal collection and live-snapshot window starts on October 25 at that time and ends on November 1 at the same TCT clock time. Members can correct the saved slot until collection or snapshot capture begins; afterward it is locked to protect the integrity of contributed data. Historical collection jobs retain the exact personal start/end timestamps they were created with.

Membership is rechecked during authenticated requests and by a bounded scheduled sweep for inactive accounts. Both paths atomically claim a per-member five-minute check window so overlapping requests and cron runs do not duplicate Torn calls. Verification state distinguishes an in-flight check, a genuine Torn outage, and a confirmed departure whose cleanup is pending. Only a genuine outage can use the short grace tied to the last successful verification (at most 15 minutes); a confirmed departure remains fail-closed until cleanup succeeds, even if Torn becomes unavailable during a retry. The same full departure cleanup is used whether a member is discovered by an authenticated request, the scheduled sweep, or either Halloween collector. Cleanup revokes administrator access first, then invalidates all sessions, removes the saved faction login key and Halloween contribution data, clears the stale faction-directory entry, and removes company-sharing relationships. Torn outages, rate limits, and key-validation failures are not treated as proof that someone has left.

Never submit another player's key, Torn password, session token, or other authentication material. API keys must only be used for data the member is authorized to access.

## Backend and deployment

Production is hosted on Cloudflare Pages at [naughtyfamily.pages.dev](https://naughtyfamily.pages.dev) and backed by the [naughtyfamily-api Worker](https://naughtyfamily-api.kboone801.workers.dev). The production branch is `main`. This is a production-only Cloudflare stack: routine staging/preview builds and retired acceptance resources are not part of the release workflow.

Production releases are performed through the repository's protected GitHub Actions workflows. Worker and Pages releases have separate approval gates. D1 migrations, Queue reconciliation, Worker deployment, and Pages publication must be reviewed and explicitly authorized when a release requires them. Do not use a routine frontend-only change as authorization to run migrations or alter production bindings.

The production D1 migration ledger was verified on 2026-12-09 and currently ends at `0045_tornstats_battle_stats.sql`. The live ledger, not this documentation, remains the authoritative source for migration state.

See [the production cutover review](docs/PRODUCTION-CUTOVER-REVIEW.md) for the current deployment record and historical backup, migration, rollback, and acceptance evidence.
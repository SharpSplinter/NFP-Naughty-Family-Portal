# Organization and faction administration

## Tenant model

The portal now separates global platform administration from faction/alliance administration.

- An **organization** is either a single-faction workspace or an alliance workspace.
- Every organization has one primary faction and may add one or more sister factions.
- A faction ID can belong to only one organization at a time.
- Each faction gets independent Torn and TornStats integration credential slots.
- Organization membership and roles are separate from the global \`administrators\` registry.

Migration \`0043_organization_faction_registry.sql\` creates the organization, faction, organization-role, and credential tables. It seeds the original Naughty Souls faction (8317) under \`org-8317\`, with the existing primary platform owner retained as that organization's owner. It does not replace existing player records, member keys, snapshots, or reports.

## First-use initialization

A member signs in with their own Torn API key, completes the existing portal privacy acknowledgement, then opens Administration.

For an unregistered faction, the organization setup page asks for an organization name and whether it is a faction workspace or alliance. The server revalidates the saved member key and verifies the Torn user is listed in the current faction with a Leader, Co-leader, or designated Admin position before creating the organization and owner role.

The browser cannot create the organization by supplying a faction ID alone. Faction identity and role are checked server-side against Torn.

## Adding sister factions

An organization owner/admin supplies the target faction ID and a Torn API key belonging to a Leader, Co-leader, or designated Admin of that target faction.

The server verifies:
1. The key owner's Torn profile.
2. Their current faction matches the target faction ID.
3. The target faction member list includes that player.
4. The player's faction position has leader/admin authority.
5. The faction is not already registered to another organization.

On success, the sister faction is linked to the organization and its verified leader is added as an organization admin. The submitted Torn key is encrypted and saved as that faction's Torn integration credential.

A faction already linked to another organization cannot be claimed. Removing a sister faction soft-disables its credentials and retains its historical collection data.

## Server-side integration credentials

The Administration Portal provides a faction selector and separate provider slots for:

- **Torn API** — shared faction collection, validation, and targeted public personal-stat fallback. The key owner must be a verified faction Leader/Co-leader/Admin.
- **TornStats API** — bulk \`spy/faction\` and targeted \`spy/user\` queries. The key is validated by successfully retrieving and parsing the selected faction's spy roster.

The API key is sent directly to the Worker endpoint over HTTPS. The Worker encrypts it with the existing \`KEY_ENCRYPTION_SECRET\` AES-GCM mechanism and stores only ciphertext, IV, a four-character display hint, validation state, timestamps, and creator metadata in D1. Credential reads return metadata only; they never select ciphertext/IV or return the plaintext key. Keys are not emitted in audit records or logs.

Credentials are scoped by `organization_id + faction_id + provider`. Replacing or disabling one faction's key does not modify the credentials for sister factions or member-owned login keys.

For an organization explicitly configured as an **Alliance**, an active sister faction without its own TornStats credential may inherit the primary faction's TornStats Donor Key. The Worker uses that key against the sister faction's own TornStats faction-spy endpoint. This works only when the Main Faction/Sister Faction relationship is also configured in TornStats and the Donor Key can access the sister faction. The Worker validates that the requested faction roster is returned; inaccessible factions fail collection instead of producing empty snapshots. A sister faction can always use its own separately configured Donor Key. Standalone faction workspaces and unrelated organizations never inherit credentials.

The original Naughty Souls Worker environment bindings remain a backwards-compatibility fallback for faction 8317 only. Newly configured factions use the encrypted portal credentials. The legacy `TORNSTATS_API_KEY` is not a required global secret when the Naughty Souls Donor Key is saved in the Portal. Operators may migrate the existing 8317 integration keys into the Administration Portal and then remove the legacy Worker secrets in a separate reviewed deployment.

## Role boundaries

- **Global platform administrator:** existing global member management, data governance, history/backups, maintenance, operations, weekly-boundary recovery, and append-only audit log.
- **Organization owner:** manage linked factions, provider credentials, and organization admins; ownership cannot be revoked using the admin-revocation endpoint.
- **Organization admin:** manage linked factions and provider credentials, and grant/revoke other admins. Only an owner or global platform admin can revoke an organization admin.
- **Verified faction Leader/Co-leader/Admin/Staff:** may download the active faction/alliance export in CSV or JSON. Export eligibility uses an active membership interval with a faction-position observation no older than 48 hours. This export permission does not grant organization management, credential access, or admin-role changes.
- **Faction member:** use their authorized personal portal features; cannot link factions or alter shared integrations.

Organization roles do not grant global platform access. The existing global \`administrators\` table and primary SharpSplinter account remain separate.

## Collection behavior and current feature availability

TornStats collection is scheduled for each active faction with its own valid credential or an eligible inherited Main Faction Donor Key from the same configured alliance. Collections use a faction-specific snapshot key and the existing resumable five-member queue batches. A faction's Torn API credential is used for targeted personal-stat fallback where configured.

The current Battle Stats CORE snapshots are tenant-scoped by faction. The legacy Naughty Souls 18-counter public-stat collection, finalized weekly-report history, faction-company rankings, Halloween/Christmas Town archives, and member gym-training history have not all been migrated to organization scope yet:

- The Administration Portal marks those legacy/shared features as such rather than claiming that empty records mean a successful collection.
- Non-8317 tenants are deliberately blocked from legacy faction routes that still use hard-coded Naughty Souls identifiers. This prevents one faction from viewing another faction's data while the remaining modules are migrated.
- Member-owned company, event, and training information remains attached to the individual Torn player, not shared automatically just because factions are in the same alliance.

## Admin Panel alignment

The global Administration Portal retains its existing tabs: Overview, Members, Private Live, Data & Consent, Global Administrators, Operations, History & Backups, Global Settings, Weekly Boundaries, and Audit Log. It adds **Organizations & APIs**, which embeds the same tenant administration workspace used by faction/alliance admins.

The organization workspace has Overview, Factions & Sisters, API Connections, Admins & Roles, Portal Features, and Export Data sections. Feature readiness is explicitly scoped and distinguishes faction-owned integrations from member-owned personal modules. Owners and organization admins can export the entire active organization; verified faction leaders/admins/staff receive an export-only view and cannot manage organization settings.

### Faction/alliance CSV and JSON export

`GET /api/organization/export?format=json|csv` creates an audited download for every active faction linked to the current organization. The server derives the allowed organization from the signed-in member's current faction and verifies the role; the browser cannot choose arbitrary faction IDs. The export includes membership intervals, the latest 180 roster/activity captures, all retained finalized weekly reports and member rankings, faction-visible company directory summaries, the latest 365 reporting days of director/company rank snapshots, faction-wide stats and their latest 365 captures, weekly star distributions, the latest 180 personal-stat and gym-energy observations per member, the latest 52 normalized battle-stat boundaries per member, Ranked War cache, current public live-member status, collection state, and weekly-boundary provenance.

CSV is UTF-8 with a BOM and includes sortable common fields plus a `detailsJson` column to preserve full row detail. JSON is a versioned structured archive. Export audit records include format, scope, faction IDs, and dataset counts.

Exports deliberately omit Torn/TornStats keys, encrypted credentials, sessions, private-live bars/cooldowns/networth, raw member personal-stat spy payloads, member-owned company profiles/employee/stock histories, and member-private Halloween, Christmas Town, and gym-training event histories. High-volume snapshot tables are bounded as stated above; the JSON `historyNotes` identifies those bounds. Removed or suspended factions are not included.

## Deployment gates

1. Apply migration \`0043_organization_faction_registry.sql\` after \`0042_tornstats_battlestats.sql\`.
2. Deploy the updated Worker and Pages application together.
3. Verify the original Naughty Souls seed, the first-use organization flow, a test sister-faction link, and credential metadata redaction.
4. Revalidate the Torn/TornStats integrations with controlled keys and verify a queued faction-specific snapshot.
5. Only after the per-faction credentials are verified, remove the legacy \`TORN_API_KEY_SERVICE\` / \`TORNSTATS_API_KEY\` environment bindings if no remaining legacy feature needs them.

No production resources, secrets, migrations, or deployments are changed by this feature branch.

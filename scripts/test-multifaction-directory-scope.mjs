import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../src/worker/index.ts", import.meta.url), "utf8");
const migration = await readFile(new URL("../migrations/auth/0046_faction_director_tenant_lineage.sql", import.meta.url), "utf8");

const syncStart = worker.indexOf("async function syncFactionDirectorDirectory(");
const syncEnd = worker.indexOf("async function captureWeeklyFactionStarCounts", syncStart);
assert.ok(syncStart >= 0 && syncEnd > syncStart, "faction directory sync function must exist");
const sync = worker.slice(syncStart, syncEnd);
assert.match(sync, /factionId = NAUGHTY_SOULS_FACTION_ID/);
assert.doesNotMatch(sync, /'8317'|"8317"/, "directory writes and reads must use the selected faction parameter");
assert.match(sync, /WHERE faction_id = \?/);
assert.match(sync, /\.bind\(factionId\)/);
assert.match(sync, /persistCompleteFactionRankingSnapshot\(db, factionId\)/);

const starStart = worker.indexOf("async function captureWeeklyFactionStarCounts");
const starEnd = worker.indexOf("async function getLatestGlobalStarIncomeBufferSnapshot", starStart);
const stars = worker.slice(starStart, starEnd);
assert.match(stars, /WHERE faction_id = \?/);
assert.match(stars, /DELETE FROM faction_star_weekly_counts WHERE faction_id = \? AND week_key = \?/);
assert.match(stars, /INSERT INTO faction_star_weekly_counts \(faction_id, week_key, star_rating, company_count, captured_at\)/);
assert.match(stars, /getWeeklyFactionStarCounts\(env: WorkerEnv, factionId = NAUGHTY_SOULS_FACTION_ID\)/);

const directoryRouteStart = worker.indexOf('if (url.pathname === "/api/faction/directors"');
const compareRouteStart = worker.indexOf('if (url.pathname === "/api/faction/compare"', directoryRouteStart);
const backupRouteStart = worker.indexOf('if (url.pathname === "/api/me/data-backup"', compareRouteStart);
assert.ok(directoryRouteStart >= 0 && compareRouteStart > directoryRouteStart && backupRouteStart > compareRouteStart);
const directoryRoutes = worker.slice(directoryRouteStart, backupRouteStart);
assert.match(directoryRoutes, /isActiveOrganizationFaction\(env, factionId\)/);
assert.match(directoryRoutes, /loadOrganizationCredential\(env, factionId, "torn"\)/);
assert.match(directoryRoutes, /faction_id = \?/);
assert.match(directoryRoutes, /faction_director_snapshots WHERE player_id = \? AND company_id = \? AND faction_id = \?/);
assert.doesNotMatch(directoryRoutes, /faction_id = '8317'/);

const gateStart = worker.indexOf("// Only explicitly migrated faction modules may bypass the tenant gate.");
const gateEnd = worker.indexOf("// The portal consent gate already performed full session/authz validation.", gateStart);
const gate = worker.slice(gateStart, gateEnd);
assert.match(gate, /tenantScopedFactionPaths/);
for (const path of [
  "/api/faction/activity",
  "/api/faction/weekly-history",
  "/api/faction/weekly-rankings",
  "/api/faction/rw-rankings",
  "/api/faction/weekly-battle-stats",
  "/api/faction/performance",
  "/api/faction/stats",
  "/api/faction/directors",
  "/api/faction/compare",
]) assert.ok(gate.includes(path), `${path} must be explicitly allowlisted only after tenant scoping`);
assert.doesNotMatch(gate, /\/api\/dashboard-members|\/api\/admin\/faction\/weekly-boundaries/);

for (const path of [
  "/api/faction/activity",
  "/api/faction/weekly-history",
  "/api/faction/weekly-rankings",
  "/api/faction/rw-rankings",
  "/api/faction/weekly-battle-stats",
  "/api/faction/performance",
  "/api/faction/stats",
  "/api/faction/directors",
  "/api/faction/compare",
]) {
  const routeStart = worker.indexOf(`if (url.pathname === "${path}"`);
  assert.ok(routeStart >= 0, `${path} handler must exist`);
  const routeEnd = worker.indexOf('if (url.pathname === "/api/', routeStart + 1);
  const route = worker.slice(routeStart, routeEnd < 0 ? worker.length : routeEnd);
  assert.match(route, /authenticate\(request, env\)/, `${path} must authenticate its member`);
  assert.match(route, /const factionId = String\(session\.faction_id \?\? ""\)/, `${path} must derive faction scope from the session`);
  assert.match(route, /isActiveOrganizationFaction\(env, factionId\)/, `${path} must reject inactive or unregistered factions`);
  assert.match(route, /\.bind\([^)]*factionId/, `${path} queries must bind the authenticated faction ID`);
}

const cleanupStart = worker.indexOf("async function cleanupDepartedOrganizationFactionAccess");
const cleanupEnd = worker.indexOf("async function applyConfirmedFactionDeparture", cleanupStart);
const cleanup = worker.slice(cleanupStart, cleanupEnd);
assert.match(cleanup, /DELETE FROM faction_member_private_live_snapshots WHERE player_id = \? AND faction_id = \?/);
assert.match(cleanup, /DELETE FROM member_private_live_keys WHERE player_id = \? AND faction_id = \?/);
assert.doesNotMatch(cleanup, /DELETE FROM (sessions|api_keys|company_snapshots|gym_training_event_logs|halloween_event_logs)/);

assert.match(worker, /p\.faction_id IN \(SELECT f\.faction_id FROM organization_factions/);
assert.match(worker, /candidate\.factionId === NAUGHTY_SOULS_FACTION_ID/);

assert.match(migration, /ALTER TABLE faction_director_snapshots ADD COLUMN faction_id TEXT/);
assert.match(migration, /AND cache\.is_director = 1/);
assert.match(migration, /PRIMARY KEY \(faction_id, week_key, star_rating\)/);
assert.match(migration, /SELECT '8317', week_key, star_rating, company_count, captured_at/);
console.log("Multi-faction directory isolation tests passed.");

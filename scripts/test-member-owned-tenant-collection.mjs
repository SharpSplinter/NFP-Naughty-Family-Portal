import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../src/worker/index.ts", import.meta.url), "utf8");

for (const [name, table, startMarker, endMarker] of [
  ["Halloween logs", "halloween_collection_jobs", "async function runHalloweenLogCollectionPage", "async function sendChristmasTownCollectionJob"],
  ["Halloween attack metrics", "halloween_attack_metrics_jobs", "async function runHalloweenAttackMetricsPage", "async function runHalloweenLogCollectionPage"],
  ["Christmas Town", "christmas_town_collection_jobs", "async function runChristmasTownLogCollectionPage", "async function sendGymTrainingCollectionJob"],
  ["Gym training", "gym_training_collection_jobs", "async function runGymTrainingCollectionPage", "async function captureHalloweenLiveSnapshot"],
]) {
  const start = worker.indexOf(startMarker);
  const end = worker.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${name} worker must exist`);
  const source = worker.slice(start, end);
  assert.match(source, /verifyFactionMembershipWithKey\(apiKey\)/, `${name} must verify current membership using the member key`);
  assert.match(source, /isActiveOrganizationFaction\(env, factionId\)/, `${name} must accept only active registered organization factions`);
  assert.match(source, new RegExp(`UPDATE ${table} SET status = 'failed'`), `${name} must stop jobs outside active registered factions`);
  assert.doesNotMatch(source, /factionId !== NAUGHTY_SOULS_FACTION_ID/, `${name} must not be restricted to the legacy faction`);
}

const liveStart = worker.indexOf("async function captureHalloweenLiveSnapshot");
const liveEnd = worker.indexOf("async function ", liveStart + 20);
const live = worker.slice(liveStart, liveEnd);
assert.match(live, /isActiveOrganizationFaction\(env, factionId\)/, "live Halloween snapshots must validate an active registered faction");

for (const route of ["/api/me/christmas-town/key", "/api/me/gym-training/key"]) {
  const routeStart = worker.indexOf(`url.pathname === "${route}"`);
  assert.ok(routeStart >= 0, `${route} must exist`);
  const routeEnd = worker.indexOf('if (url.pathname === "/api/', routeStart + 1);
  const source = worker.slice(routeStart, routeEnd < 0 ? worker.length : routeEnd);
  assert.match(source, /isActiveOrganizationFaction\(env, factionId\)/, `${route} must validate active organization membership`);
}

console.log("Member-owned seasonal and gym collection tenant checks passed.");

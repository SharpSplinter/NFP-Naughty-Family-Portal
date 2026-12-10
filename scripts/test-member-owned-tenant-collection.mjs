import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../src/worker/index.ts", import.meta.url), "utf8");

for (const [name, table, startMarker, endMarker] of [
  ["Halloween logs", "halloween_collection_jobs", "async function runHalloweenLogCollectionPage", "async function sendChristmasTownCollectionJob"],
  ["Halloween attack metrics", "halloween_attack_metrics_jobs", "async function runHalloweenAttackMetricsPage", "async function runHalloweenLogCollectionPage"],
  ["Christmas Town", "christmas_town_collection_jobs", "async function runChristmasTownLogCollectionPage", "async function sendGymTrainingCollectionJob"],
  ["Gym training", "gym_training_collection_jobs", "async function runGymTrainingCollectionPage", "async function runHalloweenLiveSnapshot"],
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

const schedulerStart = worker.indexOf("async function enqueueScheduledHalloweenSnapshots");
const schedulerEnd = worker.indexOf("async function markAdminFactionDirectoryRefreshFailed", schedulerStart);
const scheduler = worker.slice(schedulerStart, schedulerEnd);
assert.match(scheduler, /loadActiveOrganizationFactionIds\(env\)/, "Halloween live producer must enumerate active registered factions");
assert.match(scheduler, /p\.faction_id IN \(\$\{factionPlaceholders\}\)/, "Halloween live producer must bind all active faction IDs");
assert.match(scheduler, /\.bind\(scheduledTime, \.\.\.factionIds\)/, "Halloween live producer must bind its faction scope");
assert.doesNotMatch(scheduler, /NAUGHTY_SOULS_FACTION_ID/, "Halloween live producer must not remain hard-coded to faction 8317");

const liveStart = worker.indexOf("async function runHalloweenLiveSnapshot");
const liveEnd = worker.indexOf("async function ", liveStart + 20);
const live = worker.slice(liveStart, liveEnd);
assert.match(live, /isActiveOrganizationFaction\(env, factionId\)/, "live Halloween snapshots must validate an active registered faction");

for (const route of ["/api/me/christmas-town/key", "/api/me/gym-training/key"]) {
  const routeStart = worker.indexOf(`url.pathname === "${route}" && request.method === "POST"`);
  assert.ok(routeStart >= 0, `${route} POST handler must exist`);
  const routeEnd = worker.indexOf('if (url.pathname === "/api/', routeStart + 1);
  const source = worker.slice(routeStart, routeEnd < 0 ? worker.length : routeEnd);
  assert.match(source, /isActiveOrganizationFaction\(env, factionId\)/, `${route} must validate active organization membership before saving the key`);
}

// Scheduled directory refreshes must enumerate active tenants, persist faction scope,
// and carry the same faction ID through every queued continuation and retry.
assert.match(worker, /async function loadActiveOrganizationFactionIds/);
assert.match(worker, /Promise\.allSettled\(factionIds\.map\(async \(factionId\)/);
assert.match(worker, /startScheduledWeeklyFactionDirectoryRefresh\(env, startedAt, runId, factionId\)/);
assert.match(worker, /factionId,\s*automationRunId,/);
assert.match(worker, /loadFactionDirectoryApiKey\(env, payload\.factionId\)/);
assert.match(worker, /retryChunk, payload\.factionId/);
assert.ok(worker.includes(String.raw`!/^[1-9]\d*$/.test(payload.factionId)`), "queued faction IDs must be validated as decimal IDs");
assert.match(worker, /json_extract\(job_payload_json, '\$\.automationRunId'\)/, "weekly automation completion must wait for every faction queue job");
assert.match(worker, /Number\(pending\?\.count \?\? 0\) === 0/, "weekly automation run may finish only after no faction jobs remain");
assert.match(worker, /WHERE faction_id = \?\"\)\s*\.bind\(now, payload\.factionId\)/);

console.log("Member-owned seasonal and gym collection tenant checks passed.");

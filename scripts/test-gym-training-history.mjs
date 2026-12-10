import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseGymHistoryLog } from "../src/lib/gym-training/history.js";
import { estimateEnergyEquivalentGain } from "../src/lib/gym-training/gains.js";
import { createGymGainCalibrationSample, estimateLoggedGymGain, getGymGainCalibrationSummary } from "../src/lib/gym-training/calibration.js";
import { calculateDailyTrainingSupply, getWeeklyStockEnergyBonus } from "../src/lib/gym-training/supply.js";
import { buildIncrementalGymLogUrl, hasBattleStatsChangedSinceLatestGymLogs, parseTornUserBattleStats } from "../src/lib/gym-training/battle-stats-refresh.js";

const read = path => readFileSync(resolve(process.cwd(), path), "utf8");
const worker = read("src/worker/index.ts");
const migration = read("migrations/auth/0033_gym_training_history.sql");
const workspace = read("src/components/portal/workspaces.tsx");
const classifier = read("src/lib/gym-training/logs.ts");
const calculator = read("src/components/portal/training-calculator.tsx");

assert.ok(classifier.includes("const explicitGymTraining ="));

const userPerkMultiplier = 1.02 * 1.16 * 1.01 * 1.01;
const userTrainingEstimate = estimateEnergyEquivalentGain(
  "dexterity", 1091415897, 5025, 10, 7.3, userPerkMultiplier
);
assert.ok(userTrainingEstimate > 34000, "normalized 7.3 gym dots must be applied directly, not divided by ten twice");
assert.ok(Math.abs(userTrainingEstimate - 33777.88) / 33777.88 < 0.01,
  "the uncalibrated base formula should remain in the expected range");

const verifiedDexterityLog = {
  stat: "dexterity",
  energy: 250,
  gain: 843277.7935072186,
  statBefore: 1097253102.212,
  statAfter: 1098096380.0055072,
  happyUsed: 126,
  gym: 24,
  trains: 25,
};
const calibrationResult = createGymGainCalibrationSample({
  logId: "LWc4vybOfdDZc9f238UU",
  timestamp: 1794881946,
  log: verifiedDexterityLog,
  startingHappy: 4863,
  gymId: "24",
  dots: 7.3,
  modifier: userPerkMultiplier,
  energyPerTrain: 10,
});
assert.equal(calibrationResult.ok, true, "complete Torn log should create a player-specific calibration");
assert.ok(Math.abs(calibrationResult.sample.expectedGain - 850726.9585543062) < 0.01,
  "calibration should replay the logged session using its observed average happy loss");
assert.ok(Math.abs(calibrationResult.sample.correctionFactor - 0.9912437651) < 1e-9,
  "calibration factor should be derived from actual versus replayed Torn gain");
const projectedAtTypicalHappyLoss = estimateLoggedGymGain({
  statKey: "dexterity", stat: 1097253102.212, happy: 4863, trains: 25,
  energyPerTrain: 10, dots: 7.3, modifier: userPerkMultiplier, happyLossPerTrain: 5,
});
assert.ok(Math.abs(projectedAtTypicalHappyLoss * calibrationResult.sample.correctionFactor - verifiedDexterityLog.gain) < 6,
  "player calibration should bring the normal 50% happy-loss forecast within six stat points of the verified 25-train result");
const calibrationSummary = getGymGainCalibrationSummary([calibrationResult.sample], {
  gymId: "24", dots: 7.3, modifier: userPerkMultiplier,
});
assert.equal(calibrationSummary.sampleCount, 1);
assert.ok(Math.abs(calibrationSummary.factor - calibrationResult.sample.correctionFactor) < 1e-12);
assert.equal(getGymGainCalibrationSummary([calibrationResult.sample], {
  gymId: "24", dots: 7.3, modifier: 1.1965773,
}).sampleCount, 0, "a calibration must not leak across a changed perk multiplier");
const rejectedCalibration = createGymGainCalibrationSample({
  logId: "invalid-gym-log", timestamp: 1794881946, log: verifiedDexterityLog,
  startingHappy: 4863, gymId: "23", dots: 7.3, modifier: userPerkMultiplier, energyPerTrain: 10,
});
assert.equal(rejectedCalibration.ok, false, "calibration must reject a log from another gym");

const dailySupply = calculateDailyTrainingSupply({
  naturalEnergyPerDay: 0,
  xanaxPerDay: 1,
  fhcPerDay: 1,
  refillEnergyPerFhc: 150,
  cansPerDay: 2,
  energyPerCan: 20,
  refillsPerDay: 1,
  energyPerRefill: 150,
  mcsBlocks: 2,
});
assert.equal(dailySupply.naturalEnergy, 0, "daily supply must not depend on current Energy");
assert.equal(dailySupply.xanaxEnergy, 250);
assert.equal(dailySupply.fhcEnergy, 150);
assert.equal(dailySupply.canEnergy, 40);
assert.equal(dailySupply.pointRefillEnergy, 150);
assert.equal(dailySupply.baseEnergyPerDay, 590);
assert.equal(dailySupply.weeklyMcsEnergy, 200);
assert.ok(Math.abs(dailySupply.averageDailyEnergy - (590 + 200 / 7)) < 1e-10,
  "two MCS blocks must contribute 200E per week, averaged for daily comparisons");

const thirtyDayMcsEnergy = Array.from({ length: 30 }, (_, day) => getWeeklyStockEnergyBonus(day, 1)).reduce((sum, value) => sum + value, 0);
assert.equal(thirtyDayMcsEnergy, 400, "one MCS block pays four times in 30 days");
assert.equal(getWeeklyStockEnergyBonus(5, 2), 0, "MCS must not pay out before day seven");
assert.equal(getWeeklyStockEnergyBonus(6, 2), 200, "two MCS blocks pay 200E on day seven");
assert.equal(getWeeklyStockEnergyBonus(13, 3), 300, "three MCS blocks stack to 300E on day fourteen");
assert.equal(getWeeklyStockEnergyBonus(6, 0), 0, "MCS is excluded when no blocks are held");
assert.equal(getWeeklyStockEnergyBonus(-1, 1), 0, "invalid day indexes cannot create MCS energy");

assert.ok(calculator.includes('import { calculateDailyTrainingSupply, getWeeklyStockEnergyBonus } from "../../lib/gym-training/supply.js"'));
assert.ok(calculator.includes('testId="training-train-count"'));
assert.ok(calculator.includes('testId="training-gym-xanax-per-day"'));
assert.ok(calculator.includes('testId="training-gym-fhc-per-day"'));
assert.ok(calculator.includes('testId="training-gym-can-per-day"'));
assert.ok(calculator.includes('testId="training-gym-mcs"'));
assert.ok(calculator.includes('data-testid="training-gym-refill"'));
assert.ok(calculator.includes('testId="training-happy-mcs"'));
assert.ok(calculator.includes('data-testid="training-happy-refill"'));
assert.ok(calculator.includes('data-testid="training-projection-refill"'));
assert.ok(calculator.includes('testId="training-energy-mcs-blocks"'));
assert.ok(calculator.includes('data-testid="training-clear-config"'));
assert.ok(calculator.includes('testId: "training-tab-history"'));
assert.ok(calculator.includes('selectedStatLogRows.slice(0, 12)'));
assert.ok(calculator.includes('configSnapshotJson'));
assert.ok(calculator.includes('testId="training-projection-xanax-per-day"'));
assert.ok(calculator.includes('testId="training-projection-fhc-per-day"'));
assert.ok(calculator.includes('testId="training-projection-can-count"'));
assert.ok(calculator.includes('testId="training-projection-mcs"'));
assert.ok(calculator.includes('testId="training-happy-xanax-count"'));
assert.ok(calculator.includes('testId="training-happy-fhc-count"'));
assert.ok(calculator.includes("energy: clamp(gymTrainCount, 0, 20000) * gymTrainGym.energyCost"),
  "Gym Trains must forecast the exact user-entered count without depending on current Energy or Energy Supply");
assert.ok(calculator.includes("const happyJump = useMemo"));
assert.ok(calculator.includes("happyJumpStartingHappy") && calculator.includes("happyJumpXanaxCount"),
  "Happy Jump must calculate from its own projection state rather than Energy Supply state");
assert.ok(calculator.includes("const longTermProjection = useMemo"));
assert.ok(calculator.includes("getWeeklyStockEnergyBonus(day, projectionMcsBlocks)"),
  "Long-term Plan must add actual weekly MCS payouts to the day-by-day model");
assert.ok(classifier.includes("const gymCategory ="));
assert.ok(classifier.includes("const trainingSignal ="));
assert.ok(classifier.includes("return gymCategory && trainingSignal"));
assert.ok(calculator.includes('import { estimateEnergyEquivalentGain } from "../../lib/gym-training/gains.js"'));
assert.ok(calculator.includes('import { parseGymHistoryLog } from "../../lib/gym-training/history.js"'));
assert.ok(calculator.includes("details.statAfter"));

const parsedLog = parseGymHistoryLog({
  logId: "OTHKwCbOjctm4nFTQUmk",
  timestamp: 1794786328,
  title: "Gym train dexterity",
  record: {
    id: "OTHKwCbOjctm4nFTQUmk",
    timestamp: 1794786328,
    details: { id: 5303, title: "Gym train dexterity", category: "Gym" },
    data: {
      trains: 9,
      energy_used: 90,
      dexterity_before: "1091078227.1017",
      dexterity_after: 1091382128.5210853,
      dexterity_increased: 303901.4193850948,
      happy_used: 47,
      gym: 24
    },
    params: { color: "green", changed: 1591103100 }
  }
});
assert.deepEqual(parsedLog, {
  title: "Gym train dexterity",
  stat: "dexterity",
  energy: 90,
  gain: 303901.4193850948,
  statBefore: 1091078227.1017,
  statAfter: 1091382128.5210853,
  happyUsed: 47,
  gym: 24,
  trains: 9
});
assert.ok(calculator.includes("Before {fmt(details.statBefore, 2)}"));
assert.ok(worker.includes("const fetchGymCatalogue = async"));
assert.ok(worker.includes("const keys = [workerServiceTornApiKey(env), env.TORN_API_KEY_CUSTOM?.trim() || \"\"]"));
assert.ok(!worker.includes("const keys = [publicKey, env.TORN_API_KEY_CUSTOM?.trim() || \"\", memberKey]"));
assert.ok(worker.includes("delete errors.gymCatalogue"));
assert.ok(worker.includes('selection (HTTP " + response.status'));
assert.match(migration, /CREATE TABLE IF NOT EXISTS gym_training_historical_keys/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS gym_training_collection_jobs/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS gym_training_event_logs/);
assert.ok(migration.includes("PRIMARY KEY (player_id, log_id)"));
assert.ok(worker.includes('url.pathname === "/api/me/gym-training/key"'));
assert.ok(worker.includes('url.pathname === "/api/me/gym-training/collect"'));
assert.ok(worker.includes('url.pathname === "/api/me/gym-training/history"'));
assert.ok(worker.includes('trackedTornFetch("gym-training-history-latest"'));
assert.ok(worker.includes("latestSyncedAt"));
assert.ok(worker.includes("currentTornLogs"));
assert.ok(worker.includes("const latestLogs = Array.from(mergedLogs.values())"));
assert.ok(worker.includes('SELECT historical_collection_enabled AS enabled FROM portal_user_consents'));
assert.ok(worker.includes('kind: "gym-training-log-collection"'));
assert.ok(worker.includes('Authorization: "ApiKey " + apiKey'));
assert.ok(worker.includes('INSERT OR IGNORE INTO gym_training_event_logs'));
assert.ok(worker.includes("runGymTrainingCollectionPage(env, halloweenJobId)"));
assert.ok(worker.includes("DELETE FROM gym_training_historical_keys WHERE player_id = ?"));
assert.ok(worker.includes("UPDATE gym_training_collection_jobs SET status = 'cancelled'"));
assert.ok(workspace.includes('request("/api/me/gym-training/key", "POST")'));
assert.ok(workspace.includes('request("/api/me/gym-training/collect", "POST")'));
assert.ok(workspace.includes('"/api/me/gym-training/history"'));
assert.ok(workspace.includes("Gym training history"));
assert.ok(workspace.includes("gym-training-history"));

const liveBattleStats = parseTornUserBattleStats({ battlestats: { strength: { value: 101.25 }, defense: { value: 202.5 }, speed: { value: 303.75 }, dexterity: { value: 404.125 } }, timestamp: 1796880000 });
assert.deepEqual(liveBattleStats, { strength: 101.25, defense: 202.5, speed: 303.75, dexterity: 404.125 });
const latestGymLogs = [
  { data: { dexterity_after: 404.125 } },
  { data: { speed_after: 303.75 } },
  { data: { defense_after: 202.5 } },
  { data: { strength_after: 101.25 } },
];
assert.equal(hasBattleStatsChangedSinceLatestGymLogs(liveBattleStats, latestGymLogs), false, "unchanged live Battle Stats must not trigger gym-log collection");
assert.equal(hasBattleStatsChangedSinceLatestGymLogs({ ...liveBattleStats, dexterity: 405 }, latestGymLogs), true, "a change in any one of the four stats must trigger incremental gym-log reconciliation");
assert.equal(parseTornUserBattleStats({ battlestats: { strength: 1, defense: 2, speed: 3 } }), null, "incomplete Battle Stats payloads must not overwrite a known snapshot");
const incrementalLogUrl = new URL(buildIncrementalGymLogUrl(1796879900, 1796880100));
assert.equal(incrementalLogUrl.pathname, "/v2/user/log");
assert.equal(incrementalLogUrl.searchParams.get("from"), "1796879899");
assert.equal(incrementalLogUrl.searchParams.get("to"), "1796880100");
assert.equal(incrementalLogUrl.searchParams.get("sort"), "desc");
assert.ok(worker.includes('getJson("/user/profile", memberKey, "training-calculator-live-profile", "liveProfile")'));
assert.ok(worker.includes('getJson("/user/battlestats", memberKey, "training-calculator-battle-stats", "battleStats")'));
assert.ok(!worker.includes('/user?selections=battlestats%2Cgym%2Cbars%2Crefills%2Ccooldowns%2Cjob%2Cjobpoints'));
assert.ok(worker.includes('"X-Http-Status-Codes": "true"'));
assert.ok(worker.includes("enqueueHourlyUserBattleStatsRefresh(env, scheduledTime)"));
assert.ok(worker.includes("runUserBattleStatsRefresh(env, body.playerId)"));
assert.ok(worker.includes("hasBattleStatsChangedSinceLatestGymLogs"));
assert.ok(worker.includes("battleStatsSnapshotFresh"));
assert.ok(worker.includes("battleStatsSource: battleStatsSnapshotFresh ? \"hourly-snapshot\""));
assert.ok(worker.includes("Torn API error ${code}"));
assert.ok(worker.includes("historical_collection_enabled AS enabled FROM portal_user_consents"));
assert.match(read("migrations/auth/0047_user_battle_stats_hourly.sql"), /CREATE TABLE IF NOT EXISTS member_battle_stats_snapshots/);

console.log("PASS gym-training history classifier, central consent enforcement, member-key collection, idempotent storage, and onboarding integration");

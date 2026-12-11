import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const require = createRequire(import.meta.url)
const ts = require("typescript")
function loadTypeScript(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const compiledPath = path.join(tmpdir(), `nfp-${path.basename(relativePath)}-${process.pid}.cjs`)
  writeFileSync(compiledPath, compiled.outputText)
  try { return require(compiledPath) } finally { unlinkSync(compiledPath) }
}

const weekly = loadTypeScript("../src/lib/faction-performance/weekly.ts")
const orgExport = loadTypeScript("../src/worker/organization-export.ts")
const calibrationProfiles = loadTypeScript("../src/lib/gym-training/calibration-profile.ts")

for (const position of ["Leader", "Co-leader", "Admin", "Staff", "Officer", "Recruiter", "Treasurer", "Secretary", "Council Member"]) {
  assert.equal(orgExport.isFactionExportStaffPosition(position), true, `${position} must be eligible for faction-only export.`)
}
for (const position of [null, "Member", "", "Former Staff"]) {
  assert.equal(orgExport.isFactionExportStaffPosition(position), false, `${String(position)} must not be eligible for faction-only export.`)
}
const baseCalibrationSample = {
  modelVersion: "gym-gain-v1", logId: "gym-log-1", timestamp: 1_797_000_000,
  stat: "strength", gymId: "georges", dots: 7.3, modifier: 1.16,
  startingHappy: 4_650, energyUsed: 10, trains: 1, happyUsed: 5,
  actualGain: 33_581.69, expectedGain: 33_300, correctionFactor: 1.00846,
}
const validCalibration = calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: [baseCalibrationSample] } })
assert.equal(validCalibration.profile?.samples.strength.length, 1, "A verified happy calibration must persist as an account sample.")
assert.equal(validCalibration.profile?.samples.strength[0].gymId, "georges")
assert.equal(validCalibration.profile?.samples.strength[0].startingHappy, 4_650)
assert.equal(calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: [{ ...baseCalibrationSample, correctionFactor: 1.5 }] } }).profile, undefined, "Out-of-range corrections must be rejected.")
assert.equal(calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: [{ ...baseCalibrationSample, startingHappy: 100_000 }] } }).profile, undefined, "Impossible pre-train happiness must be rejected.")
assert.equal(calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: [{ ...baseCalibrationSample, dots: 10.1 }] } }).profile, undefined, "Gym dots above the train-model range must be rejected.")
assert.equal(calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: [{ ...baseCalibrationSample, dots: 0 }] } }).profile, undefined, "Zero gym dots cannot calibrate the model.")
const retainedCalibration = calibrationProfiles.validateTrainingCalibrationProfile({ version: 1, samples: { strength: Array.from({ length: 10 }, (_, index) => ({ ...baseCalibrationSample, logId: "gym-log-" + index, timestamp: index + 1 })) } })
assert.equal(retainedCalibration.profile?.samples.strength.length, 8, "Only the latest eight samples per stat should be retained.")
assert.equal(retainedCalibration.profile?.samples.strength[0].logId, "gym-log-2")

const now = Date.parse("2026-12-11T12:00:00.000Z")
assert.equal(orgExport.hasRecentlyVerifiedFactionExportPosition("Staff", "2026-12-10T12:00:00.000Z", now), true)
assert.equal(orgExport.hasRecentlyVerifiedFactionExportPosition("Staff", "2026-12-08T11:59:59.000Z", now), false, "Old staff-position observations must not grant indefinite export access.")
assert.equal(orgExport.hasRecentlyVerifiedFactionExportPosition("Member", "2026-12-11T11:00:00.000Z", now), false)
assert.equal(orgExport.hasRecentlyVerifiedFactionExportPosition("Leader", "2026-12-11T13:00:00.000Z", now), false, "Future membership observations must fail closed.")

const ranked = weekly.sortRankedWeeklyMembers([
  ...Array.from({ length: 150 }, (_, index) => ({ rank: 150 - index, name: `Member ${150 - index}` })),
  { rank: null, name: "Unranked B" },
  { rank: null, name: "Unranked A" },
])
assert.equal(ranked.length, 152, "Rank display must keep every report row, not cap the output at 100.")
assert.equal(ranked[0].rank, 1)
assert.equal(ranked[99].rank, 100)
assert.equal(ranked[149].rank, 150)
assert.deepEqual(ranked.slice(-2).map(row => row.name), ["Unranked A", "Unranked B"])

const payload = {
  format: "nfp-organization-data-export",
  version: 1,
  exportedAt: "2026-12-11T12:00:00.000Z",
  exportScope: "organization",
  organization: { id: "org-example", name: 'A "Quoted", Alliance', type: "alliance" },
  exportedBy: { playerId: "123", playerName: "Director", factionId: "8317", factionPosition: "Leader", organizationRole: "owner" },
  factions: [{
    factionId: "8317", factionName: "Naughty Souls", relationship: "primary",
    membershipIntervals: [{ intervalId: "i1", userId: "321", memberName: "Member", position: "Staff" }],
    rosterSnapshots: [], rosterMembers: [], weeklyReports: [], weeklyMemberResults: [],
    companyDirectory: [{ playerId: "321", playerName: "Member", companyId: "777", companyName: "Example Co", weeklyIncome: 123456 }],
    companyRankingSnapshots: [{ reportingDay: "2026-12-10", companyId: "777", factionRank: 4, typeRank: 2, starRating: 10, weeklyIncome: 123456 }],
    companyDirectorySyncState: [], factionStatsSnapshots: [{ capturedAt: "2026-12-10T00:00:00Z", stats: { respect: 100 } }], factionStatsCollectionState: [],
    weeklyStarCounts: [{ weekKey: "2026-12-06", starRating: 10, companyCount: 2 }], memberStatSnapshots: [],
    gymEnergySnapshots: [{ userId: "321", gymEnergyTotal: 5 }],
    battleStatsSnapshots: [{ userId: "321", strength: 1000000, defense: 2000000, speed: 3000000, dexterity: 4000000, total: 10000000 }],
    rankedWarCache: { memberCount: 5, warCount: 2, wars: [{ warId: "war-1" }] },
    weeklyBoundaryRuns: [{ boundaryAt: "2026-12-06T00:00:00Z" }], liveMemberStatus: null, performanceCollectionState: [], tornStatsCollectionState: [],
  }],
  exclusions: ["credentials"],
  historyNotes: ["full history"],
}
const csv = orgExport.buildOrganizationDataCsv(payload)
assert.ok(csv.startsWith("\uFEFFdataset,organizationId"), "CSV must be UTF-8 BOM-prefixed and include headings.")
assert.ok(csv.includes('"A ""Quoted"", Alliance"'), "CSV must escape quotes and commas correctly.")
assert.ok(csv.includes('"membershipIntervals"'), "CSV must include membership records.")
assert.ok(csv.includes('"weeklyIncome"'), "CSV headings must include the weekly income field.")
assert.ok(csv.includes('"Example Co"'), "CSV must flatten faction company summaries.")
const csvHeadings = csv.split("\r\n", 1)[0].split(",")
assert.ok(csvHeadings.includes("factionRank") && csv.includes('"4"'), "CSV must expose the faction company rank as a sortable column.")
assert.ok(csvHeadings.includes("battleStatsTotal") && csv.includes('"10000000"'), "CSV must expose the normalized battle-stat total as a sortable column.")
assert.ok(csv.includes('"rankedWarCache"'), "CSV must include the faction Ranked War cache dataset.")

const worker = readFileSync(new URL("../src/worker/index.ts", import.meta.url), "utf8")
const access = readFileSync(new URL("../src/worker/d1-optimizations.ts", import.meta.url), "utf8")
const component = readFileSync(new URL("../src/components/floor/organization-admin-panel.tsx", import.meta.url), "utf8")
const training = readFileSync(new URL("../src/components/portal/training-calculator.tsx", import.meta.url), "utf8")
const floorApp = readFileSync(new URL("../src/components/floor/floor-app.tsx", import.meta.url), "utf8")
const adminPanel = readFileSync(new URL("../src/components/floor/admin-panel.tsx", import.meta.url), "utf8")
assert.ok(worker.includes('url.pathname === "/api/organization/export"'), "The Worker must expose the faction export route.")
assert.ok(worker.includes("const actorCanExportOrganization = actorCanManage || actorCanExportFaction") && worker.includes('actorCanExportOrganization ? "organization"'), "Verified faction leaders/admins/staff and organization admins must be able to export the full active faction/alliance scope.")
assert.ok(worker.includes("status = 'active' ORDER BY CASE WHEN relationship = 'primary'"), "Organization exports must include active linked factions only.")
assert.ok(worker.includes('const activeOrganizationFactionFilter = "(SELECT faction_id FROM organization_factions WHERE organization_id = ? AND status = \'active\')"'), "All faction export queries must use the bound active-organization faction subquery without a per-faction parameter cap.")
assert.ok(worker.includes('"faction_membership_intervals"') || worker.includes("FROM faction_membership_intervals"), "Faction exports must include membership history.")
assert.ok(worker.includes("faction_weekly_member_results"), "Faction exports must include archived weekly member results.")
assert.ok(worker.includes("faction_company_rank_snapshots") && worker.includes("faction_star_weekly_counts"), "Faction exports must include director rank history and weekly star distributions.")
assert.ok(worker.includes("faction_stats_snapshots") && worker.includes("faction_member_stat_snapshots"), "Faction exports must include aggregate and member performance stat history.")
assert.ok(worker.includes("faction_gym_energy_snapshots") && worker.includes("faction_battle_stat_snapshots"), "Faction exports must include bounded gym-energy and battle-stat history.")
const exportStart = worker.indexOf('if (url.pathname === "/api/organization/export"')
const exportEnd = worker.indexOf('if (url.pathname === "/api/organization/bootstrap"', exportStart)
const exportHandler = worker.slice(exportStart, exportEnd)
assert.ok(exportHandler.includes("faction_ranked_war_cache") && exportHandler.includes("faction_weekly_boundary_runs"), "Faction exports must include Ranked War cache and weekly boundary provenance.")
assert.ok(exportHandler.includes("faction_live_member_status_cache"), "Faction exports must include the current public live-status snapshot.")
assert.ok(!exportHandler.includes("faction_member_private_live_snapshots"), "Private-live member snapshots must not be exposed in faction exports.")
assert.ok(worker.includes("organization.data_exported") && worker.includes("organization.data_export_denied"), "Faction exports must audit successful and denied export attempts.")
assert.ok(worker.toLowerCase().includes("private live bars, cooldowns") && worker.includes("Member-private Halloween"), "Faction exports must explicitly exclude private member-only data.")
assert.ok(access.includes("fm.last_seen_at AS faction_position_verified_at") && access.includes("fm.left_observed_at IS NULL"), "Authenticated sessions must carry only active faction membership position metadata.")
assert.ok(component.includes('"csv"') && component.includes('"json"') && component.includes("/api/organization/export?format="), "Organization UI must offer real CSV and JSON downloads.")
assert.ok(training.includes("/api/me/training-calibration") && training.includes('method: "POST"'), "Training calibration must be persisted to the authenticated member account.")
assert.ok(training.includes("calibrationHydratedStorageKey === calibrationStorageKey") && training.includes("if (!calibrationReady) return"), "Calibration saves must be gated to the profile loaded for the current Torn account.")
assert.ok(training.includes("!calibrationReady || !selectedCalibrationCandidate"), "Calibration controls must stay disabled until the current account profile is loaded.")
assert.ok(training.includes("nfp:gym-gain-calibration:v2:"), "Calibration browser cache must be keyed by Torn player ID.")
assert.ok(training.includes("legacyGymGainCalibrationStorageKey") && training.includes("mergeGymGainCalibrationProfiles"), "Existing local-only calibration must be migrated and merged rather than discarded.")
assert.ok(training.includes("gymId: gymTrainGym.id") && training.includes("correctionFactor"), "Saved happy calibration must retain its exact train/gym correction sample.")
assert.ok(worker.includes('url.pathname === "/api/me/training-calibration"') && worker.includes('"training-calibration"'), "The Worker must persist and restore a member-owned calibration profile.")
assert.ok(worker.includes("validateTrainingCalibrationProfile") && worker.includes("validatedCalibrationBackup"), "Live saves and master backup restores must use the same strict calibration validator.")
assert.ok(worker.includes("const backupPageData = Array.isArray(storage.pageData)") && worker.includes("validatedCalibration?.profile"), "Global-admin member backup restore must validate and restore private member calibration.")
assert.ok(worker.includes('"dashboard-layout", "training-calibration"'), "Global-admin restore must accept current Dashboard Layout and Training Calibration page records.")
assert.ok(adminPanel.includes("private Training Calculator calibration"), "Global-admin member backup UI must disclose that calibration is included.")
assert.ok(worker.includes('pageKey === "training-calibration"') || worker.includes('"training-calibration"'), "Private calibration must be supported by member personal backup/import.")
assert.ok(floorApp.includes('key: "training-calibration"') && floorApp.includes('playerId={playerId}'), "Training calibration must be exportable and the calculator must receive the authenticated Torn ID.")
assert.ok(component.includes('initialTab') || component.includes('context?.canExportData'), "Organization export controls must be available to staff export-only users.")

console.log("Organization export, role-scope, CSV, and complete rank-order regression tests passed.")

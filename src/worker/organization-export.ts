export type OrganizationExportRecord = Record<string, unknown>

/** Current faction positions used by Torn to designate leadership and staff. */
export function isFactionExportStaffPosition(position: unknown): boolean {
  if (typeof position !== "string") return false
  const normalized = position.trim().toLocaleLowerCase().replace(/[^a-z]/g, "")
  if (!normalized) return false
  return new Set([
    "leader", "coleader", "admin", "administrator", "staff", "officer",
    "recruiter", "treasurer", "secretary", "council", "councilmember",
  ]).has(normalized)
}

export function hasRecentlyVerifiedFactionExportPosition(position: unknown, observedAt: unknown, nowMs = Date.now()): boolean {
  if (!isFactionExportStaffPosition(position) || typeof observedAt !== "string") return false
  const observedMs = Date.parse(observedAt)
  const ageMs = nowMs - observedMs
  return Number.isFinite(observedMs) && ageMs >= 0 && ageMs <= 48 * 60 * 60 * 1000
}

export type OrganizationDataExportFaction = {
  factionId: string
  factionName: string
  relationship: string
  membershipIntervals: OrganizationExportRecord[]
  rosterSnapshots: OrganizationExportRecord[]
  rosterMembers: OrganizationExportRecord[]
  weeklyReports: OrganizationExportRecord[]
  weeklyMemberResults: OrganizationExportRecord[]
  companyDirectory: OrganizationExportRecord[]
  companyRankingSnapshots: OrganizationExportRecord[]
  companyDirectorySyncState: OrganizationExportRecord[]
  factionStatsSnapshots: OrganizationExportRecord[]
  factionStatsCollectionState: OrganizationExportRecord[]
  weeklyStarCounts: OrganizationExportRecord[]
  memberStatSnapshots: OrganizationExportRecord[]
  gymEnergySnapshots: OrganizationExportRecord[]
  battleStatsSnapshots: OrganizationExportRecord[]
  rankedWarCache: OrganizationExportRecord | null
  weeklyBoundaryRuns: OrganizationExportRecord[]
  liveMemberStatus: { capturedAt: string | null; memberCount: number; members: unknown[] } | null
  performanceCollectionState: OrganizationExportRecord[]
  tornStatsCollectionState: OrganizationExportRecord[]
}

export type OrganizationDataExportPayload = {
  format: "nfp-organization-data-export"
  version: 1
  exportedAt: string
  exportScope: "faction" | "organization"
  organization: { id: string; name: string; type: "faction" | "alliance" }
  exportedBy: { playerId: string; playerName: string; factionId: string; factionPosition: string | null; organizationRole: string | null }
  factions: OrganizationDataExportFaction[]
  exclusions: string[]
  historyNotes: string[]
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '""'
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return `"${String(text ?? "").replace(/"/g, '""')}"`
}

/**
 * Flatten the versioned JSON export into one interoperable CSV. `detailsJson`
 * preserves the full source record while common member/rank fields stay easy
 * to filter in spreadsheet software.
 */
export function buildOrganizationDataCsv(payload: OrganizationDataExportPayload): string {
  const columns = [
    "dataset", "organizationId", "organizationName", "organizationType", "exportScope",
    "factionId", "factionName", "recordId", "capturedAt", "reportingDay", "weekKey", "weekStartAt", "weekEndAt",
    "playerId", "playerName", "position", "level", "companyId", "companyName", "companyType",
    "factionRank", "typeRank", "starRating", "dailyIncome", "weeklyIncome", "companyCount",
    "gymEnergy", "strength", "defense", "speed", "dexterity", "battleStatsTotal", "status",
    "participation", "detailsJson",
  ] as const
  const rows: string[] = [columns.join(",")]
  const org = payload.organization
  const push = (dataset: string, faction: OrganizationDataExportFaction, record: OrganizationExportRecord) => {
    const values: Record<string, unknown> = {
      dataset,
      organizationId: org.id,
      organizationName: org.name,
      organizationType: org.type,
      exportScope: payload.exportScope,
      factionId: faction.factionId,
      factionName: faction.factionName,
      recordId: record.intervalId ?? record.snapshotId ?? record.runId ?? record.userId ?? record.weekStartAt ?? record.playerId ?? null,
      capturedAt: record.capturedAt ?? record.lastSeenAt ?? record.updatedAt ?? record.finalizedAt ?? null,
      reportingDay: record.reportingDay ?? null,
      weekKey: record.weekKey ?? null,
      weekStartAt: record.weekStartAt ?? null,
      weekEndAt: record.weekEndAt ?? null,
      playerId: record.userId ?? record.playerId ?? null,
      playerName: record.memberName ?? record.name ?? record.playerName ?? null,
      position: record.position ?? null,
      level: record.level ?? null,
      companyId: record.companyId ?? null,
      companyName: record.companyName ?? null,
      companyType: record.companyType ?? null,
      factionRank: record.factionRank ?? null,
      typeRank: record.typeRank ?? null,
      starRating: record.companyRating ?? record.starRating ?? null,
      dailyIncome: record.dailyIncome ?? null,
      weeklyIncome: record.weeklyIncome ?? null,
      companyCount: record.companyCount ?? null,
      gymEnergy: record.gymEnergyTotal ?? record.gymEnergy ?? null,
      strength: record.strength ?? null,
      defense: record.defense ?? null,
      speed: record.speed ?? null,
      dexterity: record.dexterity ?? null,
      battleStatsTotal: record.total ?? null,
      status: record.status ?? record.resultStatus ?? record.collectionStatus ?? record.cacheStatus ?? null,
      participation: record.participation ?? null,
      detailsJson: record,
    }
    rows.push(columns.map((column) => csvCell(values[column])).join(","))
  }

  for (const faction of payload.factions) {
    for (const [dataset, records] of [
      ["membershipIntervals", faction.membershipIntervals],
      ["rosterSnapshots", faction.rosterSnapshots],
      ["rosterMembers", faction.rosterMembers],
      ["weeklyReports", faction.weeklyReports],
      ["weeklyMemberResults", faction.weeklyMemberResults],
      ["companyDirectory", faction.companyDirectory],
      ["companyRankingSnapshots", faction.companyRankingSnapshots],
      ["companyDirectorySyncState", faction.companyDirectorySyncState],
      ["factionStatsSnapshots", faction.factionStatsSnapshots],
      ["factionStatsCollectionState", faction.factionStatsCollectionState],
      ["weeklyStarCounts", faction.weeklyStarCounts],
      ["memberStatSnapshots", faction.memberStatSnapshots],
      ["gymEnergySnapshots", faction.gymEnergySnapshots],
      ["battleStatsSnapshots", faction.battleStatsSnapshots],
      ["weeklyBoundaryRuns", faction.weeklyBoundaryRuns],
      ["performanceCollectionState", faction.performanceCollectionState],
      ["tornStatsCollectionState", faction.tornStatsCollectionState],
    ] as Array<[string, OrganizationExportRecord[]]>) {
      for (const record of records) push(dataset, faction, record)
    }
    if (faction.rankedWarCache) push("rankedWarCache", faction, faction.rankedWarCache)
    for (const member of faction.liveMemberStatus?.members ?? []) {
      if (member && typeof member === "object" && !Array.isArray(member)) {
        push("liveMemberStatus", faction, member as OrganizationExportRecord)
      }
    }
  }

  return "\uFEFF" + rows.join("\r\n") + "\r\n"
}

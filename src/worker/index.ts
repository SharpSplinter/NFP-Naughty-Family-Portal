import { TornApiClient, TornApiClientError } from "../lib/torn/client"
import { evaluateFactionApiPermissions } from "../lib/torn/faction-key-permissions"
import { TornStatsApiClient, TornStatsApiClientError, TornStatsApiError, parseTornStatsFactionSpyResponse as parseTornStatsPersonalStatsFactionSpyResponse, type TornStatsFactionMemberPersonalData, type TornStatsPersonalStat, type TornStatsUserData } from "../lib/tornstats/client"
import { mergeTornStatsPersonalStats, parseTornV2PublicPersonalStats, shouldFallbackToTornPersonalStats, isPersonalStatsTimestampFresh } from "../lib/tornstats/personalstats"
import { parseRankedWarHistory, parseRankedWarReport, buildRankedWarMatrix } from "../lib/faction-performance/ranked-wars"
import { FACTION_LIVE_STATUS_REFRESH_INTERVAL_MS, getFactionLiveStatusAgeSeconds, getFactionLiveStatusFreshness, parseStoredFactionLiveStatusMembers, shouldRefreshFactionLiveStatus } from "../lib/faction-performance/live-status"
import { calculateWeeklyBattleStats as calculateReferenceWeeklyBattleStats, rankBattleStatsMembers, type TornStatsBattleSnapshot } from "../lib/faction-performance/battle-stats"
import {
  applyTornPublicPersonalStats,
  mergeTornStatsMemberSnapshot,
  parseTornStatsFactionSpyResponse,
  parseTornStatsUserSpyResponse,
  shouldFetchTornPublicPersonalStats,
  shouldFetchTornStatsUserSpy,
  calculateWeeklyBattleStats,
  rankWeeklyBattleStats,
  type TornStatsMemberSnapshot,
  type TornStatsCollectionSnapshot,
  type WeeklyBattleStatsResult,
} from "../lib/faction-performance/tornstats"
import type { TornRequestOutcome, TornRequestTelemetryEvent } from "../lib/torn/types"
import {
  FACTION_PUBLIC_STAT_COLUMNS,
  parseFactionGymEnergyResponse,
  parseFactionPublicStatsResponse,
  parseFactionRosterResponse,
  parseFactionStatsResponse,
  DEPRECATED_FACTION_STAT_NAMES,
  filterCurrentFactionStats,
} from "../lib/faction-performance/collector"
import {
  calculateWeeklyMemberResult,
  rankWeeklyMembers,
  sortRankedWeeklyMembers,
  FIRST_EST_WEEKLY_BOUNDARY_AT,
  isWeeklyFactionBoundary,
  weeklyFactionBoundaryStart,
  weeklyFactionPreviousBoundaryStart,
  weeklyFactionWindow,
  weeklyFactionWindowEnd,
  weeklyFactionWindowStart,
  WEEK_MS,
  WEEKLY_METRIC_NAMES,
  type WeeklyMemberResult,
  type WeeklyMembership,
  type WeeklyMetricName,
  type WeeklyRankingMetric,
  type WeeklySnapshot,
} from "../lib/faction-performance/weekly"
import { PERSONAL_STATS_HISTORICAL_NAMES } from "../lib/torn/personalstats"
import { classifyFactionInactivity, currentFallenFactionMemberIds, excludeCurrentFallenFactionEvents } from "../lib/faction-performance/activity"
import { calculateHalloweenEventMetrics, calculateHalloweenRevitalizeMetrics, emptyHalloweenEventMetrics, sumHalloweenEventMetrics, type HalloweenAttackMetric, type HalloweenEventMetrics } from "../lib/halloween/metrics"
import { calculateHalloweenExchangeMarketValue, type HalloweenExchangeMarketPriceRecord, type HalloweenExchangeMarketValue } from "../lib/halloween/market-value"
import { applyChristmasTownMarketPrices, calculateChristmasTownMetrics, type ChristmasTownEventLogRow } from "../lib/christmas-town/metrics"
import { isGymTrainingLog } from "../lib/gym-training/logs"
import { parseGymHistoryLog } from "../lib/gym-training/history.js"
import { validateTrainingCalibrationProfile } from "../lib/gym-training/calibration-profile"
import { parseTornUserBattleStats } from "../lib/gym-training/battle-stats-refresh.js"
import { parsePrivateLiveBars, parsePrivateLiveCooldowns, parsePrivateLiveNetworth } from "../lib/faction-performance/private-live"
import { officialSnapshotSourceTime, manualRecoverySnapshotSourceTime } from "./snapshot-provenance"
import { weeklyFactionReportingDay } from "./weekly-faction-snapshot"
import { withRollingWeeklyProfit, type DailyProfitHistoryPoint } from "./company-history"
import { buildFactionCompanyRankSnapshots, isFactionDirectorySnapshotEligible, type FactionDirectorRankingInput } from "./ranking-snapshots"
import { assertCompanySnapshotCompleteness, companySnapshotReportingDay, parseCompanySnapshotCsv, rankTrackedCompanySnapshotRows } from "./company-snapshot"
import { buildGlobalStarIncomeBuffers, buildRankedGlobalStarIncomeBuffers, type GlobalStarIncomeBuffer, type GlobalStarIncomeBufferInput, type GlobalStarIncomeBufferPage } from "../lib/company/star-income-buffers"
import { withDailySnapshotReadCache, type DailyReadCacheKV } from "./daily-read-cache"
import { D1RequestReadMeter, type D1Database } from "./d1-read-accounting"
import { loadSessionAccess, sessionAccessIsDenied, readAutomationPreferences, reserveHalloweenRequestSlot, type SessionAccessMetadata } from "./d1-optimizations"
import { evaluateIncomeDrop, evaluateIncomeIncrease, evaluatePercentageDrop, evaluateRosterChange, isSnapshotStale, normalizeWebhookUrl, normalizeAlertThreshold, normalizeCooldownHours } from "../lib/automation/rules"
import { buildOrganizationDataCsv, hasRecentlyVerifiedFactionExportPosition, type OrganizationDataExportFaction, type OrganizationExportRecord } from "./organization-export"

type QueueProducer = { send(message: unknown, options?: { delaySeconds?: number }): Promise<unknown> }
type QueueMessage = { body: unknown; attempts?: number; ack(): void; retry(options?: { delaySeconds?: number }): void }
type TornFixtureBinding = { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> }
type TornStatsFixtureBinding = { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> }
type WorkerEnv = { ALLOWED_ORIGIN?: string; NCD_DAILY_CACHE_NAMESPACE?: string; NCD_DAILY_READ_CACHE?: DailyReadCacheKV; DB?: D1Database; KEY_ENCRYPTION_SECRET?: string; TORN_API_KEY_SERVICE?: string; TORN_API_KEY_FULL_ACCESS?: string; TORN_API_KEY_CUSTOM?: string; TORN_API_BASE_URL?: string; TORN_API_FIXTURE?: TornFixtureBinding; TORNSTATS_API_KEY?: string; TORNSTATS_API_BASE_URL?: string; TORNSTATS_API_FIXTURE?: TornStatsFixtureBinding; GLOBAL_RANKINGS_QUEUE?: QueueProducer }
function serviceFullAccessApiKey(env: WorkerEnv): string {
  // SERVICE is the production master binding. FULL_ACCESS remains a compatibility
  // alias for the isolated acceptance Worker until its secret is renamed there.
  return env.TORN_API_KEY_SERVICE?.trim() || env.TORN_API_KEY_FULL_ACCESS?.trim() || ""
}
function workerServiceTornApiKey(env: WorkerEnv): string {
  // Shared market and faction collection must use the dedicated TORN_API_KEY_SERVICE secret.
  // Do not silently fall back to a member-owned key or a legacy Worker secret.
  return env.TORN_API_KEY_SERVICE?.trim() || ""
}
type Session = {
  player_id: string
  player_name: string
  is_admin: number
  faction_id?: string | null
  faction_verified_at?: string | null
  membership_check_attempted_at?: string | null
  membership_check_status?: string | null
  organization_id?: string | null
  organization_name?: string | null
  organization_type?: string | null
  organization_role?: string | null
  faction_name?: string | null
  faction_position?: string | null
  faction_position_verified_at?: string | null
}

const jsonHeaders = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
const DAY = 86400
const ADMIN_PLAYER_ID = "351311"
const DYHR_PLAYER_ID = "3120841"
const BUILT_IN_ADMINISTRATORS = [{ playerId: DYHR_PLAYER_ID, playerName: "Dyhr" }] as const
const BUILT_IN_ADMIN_PLAYER_IDS = new Set<string>(BUILT_IN_ADMINISTRATORS.map((admin) => admin.playerId))
function isBuiltInPortalAdministrator(playerId: string): boolean {
  return BUILT_IN_ADMIN_PLAYER_IDS.has(playerId)
}
const NAUGHTY_SOULS_FACTION_ID = "8317"
const PORTAL_CONSENT_VERSION = "portal-data-policy-v4"
const PORTAL_POLICY_VERSION = "2026-11-15-v2"
const FACTION_DIRECTOR_ADMIN_QUEUE_KIND = "faction-director-admin-refresh"
const FACTION_DIRECTOR_WEEKLY_QUEUE_KIND = "faction-director-weekly-capture"
const ADMIN_FACTION_DIRECTORY_BATCH_SIZE = 35
const WEEKLY_FACTION_DIRECTORY_BATCH_SIZE = 10
const WEEKLY_FACTION_DIRECTORY_MAX_REFRESH_BATCHES = 16
const WEEKLY_FACTION_DIRECTORY_BATCH_DELAY_SECONDS = 60
const ADMIN_FACTION_DIRECTORY_MAX_BATCHES = 6
const ADMIN_FACTION_DIRECTORY_BATCH_DELAY_SECONDS = 60

function logTornApiRequest(event: TornRequestTelemetryEvent): void {
  console.info(JSON.stringify({
    event: "torn_api_request",
    observedAt: new Date().toISOString(),
    endpoint: event.endpoint,
    method: event.method,
    workload: event.workload ?? "unspecified",
    ...(event.playerId ? { playerId: event.playerId } : {}),
    upstreamStatus: event.upstreamStatus,
    status: event.status,
    ...(event.errorCode === undefined ? {} : { errorCode: event.errorCode }),
    outcome: event.outcome,
    durationMs: event.durationMs,
    ...(event.retryAfter ? { retryAfter: event.retryAfter } : {}),
  }))
}

function normalizedTornEndpoint(input: RequestInfo | URL): string {
  const raw = input instanceof Request ? input.url : String(input)
  let path = raw
  try { path = new URL(raw).pathname } catch { path = raw.split("?")[0] }
  return path.split("/").map((segment) => segment.length > 0 && [...segment].every((char) => char >= "0" && char <= "9") ? ":id" : segment).join("/")
}

function tornResponseClassification(upstreamStatus: number, errorCode?: number): { status: number; outcome: TornRequestOutcome } {
  if (errorCode === 5 || errorCode === 8 || errorCode === 14 || upstreamStatus === 429) return { status: 429, outcome: "rate_limited" }
  if (errorCode === 9) return { status: 503, outcome: "api_disabled" }
  if (errorCode === 2) return { status: 401, outcome: "invalid_key" }
  if ([3, 7, 16, 18].includes(errorCode ?? -1) || upstreamStatus === 403) return { status: 403, outcome: "permission_denied" }
  if ([10, 13].includes(errorCode ?? -1)) return { status: 403, outcome: "account_restricted" }
  if ([4, 6].includes(errorCode ?? -1)) return { status: 400, outcome: "invalid_request" }
  if (errorCode === 15 || errorCode === 17 || upstreamStatus >= 500) return { status: 502, outcome: "upstream_error" }
  if (upstreamStatus < 400) return { status: upstreamStatus, outcome: "success" }
  return { status: upstreamStatus, outcome: "http_error" }
}

async function trackedTornFetch(workload: string, input: RequestInfo | URL, init?: RequestInit, fetcher: typeof fetch = fetch, playerId?: string): Promise<Response> {
  const startedAt = Date.now()
  let upstreamStatus: number | null = null
  let status: number | null = null
  let errorCode: number | undefined
  let retryAfter: string | undefined
  let outcome: TornRequestOutcome = "network_error"
  try {
    const response = await fetcher(input, init)
    upstreamStatus = response.status
    retryAfter = response.headers.get("Retry-After") ?? undefined
    const payload: unknown = await response.clone().json().catch(() => null)
    const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    errorCode = typeof apiError?.code === "number" ? apiError.code : undefined
    const classification = tornResponseClassification(upstreamStatus, errorCode)
    status = classification.status
    outcome = apiError ? classification.outcome : response.ok ? "success" : classification.outcome
    logTornApiRequest({
      endpoint: normalizedTornEndpoint(input), method: "GET", workload,
      ...(playerId ? { playerId } : {}), upstreamStatus, status,
      ...(errorCode === undefined ? {} : { errorCode }), outcome,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...(retryAfter ? { retryAfter } : {}),
    })
    return response
  } catch (error) {
    status = error instanceof Error && error.name === "AbortError" ? 504 : 502
    outcome = error instanceof Error && error.name === "AbortError" ? "timeout" : "network_error"
    logTornApiRequest({
      endpoint: normalizedTornEndpoint(input), method: "GET", workload,
      ...(playerId ? { playerId } : {}), upstreamStatus, status, outcome,
      durationMs: Math.max(0, Date.now() - startedAt),
    })
    throw error
  }
}

function createTornApiClient(env: WorkerEnv, apiKey: string, workload: string, playerId?: string): TornApiClient {
  return new TornApiClient({
    apiKey,
    baseUrl: env.TORN_API_BASE_URL,
    fetcher: env.TORN_API_FIXTURE?.fetch.bind(env.TORN_API_FIXTURE),
    workload,
    playerId,
    onRequest: logTornApiRequest,
  })
}

function createTornStatsApiClient(env: WorkerEnv, configuredApiKey?: string): TornStatsApiClient {
  const apiKey = configuredApiKey?.trim() || env.TORNSTATS_API_KEY?.trim() || ""
  if (!apiKey) throw new Error("No server-side TornStats API key is configured for this faction.")
  return new TornStatsApiClient({
    apiKey,
    baseUrl: env.TORNSTATS_API_BASE_URL,
    fetcher: env.TORNSTATS_API_FIXTURE?.fetch.bind(env.TORNSTATS_API_FIXTURE),
  })
}

type FactionWeeklyRankingMetric =
  | WeeklyRankingMetric
  | "battleStatsGained"
  | "battleStatsChangePercent"

type WeeklyMemberWithBattleStats = WeeklyMemberResult & {
  battleStats?: WeeklyBattleStatsResult
}

function parseTornStatsCollectionSnapshots(
  rows: Array<{ runId: string; scheduledAt: string; capturedAt: string; membersJson: string }>,
): TornStatsCollectionSnapshot[] {
  return rows.flatMap((row) => {
    try {
      const parsed: unknown = JSON.parse(row.membersJson)
      if (!Array.isArray(parsed)) return []
      const members = parsed.filter((member): member is TornStatsMemberSnapshot =>
        isRecord(member) &&
        typeof member.userId === "string" &&
        /^[1-9]\d*$/.test(member.userId) &&
        (member.battleStats === null || isRecord(member.battleStats)) &&
        isRecord(member.personalStats) &&
        isRecord(member.personalStatSamples),
      )
      return [{
        runId: row.runId,
        scheduledAt: row.scheduledAt,
        capturedAt: row.capturedAt,
        members,
      }]
    } catch {
      return []
    }
  })
}

function withWeeklyBattleStats<T extends { userId: string; name: string }>(
  members: T[],
  snapshots: TornStatsCollectionSnapshot[],
  weekStartAt: string,
  weekEndAt: string,
  nowAt: string,
): Array<T & { battleStats: WeeklyBattleStatsResult }> {
  return members.map((member) => ({
    ...member,
    battleStats: calculateWeeklyBattleStats(
      member.userId,
      snapshots,
      weekStartAt,
      weekEndAt,
      nowAt,
    ),
  }))
}

function rankFactionWeeklyMembers(
  members: WeeklyMemberWithBattleStats[],
  metric: FactionWeeklyRankingMetric,
): Array<WeeklyMemberWithBattleStats & { rank: number | null }> {
  if (metric === "battleStatsGained" || metric === "battleStatsChangePercent") {
    const ranked = rankWeeklyBattleStats(
      members.map((member) => ({
        ...member,
        battleStatsGained: member.battleStats?.battleStatsGained ?? null,
        battleStatsChangePercent: member.battleStats?.battleStatsChangePercent ?? null,
      })),
      metric,
    )
    return sortRankedWeeklyMembers(ranked.map(({ battleStatsRank, ...member }) => ({ ...member, rank: battleStatsRank })))
  }
  const ranks = new Map(rankWeeklyMembers(members, metric).map((member) => [member.userId, member.rank]))
  return sortRankedWeeklyMembers(members.map((member) => ({ ...member, rank: ranks.get(member.userId) ?? null })))
}

function factionWeeklyMetricValue(
  member: WeeklyMemberWithBattleStats,
  metric: FactionWeeklyRankingMetric,
): number | null {
  if (metric === "battleStatsGained") return member.battleStats?.battleStatsGained ?? null
  if (metric === "battleStatsChangePercent") return member.battleStats?.battleStatsChangePercent ?? null
  return metric === "gymEnergy" ? member.gymEnergy : member.metrics[metric]
}

function jsonResponse(body: unknown, status = 200, origin = "null", extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...jsonHeaders, "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST, DELETE, OPTIONS", "access-control-allow-headers": "Authorization, Content-Type, X-Admin-Confirm-Restore", vary: "Origin", ...extraHeaders } })
}
function allowedOrigin(request: Request, env: WorkerEnv): string | null {
  const incoming = request.headers.get("Origin")
  if (!incoming) return "null"
  const configured = env.ALLOWED_ORIGIN?.trim()
  if (configured && configured !== "*" && incoming === configured) return incoming
  try {
    const url = new URL(incoming)
    const isDashboard = url.protocol === "https:" && (/^(?:[a-z0-9-]+\.)?naughty-company-dashboard\.pages\.dev$/.test(url.hostname) || url.hostname === "naughtyfamily.pages.dev")
    const isLocalDev = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1") && url.port === "3000"
    return isDashboard || isLocalDev ? incoming : null
  } catch { return null }
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value) }
function asJson(value: unknown): string { return JSON.stringify(value ?? null) }
function randomToken(): string { const bytes = crypto.getRandomValues(new Uint8Array(32)); return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") }
async function sha256(value: string): Promise<string> { const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)); return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("") }
async function encryptionKey(env: WorkerEnv): Promise<CryptoKey> {
  if (!env.KEY_ENCRYPTION_SECRET || env.KEY_ENCRYPTION_SECRET.length < 32) throw new Error("Key encryption is not configured.")
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.KEY_ENCRYPTION_SECRET))
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
}
async function encryptKey(env: WorkerEnv, value: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(env), new TextEncoder().encode(value))
  return { ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext))), iv: btoa(String.fromCharCode(...iv)) }
}
async function decryptKey(env: WorkerEnv, ciphertext: string, iv: string): Promise<string> {
  const decode = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(iv) }, await encryptionKey(env), decode(ciphertext))
  return new TextDecoder().decode(plaintext)
}

type OrganizationCredentialProvider = "torn" | "tornstats"

async function loadOrganizationCredential(
  env: WorkerEnv,
  factionId: string,
  provider: OrganizationCredentialProvider,
): Promise<string | null> {
  const db = requireDb(env)
  const row = provider === "tornstats"
    ? await db.prepare(
      "SELECT COALESCE(own.ciphertext, inherited.ciphertext) AS ciphertext, COALESCE(own.iv, inherited.iv) AS iv FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' LEFT JOIN organization_credentials own ON own.organization_id = f.organization_id AND own.faction_id = f.faction_id AND own.provider = 'tornstats' AND own.validation_status = 'valid' LEFT JOIN organization_factions primary_f ON primary_f.organization_id = f.organization_id AND primary_f.relationship = 'primary' AND primary_f.status = 'active' LEFT JOIN organization_credentials inherited ON inherited.organization_id = primary_f.organization_id AND inherited.faction_id = primary_f.faction_id AND inherited.provider = 'tornstats' AND inherited.validation_status = 'valid' WHERE f.faction_id = ? AND f.status = 'active' AND (own.ciphertext IS NOT NULL OR (o.organization_type = 'alliance' AND f.relationship = 'sister' AND inherited.ciphertext IS NOT NULL)) LIMIT 1",
    ).bind(factionId).first<{ ciphertext: string; iv: string }>()
    : await db.prepare(
      "SELECT c.ciphertext, c.iv FROM organization_credentials c JOIN organization_factions f ON f.organization_id = c.organization_id AND f.faction_id = c.faction_id JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' WHERE c.faction_id = ? AND c.provider = ? AND f.status = 'active' AND c.validation_status = 'valid' LIMIT 1",
    ).bind(factionId, provider).first<{ ciphertext: string; iv: string }>()
  if (!row) return null
  try { return await decryptKey(env, row.ciphertext, row.iv) } catch { return null }
}

async function isActiveOrganizationFaction(env: WorkerEnv, factionId: string): Promise<boolean> {
  if (!/^[1-9]\d*$/.test(factionId)) return false
  const row = await requireDb(env).prepare(
    "SELECT 1 AS active FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id WHERE f.faction_id = ? AND f.status = 'active' AND o.status = 'active' LIMIT 1",
  ).bind(factionId).first<{ active: number }>()
  return row?.active === 1
}

async function loadActiveOrganizationFactionIds(env: WorkerEnv): Promise<string[]> {
  const rows = await requireDb(env).prepare(
    "SELECT f.faction_id AS factionId FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id WHERE f.status = 'active' AND o.status = 'active' ORDER BY f.faction_id",
  ).all<{ factionId: string }>()
  return Array.from(new Set((rows.results ?? []).map((row) => String(row.factionId)).filter((id) => /^[1-9]\d*$/.test(id))))
}

async function loadFactionDirectoryApiKey(env: WorkerEnv, factionId: string): Promise<string | null> {
  if (factionId === NAUGHTY_SOULS_FACTION_ID) {
    const legacyKey = workerServiceTornApiKey(env)
    if (legacyKey) return legacyKey
  }
  return loadOrganizationCredential(env, factionId, "torn")
}

async function saveOrganizationCredential(
  env: WorkerEnv,
  values: {
    organizationId: string
    factionId: string
    provider: OrganizationCredentialProvider
    apiKey: string
    playerId: string
  },
): Promise<void> {
  const encrypted = await encryptKey(env, values.apiKey)
  const now = new Date().toISOString()
  await requireDb(env).prepare(
    "INSERT INTO organization_credentials (organization_id, faction_id, provider, ciphertext, iv, last_four, validation_status, last_validated_at, last_error, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'valid', ?, NULL, ?, ?, ?) ON CONFLICT(organization_id, faction_id, provider) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, validation_status = 'valid', last_validated_at = excluded.last_validated_at, last_error = NULL, created_by = excluded.created_by, updated_at = excluded.updated_at",
  ).bind(
    values.organizationId, values.factionId, values.provider, encrypted.ciphertext, encrypted.iv,
    values.apiKey.slice(-4), now, values.playerId, now, now,
  ).run()
}
function requireDb(env: WorkerEnv): D1Database {
  if (!env.DB) throw new Error("Persistent storage is not configured.")
  return withDailySnapshotReadCache(env.DB, env.NCD_DAILY_CACHE_NAMESPACE, env.NCD_DAILY_READ_CACHE)
}
async function readAdminSetting(env: WorkerEnv, key: string): Promise<unknown> {
  const row = await requireDb(env).prepare("SELECT value_json FROM admin_settings WHERE setting_key = ?").bind(key).first<{ value_json: string }>()
  if (!row) return undefined
  try { return JSON.parse(row.value_json) as unknown } catch { return undefined }
}
async function readAdminBoolean(env: WorkerEnv, key: string, fallback: boolean): Promise<boolean> {
  const value = await readAdminSetting(env, key)
  return typeof value === "boolean" ? value : fallback
}
async function verifyFactionMembershipWithKey(apiKey: string): Promise<string> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await trackedTornFetch("login-faction-membership", "https://api.torn.com/v2/user/faction", {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    })
    const payload: unknown = await response.json().catch(() => null)
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || error) {
      const code = typeof error?.code === "number" ? error.code : undefined
      throw Object.assign(new Error(code === 5 ? "Torn rate limit reached while checking faction membership." : code === 9 ? "Torn's API is currently disabled." : "Could not refresh current faction membership."), { status: code === 5 || code === 8 || code === 14 ? 429 : code === 9 ? 503 : 502 })
    }
    const faction = isRecord(payload) && isRecord(payload.faction) ? payload.faction : null
    const id = faction?.id ?? (isRecord(payload) ? payload.faction_id : undefined)
    if ((typeof id !== "number" && typeof id !== "string") || !/^\d+$/.test(String(id))) return ""
    return String(id)
  } finally { clearTimeout(timeout) }
}

async function revalidateFactionMembershipBatch(env: WorkerEnv, scheduledTime: number, batchSize = 5): Promise<number> {
  if (!env.DB) return 0
  const db = requireDb(env)
  const checkedBefore = new Date(scheduledTime - 30 * 60 * 1000).toISOString()
  const retryBefore = checkedBefore
  const candidates = await db.prepare(
    "SELECT p.player_id AS playerId, p.faction_id AS factionId, p.membership_check_status AS membershipCheckStatus FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE p.faction_id IN (SELECT f.faction_id FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' WHERE f.status = 'active') AND st.disabled_at IS NULL AND (p.membership_check_status = 'cleanup_pending' OR ((p.faction_verified_at IS NULL OR p.faction_verified_at < ?) AND (p.membership_check_attempted_at IS NULL OR p.membership_check_attempted_at < ?))) ORDER BY CASE WHEN p.membership_check_status = 'cleanup_pending' THEN 0 ELSE 1 END, COALESCE(p.membership_check_attempted_at, p.faction_verified_at, p.created_at) ASC LIMIT ?"
  ).bind(checkedBefore, retryBefore, Math.max(1, Math.min(10, batchSize))).all<{ playerId: string; factionId: string; membershipCheckStatus: string | null }>()
  let checked = 0
  for (const candidate of candidates.results ?? []) {
    const playerId = String(candidate.playerId)
    const retryCleanup = candidate.membershipCheckStatus === "cleanup_pending"
    const attemptTime = Date.now()
    const attemptedAt = new Date(attemptTime).toISOString()
    const claimBefore = new Date(attemptTime - 5 * 60 * 1000).toISOString()
    const claim = await db.prepare("UPDATE players SET membership_check_attempted_at = ?, membership_check_status = 'checking' WHERE player_id = ? AND (membership_check_status = 'cleanup_pending' OR membership_check_attempted_at IS NULL OR membership_check_attempted_at < ?)")
      .bind(attemptedAt, playerId, claimBefore).run()
    // The cron candidate list can race with an authenticated request or another
    // scheduler invocation. Only the request that atomically claims this
    // member's check window may contact Torn.
    if (Number(claim.meta?.changes ?? 0) < 1) continue
    const apiKey = await savedKey(env, playerId).catch(() => null)
    if (!apiKey) {
      if (retryCleanup) {
        await db.prepare("UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?")
          .bind(playerId).run().catch(() => undefined)
      } else {
        await db.prepare("UPDATE players SET membership_check_status = 'unavailable' WHERE player_id = ? AND membership_check_attempted_at = ?")
          .bind(playerId, attemptedAt).run().catch(() => undefined)
      }
      continue
    }
    try {
      if (checked > 0) await new Promise((resolve) => setTimeout(resolve, 800))
      const factionId = await verifyFactionMembershipWithKey(apiKey)
      checked++
      if (factionId !== candidate.factionId) {
        try {
          if (candidate.factionId === NAUGHTY_SOULS_FACTION_ID) {
            await removeDepartedFactionAccess(env, playerId)
          } else {
            await cleanupDepartedOrganizationFactionAccess(env, playerId, candidate.factionId)
          }
        } catch {
          // A confirmed departure is not an outage. Keep the old tenant
          // session fail-closed and retry only the faction-scoped cleanup.
          await db.prepare("UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?")
            .bind(playerId).run().catch(() => undefined)
          continue
        }
      }
      const verifiedAt = new Date().toISOString()
      await db.prepare("UPDATE players SET faction_id = ?, faction_verified_at = ?, membership_check_attempted_at = ?, membership_check_status = NULL, updated_at = ? WHERE player_id = ?")
        .bind(factionId || null, verifiedAt, verifiedAt, verifiedAt, playerId).run()
    } catch {
      // Torn network/rate-limit failures are not proof of faction departure.
      // But they must never erase a previously confirmed, pending departure.
      if (retryCleanup) {
        await db.prepare("UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?")
          .bind(playerId).run().catch(() => undefined)
      } else {
        await db.prepare("UPDATE players SET membership_check_status = 'unavailable' WHERE player_id = ? AND membership_check_attempted_at = ?")
          .bind(playerId, attemptedAt).run().catch(() => undefined)
      }
      continue
    }
  }
  return checked
}

const authenticationByRequest = new WeakMap<Request, { database: D1Database; result: Promise<Session | null> }>()

function authenticate(request: Request, env: WorkerEnv): Promise<Session | null> {
  if (!env.DB) return Promise.resolve(null)
  const cached = authenticationByRequest.get(request)
  if (cached?.database === env.DB) return cached.result
  const result = authenticateUncached(request, env)
  authenticationByRequest.set(request, { database: env.DB, result })
  return result
}

async function authenticateUncached(request: Request, env: WorkerEnv): Promise<Session | null> {
  const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!token || !env.DB) return null
  const hash = await sha256(token)
  const session = await loadSessionAccess<Session & SessionAccessMetadata>(
    requireDb(env), hash, Math.floor(Date.now() / 1000),
  )
  if (!session || sessionAccessIsDenied(session)) return null
  const normalizedSession = { ...session, is_admin: isBuiltInPortalAdministrator(session.player_id) ? 1 : Number(session.is_admin ?? 0) }

  // D1 rows on the migrated schema always include faction fields. Undefined is
  // tolerated only by lightweight legacy test doubles.
  if (session.faction_id !== undefined || session.faction_verified_at !== undefined) {
    const factionId = typeof session.faction_id === "string" ? session.faction_id : ""
    if (!/^[1-9]\d*$/.test(factionId)) return null
    const nowMs = Date.now()
    const ageMs = session.faction_verified_at ? nowMs - Date.parse(session.faction_verified_at) : Number.POSITIVE_INFINITY
    const fresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 5 * 60 * 1000
    const retryCleanup = session.membership_check_status === "cleanup_pending"
    if (!fresh || retryCleanup) {
      const apiKey = await savedKey(env, session.player_id)
      if (!apiKey) return null

      // A confirmed departure whose cleanup failed must never use outage grace.
      // It can only recover through another successful check and cleanup.
      const attemptAgeMs = session.membership_check_attempted_at
        ? nowMs - Date.parse(session.membership_check_attempted_at)
        : Number.POSITIVE_INFINITY
      const attemptedRecently = Number.isFinite(attemptAgeMs) && attemptAgeMs >= 0 && attemptAgeMs <= 5 * 60 * 1000
      if (attemptedRecently && session.membership_check_status === "unavailable") {
        if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 15 * 60 * 1000) return null
      } else if (attemptedRecently && !retryCleanup) {
        // 'checking' means another request or sweep owns the claim. Unknown
        // legacy state also fails closed rather than assuming an outage.
        return null
      } else {
        const attemptedAt = new Date(nowMs).toISOString()
        const claimBefore = new Date(nowMs - 5 * 60 * 1000).toISOString()
        const claim = await requireDb(env).prepare(
          "UPDATE players SET membership_check_attempted_at = ?, membership_check_status = 'checking' WHERE player_id = ? AND (membership_check_status = 'cleanup_pending' OR membership_check_attempted_at IS NULL OR membership_check_attempted_at < ?)",
        ).bind(attemptedAt, session.player_id, claimBefore).run()
        if (Number(claim.meta?.changes ?? 0) < 1) {
          // Another request or the scheduled sweep claimed this check window.
          // Only an already-recorded genuine outage may use bounded grace.
          if (
            session.membership_check_status !== "unavailable" ||
            !Number.isFinite(ageMs) || ageMs < 0 || ageMs > 15 * 60 * 1000
          ) return null
        } else {
          let currentFactionId = ""
          let verified = true
          try {
            currentFactionId = await verifyFactionMembershipWithKey(apiKey)
          } catch {
            if (retryCleanup) {
              await requireDb(env).prepare(
                "UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?",
              ).bind(session.player_id).run().catch(() => undefined)
              return null
            }
            await requireDb(env).prepare(
              "UPDATE players SET membership_check_status = 'unavailable' WHERE player_id = ? AND membership_check_attempted_at = ?",
            ).bind(session.player_id, attemptedAt).run().catch(() => undefined)
            // Grace is tied to the last successful verification, never to the
            // attempted check timestamp. It is bounded for every tenant.
            if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 15 * 60 * 1000) return null
            normalizedSession.membership_check_attempted_at = attemptedAt
            normalizedSession.membership_check_status = "unavailable"
            currentFactionId = factionId
            verified = false
          }

          if (currentFactionId !== factionId) {
            // Departure is authoritative. Only the original Naughty Souls
            // tenant owns legacy faction-shared data that needs departure cleanup.
            if (factionId === NAUGHTY_SOULS_FACTION_ID) {
              try {
                await removeDepartedFactionAccess(env, session.player_id)
              } catch {
                await requireDb(env).prepare(
                  "UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?",
                ).bind(session.player_id).run().catch(() => undefined)
                return null
              }
            }
            const verifiedAt = new Date().toISOString()
            await requireDb(env).prepare(
              "UPDATE players SET faction_id = ?, faction_verified_at = ?, membership_check_attempted_at = ?, membership_check_status = NULL, updated_at = ? WHERE player_id = ?",
            ).bind(currentFactionId || null, verifiedAt, attemptedAt, verifiedAt, session.player_id).run()
            return null
          }

          if (verified) {
            const verifiedAt = new Date().toISOString()
            await requireDb(env).prepare(
              "UPDATE players SET faction_id = ?, faction_verified_at = ?, membership_check_attempted_at = ?, membership_check_status = NULL, updated_at = ? WHERE player_id = ?",
            ).bind(factionId, verifiedAt, attemptedAt, verifiedAt, session.player_id).run()
            normalizedSession.faction_id = factionId
            normalizedSession.faction_verified_at = verifiedAt
            normalizedSession.membership_check_attempted_at = attemptedAt
            normalizedSession.membership_check_status = null
          }
        }
      }
    }
  }
  return normalizedSession
}
async function validateTornKey(apiKey: string): Promise<{ id: string; name: string; factionId: string; factionName: string }> {
  if (!apiKey || apiKey.length > 256 || /\s/.test(apiKey)) throw new Error("Enter a valid Torn API key.")
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    const headers = { Authorization: `ApiKey ${apiKey}`, Accept: "application/json" }
    const profileResponse = await trackedTornFetch("portal-key-profile-validation", "https://api.torn.com/v2/user/profile", { headers, signal: controller.signal })
    const profilePayload: unknown = await profileResponse.json().catch(() => null)
    if (!profileResponse.ok || (isRecord(profilePayload) && isRecord(profilePayload.error))) {
      const error = isRecord(profilePayload) && isRecord(profilePayload.error) ? profilePayload.error : null
      const code = typeof error?.code === "number" ? error.code : undefined
      const status = code === 2 ? 401 : code === 3 ? 403 : code === 5 || code === 8 || code === 14 ? 429 : code === 9 ? 503 : profileResponse.status >= 500 ? 502 : 401
      throw Object.assign(new Error(code === 2 ? "That Torn API key is invalid." : code === 3 ? "This Torn API key does not have profile access." : code === 5 || code === 8 || code === 14 ? "Torn rate limit reached. Try again shortly." : code === 9 ? "Torn's API is currently disabled." : "Could not verify this Torn API key."), { status })
    }
    const profile = isRecord(profilePayload) && isRecord(profilePayload.profile) ? profilePayload.profile : null
    const id = profile?.id ?? profile?.player_id
    const name = profile?.name
    if ((typeof id !== "number" && typeof id !== "string") || !/^\d+$/.test(String(id)) || Number(id) <= 0 || typeof name !== "string" || !name.trim()) throw Object.assign(new Error("Torn returned an unexpected player profile."), { status: 502 })

    // Validate faction membership server-side before saving the key or creating a session.
    const factionResponse = await trackedTornFetch("portal-key-faction-validation", "https://api.torn.com/v2/user/faction", { headers, signal: controller.signal })
    const factionPayload: unknown = await factionResponse.json().catch(() => null)
    if (!factionResponse.ok || (isRecord(factionPayload) && isRecord(factionPayload.error))) {
      const error = isRecord(factionPayload) && isRecord(factionPayload.error) ? factionPayload.error : null
      const code = typeof error?.code === "number" ? error.code : undefined
      const status = code === 2 ? 401 : code === 3 ? 403 : code === 5 || code === 8 || code === 14 ? 429 : code === 9 ? 503 : factionResponse.status >= 500 ? 502 : 502
      throw Object.assign(new Error(code === 3 ? "The API key needs faction access so Naughty Souls membership can be verified. Use a limited-access key that includes faction access." : code === 5 || code === 8 || code === 14 ? "Torn request limit reached. Retry after the limit resets." : code === 9 ? "Torn's API is currently disabled. Please retry when service is restored." : "We could not verify your Naughty Souls membership with Torn. Please check your key permissions and try again."), { status })
    }
    const faction = isRecord(factionPayload) && isRecord(factionPayload.faction) ? factionPayload.faction : null
    const factionId = faction?.id ?? (isRecord(factionPayload) ? factionPayload.faction_id : undefined)
    const factionName = faction?.name
    if ((typeof factionId !== "number" && typeof factionId !== "string") || !/^[1-9]\d*$/.test(String(factionId))) {
      throw Object.assign(new Error("Your Torn account must currently belong to a faction to use this portal."), { status: 403 })
    }
    return {
      id: String(id),
      name: name.trim().slice(0, 100),
      factionId: String(factionId),
      factionName: typeof factionName === "string" && factionName.trim()
        ? factionName.trim().slice(0, 100)
        : "Faction #" + String(factionId),
    }
  } finally { clearTimeout(timeout) }
}
async function verifyFactionApiKeyAccess(
  env: WorkerEnv,
  apiKey: string,
  factionId: string,
  validatedPlayer?: { id: string; name: string; factionId: string; factionName: string },
): Promise<{ playerId: string; playerName: string; factionName: string }> {
  const player = validatedPlayer ?? await validateTornKey(apiKey)
  if (player.factionId !== factionId) {
    throw Object.assign(new Error("The submitted Torn key belongs to a different faction."), { status: 403 })
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    const permissionResponse = await trackedTornFetch(
      "organization-faction-key-permission-validation",
      "https://api.torn.com/v2/key/info",
      { headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" }, signal: controller.signal },
      privateLiveFetcher(env),
      player.id,
    )
    const permissionPayload: unknown = await permissionResponse.json().catch(() => null)
    const permissionError = isRecord(permissionPayload) && isRecord(permissionPayload.error) ? permissionPayload.error : null
    if (!permissionResponse.ok || permissionError) {
      throw Object.assign(new Error(
        typeof permissionError?.code === "number" && permissionError.code === 2
          ? "The submitted Torn API key is invalid."
          : "Could not verify the submitted Torn API key's faction permissions with Torn.",
      ), { status: permissionError ? 403 : permissionResponse.status >= 500 ? 502 : 403 })
    }
    const permission = evaluateFactionApiPermissions(permissionPayload, player.id, factionId)
    if (permission !== "authorized") {
      const message = permission === "different_player"
        ? "The Torn key-info response did not match the validated key owner."
        : permission === "different_faction"
          ? "The submitted Torn API key belongs to a different faction."
          : permission === "missing_faction_access"
            ? "This Torn API key does not have faction API permissions. Grant faction API access to the key in Torn's API settings."
            : permission === "missing_members_selection"
              ? "This Torn API key must include the Faction → Members selection as well as faction API access."
              : "Torn returned incomplete key permission information. Refresh the key permissions and try again."
      throw Object.assign(new Error(message), { status: 403 })
    }

    // Keep the current-roster check, but do not use faction position names as
    // an authorization proxy. Torn's key-info permission flag is authoritative.
    const rosterResponse = await trackedTornFetch(
      "organization-faction-membership-validation",
      "https://api.torn.com/v2/faction/" + encodeURIComponent(factionId) + "/members",
      { headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" }, signal: controller.signal },
      privateLiveFetcher(env),
      player.id,
    )
    const rosterPayload: unknown = await rosterResponse.json().catch(() => null)
    const rosterError = isRecord(rosterPayload) && isRecord(rosterPayload.error) ? rosterPayload.error : null
    if (!rosterResponse.ok || rosterError) {
      throw Object.assign(new Error(
        typeof rosterError?.code === "number" && rosterError.code === 3
          ? "This Torn API key must be allowed to read faction members."
          : "Could not verify current faction membership with the submitted Torn API key.",
      ), { status: rosterError ? 403 : rosterResponse.status >= 500 ? 502 : 403 })
    }
    const root = isRecord(rosterPayload) && isRecord(rosterPayload.faction) ? rosterPayload.faction : isRecord(rosterPayload) ? rosterPayload : {}
    const rawMembers = root.members
    const members = Array.isArray(rawMembers)
      ? rawMembers
      : isRecord(rawMembers)
        ? Object.entries(rawMembers).map(([id, value]) => isRecord(value) ? { id, ...value } : value)
        : []
    const member = members.find((value) =>
      isRecord(value) && String(value.id ?? value.player_id ?? "") === player.id,
    )
    if (!isRecord(member)) {
      throw Object.assign(new Error("The Torn key owner is not present in the target faction's current member list."), { status: 403 })
    }
    return { playerId: player.id, playerName: player.name, factionName: player.factionName }
  } finally {
    clearTimeout(timeout)
  }
}

async function saveKey(env: WorkerEnv, playerId: string, apiKey: string): Promise<void> {
  const encrypted = await encryptKey(env, apiKey)
  const now = new Date().toISOString()
  await requireDb(env).prepare("INSERT INTO api_keys (player_id, ciphertext, iv, last_four, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, updated_at = excluded.updated_at").bind(playerId, encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), now, now).run()
}
async function savedKey(env: WorkerEnv, playerId: string): Promise<string | null> {
  const row = await requireDb(env).prepare("SELECT ciphertext, iv FROM api_keys WHERE player_id = ?").bind(playerId).first<{ ciphertext: string; iv: string }>()
  return row ? decryptKey(env, row.ciphertext, row.iv) : null
}
type PortalConsentRecord = {
  consentVersion?: string
  policyVersion?: string
  apiKeyUsageAccepted?: number
  apiKeyConsentFingerprint?: string | null
}
async function currentPortalApiKeyFingerprint(env: WorkerEnv, playerId: string): Promise<string | null> {
  // Hash the encrypted credential envelope rather than decrypting the key on
  // each portal request. A replacement produces a new ciphertext/IV pair.
  // Keep this metadata lookup distinct from savedKey(), which decrypts the
  // credential only for routes that actually need to make a member Torn call.
  const row = await requireDb(env).prepare(
    "SELECT ciphertext, iv FROM api_keys WHERE player_id = ? AND ciphertext IS NOT NULL AND iv IS NOT NULL",
  ).bind(playerId).first<{ ciphertext: string; iv: string }>()
  if (!row?.ciphertext || !row?.iv) return null
  return sha256(playerId + ":" + row.ciphertext + ":" + row.iv)
}
async function portalConsentIsCurrent(env: WorkerEnv, playerId: string, consent: PortalConsentRecord | null): Promise<boolean> {
  if (
    consent?.consentVersion !== PORTAL_CONSENT_VERSION ||
    consent?.policyVersion !== PORTAL_POLICY_VERSION ||
    Number(consent.apiKeyUsageAccepted) !== 1 ||
    !consent.apiKeyConsentFingerprint
  ) return false
  const currentFingerprint = await currentPortalApiKeyFingerprint(env, playerId)
  // A primary-key replacement changes the encrypted envelope and requires a
  // fresh acknowledgement before any gated member endpoint becomes available.
  return currentFingerprint !== null && consent.apiKeyConsentFingerprint === currentFingerprint
}

type PrivateDataVisibility = "self" | "faction_access" | "faction_members"

function normalizePrivateDataVisibility(value: unknown): PrivateDataVisibility {
  return value === "faction_access" || value === "faction_members" ? value : "self"
}

/**
 * Return whether the viewer's own saved Torn key currently has faction API
 * access. This is the source of truth for the leadership/staff/council tier.
 * Cache valid results against the encrypted primary-key fingerprint, and fail
 * closed if Torn cannot confirm the permission.
 */
async function memberHasFactionApiAccess(env: WorkerEnv, playerId: string): Promise<boolean> {
  const db = requireDb(env)
  try {
    const fingerprint = await currentPortalApiKeyFingerprint(env, playerId)
    if (!fingerprint) return false
    const cached = await db.prepare(
      "SELECT key_fingerprint AS keyFingerprint, faction_access AS factionAccess, validated_at AS validatedAt FROM portal_member_key_capabilities WHERE player_id = ?",
    ).bind(playerId).first<{ keyFingerprint: string; factionAccess: number; validatedAt: string }>()
    const validatedAt = cached?.validatedAt ? Date.parse(cached.validatedAt) : Number.NaN
    if (cached?.keyFingerprint === fingerprint && Number.isFinite(validatedAt) && Date.now() - validatedAt < 15 * 60 * 1000) {
      return Number(cached.factionAccess) === 1
    }

    const apiKey = await savedKey(env, playerId)
    if (!apiKey) return false
    const fetcher = privateLiveFetcher(env)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    let response: Response
    let payload: unknown
    try {
      response = await trackedTornFetch("private-data-visibility-key-info", "https://api.torn.com/v2/key/info", {
        headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
        signal: controller.signal,
      }, fetcher, playerId)
      payload = await response.json().catch(() => null)
    } finally {
      clearTimeout(timeout)
    }

    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || error) return false
    const root = isRecord(payload) && isRecord(payload.info) ? payload.info : null
    const owner = isRecord(root?.user) ? root.user.id : undefined
    if (String(owner ?? "") !== playerId) return false
    const access = isRecord(root?.access) ? root.access : null
    const factionAccess = root?.faction === true || access?.faction === true
    const now = new Date().toISOString()
    await db.prepare(
      "INSERT INTO portal_member_key_capabilities (player_id, key_fingerprint, faction_access, validated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET key_fingerprint = excluded.key_fingerprint, faction_access = excluded.faction_access, validated_at = excluded.validated_at",
    ).bind(playerId, fingerprint, factionAccess ? 1 : 0, now).run()
    return factionAccess
  } catch {
    return false
  }
}

async function privateDataVisibilityAllows(env: WorkerEnv, ownerPlayerId: string, viewerPlayerId: string): Promise<boolean> {
  if (ownerPlayerId === viewerPlayerId) return true
  const preference = await requireDb(env).prepare(
    "SELECT private_data_visibility AS visibility FROM portal_user_consents WHERE player_id = ?",
  ).bind(ownerPlayerId).first<{ visibility: string }>()
  const visibility = normalizePrivateDataVisibility(preference?.visibility)
  if (visibility === "faction_members") return true
  if (visibility === "faction_access") return memberHasFactionApiAccess(env, viewerPlayerId)
  return false
}

/** Remove feature registrations tied to an older portal credential while retaining user data/history. */
async function invalidateMemberKeyDependents(env: WorkerEnv, playerId: string, previousPortalKey?: string | null): Promise<void> {
  const db = requireDb(env)
  const now = new Date().toISOString()
  await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM portal_member_key_capabilities WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM member_battle_stats_snapshots WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("UPDATE halloween_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE player_id = ? AND status IN ('queued', 'running')")
    .bind("The member's portal API key changed or was removed. Re-enable historical collection with the current key.", now, playerId).run()
  await db.prepare("DELETE FROM christmas_town_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE player_id = ? AND status IN ('queued', 'running')")
    .bind("The member's portal API key changed or was removed. Re-enable Christmas Town history with the current key.", now, playerId).run()
  await db.prepare("DELETE FROM gym_training_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("UPDATE gym_training_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE player_id = ? AND status IN ('queued', 'running')")
    .bind("The member's portal API key changed or was removed. Re-enable gym training history with the current key.", now, playerId).run()

  // Secondary company keys are independent member-owned credentials. Remove
  // only per-company/legacy copies that contain the old primary portal key.
  if (previousPortalKey) {
    const legacyCompanyKey = await savedCompanyKey(env, playerId).catch(() => null)
    if (legacyCompanyKey === previousPortalKey) {
      await db.prepare("DELETE FROM company_keys WHERE player_id = ?").bind(playerId).run()
    }
    const companyKeys = await db.prepare("SELECT company_id, ciphertext, iv FROM company_api_keys WHERE player_id = ?")
      .bind(playerId).all<{ company_id: string; ciphertext: string; iv: string }>()
    for (const row of companyKeys.results ?? []) {
      const storedKey = await decryptKey(env, row.ciphertext, row.iv).catch(() => null)
      if (storedKey === previousPortalKey) {
        await db.prepare("DELETE FROM company_api_keys WHERE player_id = ? AND company_id = ?")
          .bind(playerId, String(row.company_id)).run()
      }
    }
  }
}

async function claimPrivateLiveRequest(env: WorkerEnv, playerId: string, nowMs = Date.now()): Promise<boolean> {
  const now = new Date(nowMs).toISOString()
  const retryBefore = new Date(nowMs - 30 * 1000).toISOString()
  const result = await requireDb(env).prepare(
    "INSERT INTO member_private_live_api_throttles (player_id, last_attempt_at) VALUES (?, ?) ON CONFLICT(player_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at WHERE member_private_live_api_throttles.last_attempt_at <= ?"
  ).bind(playerId, now, retryBefore).run()
  return Number(result.meta?.changes ?? 0) > 0
}

function privateLiveFetcher(env: WorkerEnv): typeof fetch {
  // Staging binds a sanitized synthetic Torn Worker. Production has no fixture
  // binding and always uses the official Torn API origin.
  return env.TORN_API_FIXTURE
    ? env.TORN_API_FIXTURE.fetch.bind(env.TORN_API_FIXTURE) as typeof fetch
    : fetch.bind(globalThis)
}

async function fetchPrivateLiveSelection(env: WorkerEnv, apiKey: string, selection: "bars" | "cooldowns" | "networth"): Promise<unknown> {
  const fetcher = privateLiveFetcher(env)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await trackedTornFetch("private-live-" + selection, "https://api.torn.com/v2/user/" + selection, {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    }, fetcher)
    const payload: unknown = await response.json().catch(() => null)
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || error) {
      const code = typeof error?.code === "number" ? error.code : undefined
      const status = code === 2 || code === 18 ? 401
        : code === 5 || code === 8 || code === 14 ? 429
        : code === 7 || code === 10 || code === 13 || code === 16 ? 403
        : code === 9 || code === 17 ? 503
        : code === 3 || code === 4 || code === 6 ? 400
        : response.status >= 500 ? 502 : 502
      const message = code === 2 ? "The private live Torn API key is invalid."
        : code === 3 || code === 4 ? "Torn rejected the requested private live selection. Check the selection and try again."
        : code === 5 ? "Torn rate limit reached. Wait before refreshing your private live data."
        : code === 7 ? "Torn denied this owner-only data selection for the submitted request."
        : code === 10 ? "The key owner is in federal jail. Your saved key and last successful snapshot were retained."
        : code === 13 ? "Torn temporarily disabled this key because its owner has been inactive. Your last successful snapshot was retained."
        : code === 14 ? "Torn's daily API read limit has been reached. Your key and last successful snapshot were retained."
        : code === 16 ? "This key does not have permission for the requested private Torn selection."
        : code === 18 ? "This Torn API key has been paused by its owner."
        : code === 9 ? "Torn's API is currently disabled. Try again when service is restored."
        : code === 17 ? "Torn reported a temporary backend error. Your last successful snapshot was retained."
        : "Torn could not provide the requested private live data."
      throw new TornApiClientError(message, { status, code })
    }
    return payload
  } catch (error) {
    if (error instanceof TornApiClientError) throw error
    if (error instanceof Error && error.name === "AbortError") {
      throw new TornApiClientError("Torn's private live API request timed out.", { status: 504 })
    }
    throw new TornApiClientError("Could not reach Torn to refresh private live data.", { status: 502 })
  } finally { clearTimeout(timeout) }
}

async function validatePrivateLiveKeyOwner(env: WorkerEnv, apiKey: string, playerId: string): Promise<void> {
  const fetcher = privateLiveFetcher(env)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await trackedTornFetch("private-live-key-validation", "https://api.torn.com/v2/key/info", {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    }, fetcher, playerId)
    const payload: unknown = await response.json().catch(() => null)
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || error) {
      const code = typeof error?.code === "number" ? error.code : undefined
      const status = code === 2 ? 401 : code === 5 || code === 8 || code === 14 ? 429 : code === 9 ? 503 : response.status >= 500 ? 502 : 400
      throw new TornApiClientError(code === 5 || code === 8 || code === 14 ? "Torn rate limit reached while validating your private live key." : code === 9 ? "Torn's API is currently disabled." : "Torn could not validate this private live API key.", { status, code })
    }
    const root = isRecord(payload) && isRecord(payload.info) ? payload.info : null
    const owner = isRecord(root?.user) ? root.user.id : isRecord(payload) && isRecord(payload.user) ? payload.user.id : undefined
    if (String(owner ?? "") !== playerId) {
      throw new TornApiClientError("That key belongs to a different Torn player. Connect a key created on your own account.", { status: 403 })
    }
  } catch (error) {
    if (error instanceof TornApiClientError) throw error
    if (error instanceof Error && error.name === "AbortError") {
      throw new TornApiClientError("Torn's key validation request timed out.", { status: 504 })
    }
    throw new TornApiClientError("Could not reach Torn to validate your private live key.", { status: 502 })
  } finally { clearTimeout(timeout) }
}

async function fetchPrivateLiveBase(env: WorkerEnv, apiKey: string): Promise<{ bars: ReturnType<typeof parsePrivateLiveBars>; cooldowns: ReturnType<typeof parsePrivateLiveCooldowns> }> {
  const [barsPayload, cooldownsPayload] = await Promise.all([
    fetchPrivateLiveSelection(env, apiKey, "bars"),
    fetchPrivateLiveSelection(env, apiKey, "cooldowns"),
  ])
  return {
    bars: parsePrivateLiveBars(barsPayload),
    cooldowns: parsePrivateLiveCooldowns(cooldownsPayload),
  }
}

function privateLiveSafeError(error: unknown): { status: number; message: string; code?: number } {
  if (error instanceof TornApiClientError) return { status: error.status, message: error.message, code: error.code }
  if (error instanceof Error && /Torn did not return|Torn returned/.test(error.message)) {
    return { status: 502, message: error.message }
  }
  return { status: 502, message: "Private live collection failed. The previous successful snapshot has been retained." }
}

function privateLiveKeyMustBeRevoked(error: unknown): boolean {
  // Permanently invalid keys, owner-paused keys, or keys that have lost the
  // required private selections are disconnected. Temporary owner states
  // (federal jail/inactivity), rate limits and API outages retain the key and
  // the last known snapshot until the member explicitly retries.
  return error instanceof TornApiClientError && [2, 16, 18].includes(Number(error.code))
}

function safeStoredJson(value: unknown): unknown {
  if (typeof value !== "string") return null
  try { return JSON.parse(value) as unknown } catch { return null }
}

type FactionPerformanceRunRow = {
  runId: string
  factionId: string
  collectionKind: "roster" | "personalstats" | "gym_energy"
  status: "queued" | "running" | "completed" | "partial" | "failed"
  scheduledAt: string
  targetUserIdsJson: string | null
  nextIndex: number
  lastEnqueuedAt: string | null
}

type FactionTornStatsRunRow = {
  runId: string
  collectionKey: string
  factionId: string
  status: "queued" | "running" | "completed" | "failed"
  scheduledAt: string
  targetUserIdsJson: string
  nextIndex: number
  membersJson: string
  lastEnqueuedAt: string | null
}

const FACTION_TORNSTATS_QUEUE_KIND = "faction-tornstats-collection"
const FACTION_TORNSTATS_PAGE_SIZE = 5
const FACTION_TORNSTATS_REQUEST_INTERVAL_MS = 800

// Process several historical log pages per Queue delivery. Queue operations are
// charged per message (write/read/delete), so checkpointing each API page would
// burn thousands of daily operations for large backfills.
const HISTORICAL_LOG_PAGES_PER_QUEUE_MESSAGE = 8
const GLOBAL_RANKING_PAGES_PER_QUEUE_MESSAGE = 6
const FACTION_PERFORMANCE_PAGE_SIZE = 5

// Keep the five-minute scheduler for membership revalidation, weekly-boundary
// retries, and seasonal event windows. The persistent history collectors are
// deliberately slower to protect the account-wide D1 row-write budget.
const FIVE_MINUTE_SCHEDULER_TICK_MS = 5 * 60 * 1000
const FACTION_WEEKLY_RETRY_INTERVAL_MS = 15 * 60 * 1000
const FACTION_WEEKLY_RETRY_TICK_INTERVAL =
  FACTION_WEEKLY_RETRY_INTERVAL_MS / FIVE_MINUTE_SCHEDULER_TICK_MS
const FACTION_MEMBERSHIP_REVALIDATION_INTERVAL_MS = 30 * 60 * 1000
const FACTION_MEMBERSHIP_REVALIDATION_TICK_INTERVAL =
  FACTION_MEMBERSHIP_REVALIDATION_INTERVAL_MS / FIVE_MINUTE_SCHEDULER_TICK_MS
const FACTION_ROSTER_COLLECTION_INTERVAL_MS = 60 * 60 * 1000
const FACTION_ROSTER_COLLECTION_TICK_INTERVAL =
  FACTION_ROSTER_COLLECTION_INTERVAL_MS / FIVE_MINUTE_SCHEDULER_TICK_MS
const FACTION_STATS_COLLECTION_INTERVAL_MS = 4 * 60 * 60 * 1000
const FACTION_STATS_COLLECTION_TICK_INTERVAL =
  FACTION_STATS_COLLECTION_INTERVAL_MS / FIVE_MINUTE_SCHEDULER_TICK_MS
const FACTION_PERFORMANCE_QUEUE_KIND = "faction-performance-collection"
const FACTION_BATTLE_STATS_QUEUE_KIND = "faction-battle-stats-collection"
const TORNSTATS_REQUEST_INTERVAL_MS = 1100
const TORNSTATS_MAX_SPY_AGE_SECONDS = 7 * 24 * 60 * 60
const TORNSTATS_PERSONAL_STATS_MAX_AGE_SECONDS = 24 * 60 * 60
const TORN_V2_PERSONAL_STATS_FALLBACK_INTERVAL_MS = 5000
const TORNSTATS_MEMBERS_PER_QUEUE_MESSAGE = 4
const FACTION_STATS_QUEUE_KIND = "faction-stats-collection"

type FactionBattleStatsRunRow = {
  runId: string
  factionId: string
  boundaryAt: string
  targetUserIdsJson: string
  nextIndex: number
  availableCount: number
  partialCount: number
  unavailableCount: number
  status: "queued" | "running" | "completed" | "partial" | "failed"
  lastEnqueuedAt: string | null
  factionPersonalStatsJson: string | null
  factionPersonalStatsFetchedAt: string | null
}

function factionCollectionSafeError(error: unknown): { summary: string; tornCode: number | null } {
  if (error instanceof Error && (
    error.message === "Faction performance collection exhausted its queue retries." ||
    error.message === "Faction stats collection exhausted its queue retries."
  )) {
    return { summary: error.message, tornCode: null }
  }
  if (error instanceof TornStatsApiError) {
    return { summary: error.message, tornCode: null }
  }
  if (error instanceof TornApiClientError) {
    return {
      summary: error.code === undefined ? "Torn API request failed." : `Torn API error ${error.code}.`,
      tornCode: typeof error.code === "number" ? error.code : null,
    }
  }
  return { summary: "Collection failed due to an upstream or storage error.", tornCode: null }
}

async function finishFactionPerformanceRun(
  env: WorkerEnv,
  run: FactionPerformanceRunRow,
  status: "completed" | "partial",
  capturedAt: string,
  error: string | null = null,
): Promise<void> {
  const now = new Date().toISOString()
  const db = requireDb(env)
  const finishRun = db.prepare(
    "UPDATE faction_performance_collection_runs SET status = ?, completed_at = ?, last_error = ?, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'partial', 'failed')"
  ).bind(status, now, error, now, run.runId)
  // A partial capture is not a last fully successful collection. Preserve
  // the previous last_success_at while still recording this run and its error.
  const updateState = db.prepare(
    "INSERT INTO faction_performance_collection_state (faction_id, collection_kind, last_success_at, last_run_id, last_error, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(faction_id, collection_kind) DO UPDATE SET last_success_at = COALESCE(excluded.last_success_at, faction_performance_collection_state.last_success_at), last_run_id = excluded.last_run_id, last_error = excluded.last_error, updated_at = excluded.updated_at"
  ).bind(run.factionId, run.collectionKind, status === "completed" ? capturedAt : null, run.runId, error, now)
  if (db.batch) {
    // D1 batch is transactional: a state-write failure must roll back the
    // terminal run status so the retried queue message can finish both writes.
    await db.batch([finishRun, updateState])
  } else {
    // Lightweight test doubles may expose only prepare(). Production D1 always
    // supports batch(), which keeps the success marker and run state atomic.
    await finishRun.run()
    await updateState.run()
  }
}

async function markFactionPerformanceRunFailed(env: WorkerEnv, runId: string, error: unknown): Promise<void> {
  if (!env.DB) return
  const safe = factionCollectionSafeError(error)
  const now = new Date().toISOString()
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT faction_id AS factionId, collection_kind AS collectionKind, status FROM faction_performance_collection_runs WHERE run_id = ?"
  ).bind(runId).first<{ factionId: string; collectionKind: FactionPerformanceRunRow["collectionKind"]; status: FactionPerformanceRunRow["status"] }>()
  if (!run || run.status === "completed" || run.status === "partial" || run.status === "failed") return

  const failRun = db.prepare(
    "UPDATE faction_performance_collection_runs SET status = 'failed', completed_at = ?, last_error = ?, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'partial', 'failed')"
  ).bind(now, safe.summary, now, runId)
  const failState = db.prepare(
    "INSERT INTO faction_performance_collection_state (faction_id, collection_kind, last_success_at, last_run_id, last_error, updated_at) VALUES (?, ?, NULL, ?, ?, ?) ON CONFLICT(faction_id, collection_kind) DO UPDATE SET last_run_id = excluded.last_run_id, last_error = excluded.last_error, updated_at = excluded.updated_at"
  ).bind(run.factionId, run.collectionKind, runId, safe.summary, now)
  if (db.batch) {
    // Keep the run's terminal failure and collection status in one D1 transaction.
    await db.batch([failRun, failState])
  } else {
    await failRun.run()
    await failState.run()
  }
}


async function markFactionStatsRunFailed(env: WorkerEnv, runId: string, error: unknown): Promise<void> {
  if (!env.DB) return
  const safe = factionCollectionSafeError(error)
  const now = new Date().toISOString()
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT faction_id AS factionId, status FROM faction_stats_collection_runs WHERE run_id = ?"
  ).bind(runId).first<{ factionId: string; status: string }>()
  if (!run || ["completed", "failed"].includes(run.status)) return
  const failRun = db.prepare(
    "UPDATE faction_stats_collection_runs SET status = 'failed', completed_at = ?, last_error = ?, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'failed')"
  ).bind(now, safe.summary, now, runId)
  const failState = db.prepare(
    "INSERT INTO faction_stats_collection_state (faction_id, last_success_at, last_run_id, last_error, updated_at) VALUES (?, NULL, ?, ?, ?) ON CONFLICT(faction_id) DO UPDATE SET last_run_id = excluded.last_run_id, last_error = excluded.last_error, updated_at = excluded.updated_at"
  ).bind(run.factionId, runId, safe.summary, now)
  if (db.batch) await db.batch([failRun, failState])
  else { await failRun.run(); await failState.run() }
}

async function enqueueOneFactionPerformanceRun(
  env: WorkerEnv,
  scheduledTime: number,
  kind: FactionPerformanceRunRow["collectionKind"],
  intervalMs: number,
  factionId = NAUGHTY_SOULS_FACTION_ID,
): Promise<boolean> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return false
  const apiKey = await loadOrganizationCredential(env, factionId, "torn")
    ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
  if (!apiKey) return false
  const db = requireDb(env)
  const bucketStart = Math.floor(scheduledTime / intervalMs) * intervalMs
  const scheduledAt = new Date(bucketStart).toISOString()
  const collectionKey = `${factionId}:${kind}:${bucketStart}`
  let targetUserIds: string[] | null = null

  if (kind === "personalstats") {
    const active = await db.prepare(
      "SELECT user_id AS userId FROM faction_membership_intervals WHERE faction_id = ? AND left_observed_at IS NULL ORDER BY user_id"
    ).bind(factionId).all<{ userId: string }>()
    targetUserIds = Array.from(new Set((active.results ?? []).map((row) => String(row.userId)).filter((id) => /^[1-9]\d*$/.test(id))))
    if (!targetUserIds.length) return false
  }

  let run = await db.prepare(
    "SELECT run_id AS runId, faction_id AS factionId, collection_kind AS collectionKind, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, last_enqueued_at AS lastEnqueuedAt FROM faction_performance_collection_runs WHERE collection_key = ?"
  ).bind(collectionKey).first<FactionPerformanceRunRow>()

  if (!run) {
    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    await db.prepare(
      "INSERT OR IGNORE INTO faction_performance_collection_runs (run_id, collection_key, faction_id, collection_kind, status, scheduled_at, target_user_ids_json, next_index, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?)"
    ).bind(runId, collectionKey, factionId, kind, scheduledAt, targetUserIds ? asJson(targetUserIds) : null, now, now).run()
    run = await db.prepare(
      "SELECT run_id AS runId, faction_id AS factionId, collection_kind AS collectionKind, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, last_enqueued_at AS lastEnqueuedAt FROM faction_performance_collection_runs WHERE collection_key = ?"
    ).bind(collectionKey).first<FactionPerformanceRunRow>()
  }
  if (!run || run.status === "completed" || run.status === "partial" || run.status === "failed") return false

  const lastEnqueuedMs = run.lastEnqueuedAt ? Date.parse(run.lastEnqueuedAt) : Number.NEGATIVE_INFINITY
  const staleAfterMs = run.status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
  if (Number.isFinite(lastEnqueuedMs) && scheduledTime - lastEnqueuedMs < staleAfterMs) return false

  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_PERFORMANCE_QUEUE_KIND, runId: run.runId })
  const enqueuedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_performance_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(enqueuedAt, enqueuedAt, String(run.runId)).run()
  return true
}


function tornStatsCollectionSafeError(error: unknown): { summary: string; status: number | null } {
  if (error instanceof TornStatsApiClientError) {
    return {
      summary: error.status === 429
        ? "TornStats rate limit reached."
        : error.status >= 500
          ? "TornStats is temporarily unavailable."
          : "TornStats request failed.",
      status: error.status,
    }
  }
  if (error instanceof TornApiClientError) {
    return {
      summary: error.status === 429
        ? "Torn API rate limit reached during a TornStats fallback."
        : error.status >= 500
          ? "Torn API is temporarily unavailable during a TornStats fallback."
          : "Torn API personal-stat fallback failed.",
      status: error.status,
    }
  }
  return { summary: "TornStats collection failed due to an upstream or storage error.", status: null }
}

function emptyTornStatsMember(userId: string, name: string | null = null): TornStatsMemberSnapshot {
  return {
    userId,
    name,
    level: null,
    position: null,
    battleStats: null,
    battleStatsTimestamp: null,
    battleStatsTimestampSource: "unknown",
    battleStatsFreshness: "unknown",
    personalStats: {},
    personalStatSamples: {},
    personalStatsTimestamp: null,
    personalStatsFreshness: "unknown",
    missingPersonalStats: ["xantaken", "refills"],
    battleStatsLookupStatus: "missing",
    personalStatsFallbackStatus: "pending",
  }
}

async function enqueueFactionTornStatsCollection(
  env: WorkerEnv,
  scheduledTime: number,
  factionId = NAUGHTY_SOULS_FACTION_ID,
): Promise<boolean> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return false
  const tornStatsKey = await loadOrganizationCredential(env, factionId, "tornstats").catch(() => null)
  if (!tornStatsKey && !(factionId === NAUGHTY_SOULS_FACTION_ID && env.TORNSTATS_API_KEY?.trim())) return false
  const db = requireDb(env)
  const bucketStart = Math.floor(scheduledTime / FACTION_STATS_COLLECTION_INTERVAL_MS) * FACTION_STATS_COLLECTION_INTERVAL_MS
  const scheduledAt = new Date(bucketStart).toISOString()
  const collectionKey = factionId + ":tornstats:" + bucketStart
  const activeRows = await db.prepare(
    "SELECT user_id AS userId FROM faction_membership_intervals WHERE faction_id = ? AND left_observed_at IS NULL ORDER BY user_id",
  ).bind(factionId).all<{ userId: string }>()
  const targetUserIds = Array.from(new Set((activeRows.results ?? [])
    .map((row) => String(row.userId))
    .filter((id) => /^[1-9]\d*$/.test(id))))

  let run = await db.prepare(
    "SELECT run_id AS runId, collection_key AS collectionKey, faction_id AS factionId, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, members_json AS membersJson, last_enqueued_at AS lastEnqueuedAt FROM faction_tornstats_snapshots WHERE collection_key = ?",
  ).bind(collectionKey).first<FactionTornStatsRunRow>()
  if (!run) {
    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    await db.prepare(
      "INSERT OR IGNORE INTO faction_tornstats_snapshots (run_id, collection_key, faction_id, status, scheduled_at, target_user_ids_json, next_index, members_json, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, 0, '[]', ?, ?)",
    ).bind(runId, collectionKey, factionId, scheduledAt, asJson(targetUserIds), now, now).run()
    run = await db.prepare(
      "SELECT run_id AS runId, collection_key AS collectionKey, faction_id AS factionId, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, members_json AS membersJson, last_enqueued_at AS lastEnqueuedAt FROM faction_tornstats_snapshots WHERE collection_key = ?",
    ).bind(collectionKey).first<FactionTornStatsRunRow>()
  }
  if (!run || run.status === "completed" || run.status === "failed") return false
  const lastEnqueuedMs = run.lastEnqueuedAt ? Date.parse(run.lastEnqueuedAt) : Number.NEGATIVE_INFINITY
  const staleAfterMs = run.status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
  if (Number.isFinite(lastEnqueuedMs) && scheduledTime - lastEnqueuedMs < staleAfterMs) return false

  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_TORNSTATS_QUEUE_KIND, runId: run.runId })
  const enqueuedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_tornstats_snapshots SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')",
  ).bind(enqueuedAt, enqueuedAt, run.runId).run()
  return true
}

async function markFactionTornStatsRunFailed(env: WorkerEnv, runId: string, error: unknown): Promise<void> {
  if (!env.DB) return
  const safe = tornStatsCollectionSafeError(error)
  const now = new Date().toISOString()
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT faction_id AS factionId, status FROM faction_tornstats_snapshots WHERE run_id = ?",
  ).bind(runId).first<{ factionId: string; status: string }>()
  if (!run || run.status === "completed" || run.status === "failed") return
  const failRun = db.prepare(
    "UPDATE faction_tornstats_snapshots SET status = 'failed', completed_at = ?, last_error = ?, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'failed')",
  ).bind(now, safe.summary, now, runId)
  const failState = db.prepare(
    "INSERT INTO faction_tornstats_collection_state (faction_id, last_success_at, last_run_id, last_error, updated_at) VALUES (?, NULL, ?, ?, ?) ON CONFLICT(faction_id) DO UPDATE SET last_run_id = excluded.last_run_id, last_error = excluded.last_error, updated_at = excluded.updated_at",
  ).bind(run.factionId, runId, safe.summary, now)
  if (db.batch) await db.batch([failRun, failState])
  else { await failRun.run(); await failState.run() }
}

async function runFactionTornStatsCollection(env: WorkerEnv, runId: string): Promise<void> {
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT run_id AS runId, collection_key AS collectionKey, faction_id AS factionId, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, members_json AS membersJson, last_enqueued_at AS lastEnqueuedAt FROM faction_tornstats_snapshots WHERE run_id = ?",
  ).bind(runId).first<FactionTornStatsRunRow>()
  if (!run || run.status === "completed" || run.status === "failed") return
  const tornStatsKey = await loadOrganizationCredential(env, run.factionId, "tornstats")
    ?? (run.factionId === NAUGHTY_SOULS_FACTION_ID ? env.TORNSTATS_API_KEY?.trim() : "")
  if (!tornStatsKey) throw new Error("No server-side TornStats API key is configured for this faction.")
  const tornStatsClient = createTornStatsApiClient(env, tornStatsKey)
  const serviceApiKey = await loadOrganizationCredential(env, run.factionId, "torn")
    ?? (run.factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : "")
  const tornClient = serviceApiKey ? createTornApiClient(env, serviceApiKey, "tornstats-personalstats-fallback") : null
  const startedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_tornstats_snapshots SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')",
  ).bind(startedAt, startedAt, runId).run()

  let targetUserIds: string[]
  try {
    const parsed: unknown = JSON.parse(run.targetUserIdsJson || "[]")
    targetUserIds = Array.isArray(parsed)
      ? Array.from(new Set(parsed.filter((value): value is string => typeof value === "string" && /^[1-9]\d*$/.test(value))))
      : []
  } catch {
    throw new Error("TornStats collection has an invalid frozen faction cohort.")
  }

  let members: TornStatsMemberSnapshot[]
  try {
    const parsedMembers: unknown = JSON.parse(run.membersJson || "[]")
    members = Array.isArray(parsedMembers)
      ? parsedMembers.filter((item): item is TornStatsMemberSnapshot =>
          isRecord(item) && typeof item.userId === "string" && /^[1-9]\d*$/.test(item.userId))
      : []
  } catch {
    throw new Error("TornStats collection has an invalid saved member checkpoint.")
  }

  let lastRequestAt = 0
  const paced = async <T>(request: () => Promise<T>): Promise<T> => {
    const waitMs = Math.max(0, FACTION_TORNSTATS_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt))
    if (lastRequestAt > 0 && waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
    const result = await request()
    lastRequestAt = Date.now()
    return result
  }

  if (members.length === 0 && Number(run.nextIndex) === 0) {
    const factionPayload = await paced(() => tornStatsClient.getFactionSpies(run.factionId))
    const factionPayloadData = isRecord(factionPayload.faction) ? factionPayload.faction : factionPayload
    if (factionPayload.status === false || !isRecord(factionPayloadData.members)) {
      throw new Error("The configured TornStats Donor Key cannot access this faction. For a shared alliance key, verify the Main/Sister Faction relationship in TornStats.")
    }
    const factionMembers = parseTornStatsFactionSpyResponse(factionPayload)
    const byId = new Map(factionMembers.map((member) => [member.userId, member]))
    const rosterRows = await db.prepare(
      "SELECT user_id AS userId, member_name AS name FROM faction_membership_intervals WHERE faction_id = ? AND left_observed_at IS NULL",
    ).bind(run.factionId).all<{ userId: string; name: string | null }>()
    const rosterNames = new Map((rosterRows.results ?? []).map((row) => [String(row.userId), row.name ?? null]))
    if (!targetUserIds.length) targetUserIds = factionMembers.map((member) => member.userId)
    members = targetUserIds.map((userId) => {
      const source = byId.get(userId)
      const member = source ?? emptyTornStatsMember(userId, rosterNames.get(userId) ?? null)
      return { ...member, name: member.name ?? rosterNames.get(userId) ?? null }
    })
    const now = new Date().toISOString()
    // Seed the faction's public membership intervals from TornStats roster
    // names so a newly configured faction can immediately use weekly CORE ranks.
    const membershipWrites = members.map((member) => db.prepare(
      "INSERT INTO faction_membership_intervals (interval_id, faction_id, user_id, member_name, position, level, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(
      crypto.randomUUID(), run.factionId, member.userId, member.name ?? "Unknown member",
      member.position, member.level, run.scheduledAt, now,
    ))
    for (const member of members) {
      await db.prepare(
        "UPDATE faction_membership_intervals SET member_name = ?, position = ?, level = ?, last_seen_at = ? WHERE faction_id = ? AND user_id = ? AND left_observed_at IS NULL",
      ).bind(member.name ?? "Unknown member", member.position, member.level, now, run.factionId, member.userId).run()
    }
    if (db.batch && membershipWrites.length) await db.batch(membershipWrites)
    await db.prepare(
      "UPDATE faction_tornstats_snapshots SET target_user_ids_json = ?, members_json = ?, member_count = ?, updated_at = ? WHERE run_id = ? AND status = 'running'",
    ).bind(asJson(targetUserIds), asJson(members), members.length, now, runId).run()
  }

  let index = Math.max(0, Number(run.nextIndex) || 0)
  if (index > members.length) throw new Error("TornStats collection checkpoint exceeds its frozen faction cohort.")
  const endIndex = Math.min(members.length, index + FACTION_TORNSTATS_PAGE_SIZE)
  while (index < endIndex) {
    const userId = members[index].userId
    let member = members[index]
    if (shouldFetchTornStatsUserSpy(member)) {
      try {
        const payload = await paced(() => tornStatsClient.getUserSpy(userId))
        const userSpy = parseTornStatsUserSpyResponse(payload, userId)
        member = mergeTornStatsMemberSnapshot(member, userSpy)
        if (member.battleStats === null && isRecord(payload) && payload.status === false) {
          member = { ...member, battleStatsLookupStatus: "unavailable" }
        }
      } catch (error) {
        if (error instanceof TornStatsApiClientError && error.retryable) throw error
        member = { ...member, battleStatsLookupStatus: "unavailable" }
      }
    }

    if (shouldFetchTornPublicPersonalStats(member)) {
      if (!tornClient) {
        member = { ...member, personalStatsFallbackStatus: "unavailable" }
      } else {
        try {
          const payload = await paced(() => tornClient.getUserPersonalStatsFor(userId, { kind: "popular" }))
          const stats = parseFactionPublicStatsResponse(payload)
          member = applyTornPublicPersonalStats(member, {
            xantaken: stats.xantaken,
            refills: stats.refills,
          }, new Date().toISOString())
        } catch (error) {
          if (error instanceof TornApiClientError &&
              (error.status === 429 || error.status >= 500 || error.code === 9)) {
            throw error
          }
          member = { ...member, personalStatsFallbackStatus: "unavailable" }
        }
      }
    } else {
      member = { ...member, personalStatsFallbackStatus: "not_needed" }
    }

    members[index] = member
    index += 1
  }

  const now = new Date().toISOString()
  if (index < members.length) {
    await db.prepare(
      "UPDATE faction_tornstats_snapshots SET status = 'queued', next_index = ?, members_json = ?, last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')",
    ).bind(index, asJson(members), now, now, runId).run()
    if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("TornStats collection queue is not configured.")
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_TORNSTATS_QUEUE_KIND, runId })
    return
  }

  const capturedAt = new Date().toISOString()
  const battleStatsMemberCount = members.filter((member) => member.battleStats !== null).length
  const freshBattleStatsMemberCount = members.filter((member) =>
    member.battleStats !== null && member.battleStatsFreshness === "fresh").length
  const personalStatsFallbackCount = members.filter((member) =>
    Object.values(member.personalStatSamples).some((sample) => sample?.source === "torn-v2-fetch")).length
  const missingPersonalStatsCount = members.filter((member) => member.missingPersonalStats.length > 0).length
  const finishRun = db.prepare(
    "UPDATE faction_tornstats_snapshots SET status = 'completed', captured_at = ?, completed_at = ?, next_index = ?, members_json = ?, member_count = ?, battle_stats_member_count = ?, fresh_battle_stats_member_count = ?, personal_stats_fallback_count = ?, missing_personal_stats_count = ?, last_error = NULL, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')",
  ).bind(capturedAt, capturedAt, index, asJson(members), members.length, battleStatsMemberCount,
    freshBattleStatsMemberCount, personalStatsFallbackCount, missingPersonalStatsCount, capturedAt, runId)
  const updateState = db.prepare(
    "INSERT INTO faction_tornstats_collection_state (faction_id, last_success_at, last_run_id, last_error, updated_at) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(faction_id) DO UPDATE SET last_success_at = excluded.last_success_at, last_run_id = excluded.last_run_id, last_error = NULL, updated_at = excluded.updated_at",
  ).bind(run.factionId, capturedAt, runId, capturedAt)
  if (db.batch) await db.batch([finishRun, updateState])
  else { await finishRun.run(); await updateState.run() }
}

async function enqueueFactionStatsCollection(env: WorkerEnv, scheduledTime: number, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<boolean> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return false
  const apiKey = await loadOrganizationCredential(env, factionId, "torn")
    ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
  if (!apiKey) return false
  const db = requireDb(env)
  const intervalMs = FACTION_STATS_COLLECTION_INTERVAL_MS
  const bucketStart = Math.floor(scheduledTime / intervalMs) * intervalMs
  const scheduledAt = new Date(bucketStart).toISOString()
  const collectionKey = `${factionId}:faction_stats:${bucketStart}`
  let run = await db.prepare(
    "SELECT run_id AS runId, status, last_enqueued_at AS lastEnqueuedAt FROM faction_stats_collection_runs WHERE collection_key = ?"
  ).bind(collectionKey).first<{ runId: string; status: string; lastEnqueuedAt: string | null }>()
  if (!run) {
    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    await db.prepare(
      "INSERT OR IGNORE INTO faction_stats_collection_runs (run_id, collection_key, faction_id, status, scheduled_at, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)"
    ).bind(runId, collectionKey, factionId, scheduledAt, now, now).run()
    run = await db.prepare(
      "SELECT run_id AS runId, status, last_enqueued_at AS lastEnqueuedAt FROM faction_stats_collection_runs WHERE collection_key = ?"
    ).bind(collectionKey).first<{ runId: string; status: string; lastEnqueuedAt: string | null }>()
  }
  if (!run || ["completed", "failed"].includes(run.status)) return false
  const lastEnqueuedMs = run.lastEnqueuedAt ? Date.parse(run.lastEnqueuedAt) : Number.NEGATIVE_INFINITY
  const staleAfterMs = run.status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
  if (Number.isFinite(lastEnqueuedMs) && scheduledTime - lastEnqueuedMs < staleAfterMs) return false
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_STATS_QUEUE_KIND, runId: run.runId })
  const enqueuedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_stats_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(enqueuedAt, enqueuedAt, String(run.runId)).run()
  return true
}

async function runFactionStatsCollection(env: WorkerEnv, runId: string): Promise<void> {
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT run_id AS runId, faction_id AS factionId, status, scheduled_at AS scheduledAt FROM faction_stats_collection_runs WHERE run_id = ?"
  ).bind(runId).first<{ runId: string; factionId: string; status: string; scheduledAt: string }>()
  if (!run || ["completed", "failed"].includes(run.status)) return
  const apiKey = await loadOrganizationCredential(env, run.factionId, "torn")
    ?? (run.factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
  if (!apiKey) throw new Error("No valid Torn API credential is configured for this faction.")
  const startedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_stats_collection_runs SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(startedAt, startedAt, runId).run()
  const client = createTornApiClient(env, apiKey, "faction-stats-collection")
  const parsed = parseFactionStatsResponse(await client.getFactionStats())
  const capturedAt = new Date().toISOString()
  const snapshot = db.prepare(
    "INSERT INTO faction_stats_snapshots (run_id, faction_id, captured_at, scheduled_at, collection_status, stats_json, missing_stat_names_json, unexpected_stat_names_json, returned_stat_count, response_version) VALUES (?, ?, ?, ?, 'complete', ?, ?, ?, ?, 'torn-v2') ON CONFLICT(run_id) DO UPDATE SET captured_at = excluded.captured_at, scheduled_at = excluded.scheduled_at, collection_status = excluded.collection_status, stats_json = excluded.stats_json, missing_stat_names_json = excluded.missing_stat_names_json, unexpected_stat_names_json = excluded.unexpected_stat_names_json, returned_stat_count = excluded.returned_stat_count"
  ).bind(runId, run.factionId, capturedAt, run.scheduledAt, asJson(parsed.stats), asJson(parsed.missingStatNames), asJson(parsed.unexpectedStatNames), parsed.stats.length)
  const finishRun = db.prepare(
    "UPDATE faction_stats_collection_runs SET status = 'completed', completed_at = ?, last_error = NULL, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'failed')"
  ).bind(capturedAt, capturedAt, runId)
  const updateState = db.prepare(
    "INSERT INTO faction_stats_collection_state (faction_id, last_success_at, last_run_id, last_error, updated_at) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(faction_id) DO UPDATE SET last_success_at = excluded.last_success_at, last_run_id = excluded.last_run_id, last_error = NULL, updated_at = excluded.updated_at"
  ).bind(run.factionId, capturedAt, runId, capturedAt)
  if (!db.batch) throw new Error("D1 transactional batch support is required to save faction-wide stats.")
  await db.batch([snapshot, finishRun, updateState])
}

async function getActiveOrganizationFactionIds(env: WorkerEnv): Promise<string[]> {
  if (!env.DB) return []
  const rows = await requireDb(env).prepare(
    "SELECT f.faction_id AS factionId FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id WHERE f.status = 'active' AND o.status = 'active' ORDER BY f.faction_id",
  ).all<{ factionId: string }>()
  const factionIds = new Set((rows.results ?? []).map(row => String(row.factionId)).filter(id => /^[1-9]\d*$/.test(id)))
  if (workerServiceTornApiKey(env)) factionIds.add(NAUGHTY_SOULS_FACTION_ID)
  return Array.from(factionIds)
}

async function enqueueFactionPerformanceCollections(env: WorkerEnv, scheduledTime: number): Promise<number> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return 0
  const db = requireDb(env)
  const schedulerBucket = Math.floor(scheduledTime / FIVE_MINUTE_SCHEDULER_TICK_MS)
  const configured = await db.prepare(
    "SELECT f.faction_id AS factionId FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' LEFT JOIN organization_credentials c ON c.organization_id = f.organization_id AND c.faction_id = f.faction_id AND c.provider = 'torn' AND c.validation_status = 'valid' WHERE f.status = 'active' AND c.ciphertext IS NOT NULL ORDER BY f.faction_id",
  ).all<{ factionId: string }>()
  const factionIds = new Set((configured.results ?? []).map(row => String(row.factionId)))
  if (workerServiceTornApiKey(env)) factionIds.add(NAUGHTY_SOULS_FACTION_ID)
  let enqueued = 0
  for (const factionId of factionIds) {
    if (schedulerBucket % FACTION_ROSTER_COLLECTION_TICK_INTERVAL === 0 &&
        await enqueueOneFactionPerformanceRun(env, scheduledTime, "roster", FACTION_ROSTER_COLLECTION_INTERVAL_MS, factionId)) enqueued += 1
    if (schedulerBucket % FACTION_STATS_COLLECTION_TICK_INTERVAL === 0) {
      if (await enqueueOneFactionPerformanceRun(env, scheduledTime, "personalstats", FACTION_STATS_COLLECTION_INTERVAL_MS, factionId)) enqueued += 1
      if (await enqueueOneFactionPerformanceRun(env, scheduledTime, "gym_energy", FACTION_STATS_COLLECTION_INTERVAL_MS, factionId)) enqueued += 1
      if (await enqueueFactionStatsCollection(env, scheduledTime, factionId)) enqueued += 1
    }
  }
  if (schedulerBucket % FACTION_STATS_COLLECTION_TICK_INTERVAL === 0) {
    const configuredTornStats = await db.prepare(
      "SELECT f.faction_id AS factionId FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' LEFT JOIN organization_credentials own ON own.organization_id = f.organization_id AND own.faction_id = f.faction_id AND own.provider = 'tornstats' AND own.validation_status = 'valid' LEFT JOIN organization_factions primary_f ON primary_f.organization_id = f.organization_id AND primary_f.relationship = 'primary' AND primary_f.status = 'active' LEFT JOIN organization_credentials inherited ON inherited.organization_id = primary_f.organization_id AND inherited.faction_id = primary_f.faction_id AND inherited.provider = 'tornstats' AND inherited.validation_status = 'valid' WHERE f.status = 'active' AND (own.ciphertext IS NOT NULL OR (o.organization_type = 'alliance' AND f.relationship = 'sister' AND inherited.ciphertext IS NOT NULL)) GROUP BY f.faction_id ORDER BY f.faction_id",
    ).all<{ factionId: string }>()
    const tornStatsFactionIds = new Set((configuredTornStats.results ?? []).map(row => String(row.factionId)))
    if (env.TORNSTATS_API_KEY?.trim()) tornStatsFactionIds.add(NAUGHTY_SOULS_FACTION_ID)
    for (const factionId of tornStatsFactionIds) {
      if (await enqueueFactionTornStatsCollection(env, scheduledTime, factionId)) enqueued += 1
    }
  }
  return enqueued
}

async function enqueueFactionWeeklyBoundaryRun(env: WorkerEnv, scheduledTime: number, boundaryAtOverride?: number, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<boolean> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return false
  const apiKey = await loadOrganizationCredential(env, factionId, "torn")
    ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
  if (!apiKey) return false
  const db = requireDb(env)
  const boundaryMs = boundaryAtOverride ?? weeklyFactionBoundaryStart(scheduledTime)
  if (boundaryAtOverride === undefined && scheduledTime < FIRST_EST_WEEKLY_BOUNDARY_AT) return false
  const boundaryAt = new Date(boundaryMs).toISOString()
  let boundary = await db.prepare(
    "SELECT stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId FROM faction_weekly_boundary_runs WHERE faction_id = ? AND boundary_at = ?"
  ).bind(factionId, boundaryAt).first<{ statsRunId: string; gymEnergyRunId: string }>()
  if (!boundary) {
    if (scheduledTime - boundaryMs < 0 || scheduledTime - boundaryMs > DAY * 1000) return false
    // Freeze the cohort that was known to be in-faction at this exact
    // Sunday boundary. A delayed scheduler must still include members who
    // left after the boundary, while excluding people who joined afterward.
    const active = await db.prepare(
      "SELECT user_id AS userId FROM faction_membership_intervals WHERE faction_id = ? AND COALESCE(estimated_joined_at, first_seen_at) <= ? AND (left_observed_at IS NULL OR left_observed_at > ?) ORDER BY user_id"
    ).bind(factionId, boundaryAt, boundaryAt).all<{ userId: string }>()
    const targetUserIds = Array.from(new Set((active.results ?? [])
      .map((row) => String(row.userId))
      .filter((id) => /^[1-9]\d*$/.test(id))))
    // The roster refresh is queued earlier in this scheduler tick. If this is
    // a fresh install with no observed membership intervals yet, do not lock
    // an empty Sunday baseline. Retry on the next five-minute tick instead.
    if (!targetUserIds.length) return false
    const statsRunId = crypto.randomUUID()
    const gymRunId = crypto.randomUUID()
    const now = new Date().toISOString()
    const statsKey = `${factionId}:personalstats:weekly-boundary:${boundaryMs}`
    const gymKey = `${factionId}:gym_energy:weekly-boundary:${boundaryMs}`
    await db.prepare(
      "INSERT OR IGNORE INTO faction_performance_collection_runs (run_id, collection_key, faction_id, collection_kind, status, scheduled_at, target_user_ids_json, next_index, created_at, updated_at) VALUES (?, ?, ?, 'personalstats', 'queued', ?, ?, 0, ?, ?)"
    ).bind(statsRunId, statsKey, factionId, boundaryAt, asJson(targetUserIds), now, now).run()
    await db.prepare(
      "INSERT OR IGNORE INTO faction_performance_collection_runs (run_id, collection_key, faction_id, collection_kind, status, scheduled_at, target_user_ids_json, next_index, created_at, updated_at) VALUES (?, ?, ?, 'gym_energy', 'queued', ?, NULL, 0, ?, ?)"
    ).bind(gymRunId, gymKey, factionId, boundaryAt, now, now).run()
    const [savedStatsRun, savedGymRun] = await Promise.all([
      db.prepare("SELECT run_id AS runId FROM faction_performance_collection_runs WHERE collection_key = ?")
        .bind(statsKey).first<{ runId: string }>(),
      db.prepare("SELECT run_id AS runId FROM faction_performance_collection_runs WHERE collection_key = ?")
        .bind(gymKey).first<{ runId: string }>(),
    ])
    if (!savedStatsRun || !savedGymRun) throw new Error("Weekly boundary collection runs could not be initialized.")
    await db.prepare(
      "INSERT OR IGNORE INTO faction_weekly_boundary_runs (faction_id, boundary_at, stats_run_id, gym_energy_run_id, created_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(factionId, boundaryAt, savedStatsRun.runId, savedGymRun.runId, now).run()
    boundary = await db.prepare(
      "SELECT stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId FROM faction_weekly_boundary_runs WHERE faction_id = ? AND boundary_at = ?"
    ).bind(factionId, boundaryAt).first<{ statsRunId: string; gymEnergyRunId: string }>()
  }
  if (!boundary) return false

  let enqueued = false
  for (const runId of [boundary.statsRunId, boundary.gymEnergyRunId]) {
    const run = await db.prepare(
      "SELECT status, last_enqueued_at AS lastEnqueuedAt FROM faction_performance_collection_runs WHERE run_id = ?"
    ).bind(runId).first<{ status: string; lastEnqueuedAt: string | null }>()
    if (!run || ["completed", "partial", "failed"].includes(run.status)) continue
    const lastEnqueuedMs = run.lastEnqueuedAt ? Date.parse(run.lastEnqueuedAt) : Number.NEGATIVE_INFINITY
    const retryAfter = run.status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
    if (Number.isFinite(lastEnqueuedMs) && scheduledTime - lastEnqueuedMs < retryAfter) continue
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_PERFORMANCE_QUEUE_KIND, runId })
    const enqueuedAt = new Date().toISOString()
    await db.prepare(
      "UPDATE faction_performance_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
    ).bind(enqueuedAt, enqueuedAt, runId).run()
    enqueued = true
  }
  return enqueued
}



async function enqueueFactionBattleStatsBoundaryRun(env: WorkerEnv, scheduledTime: number, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<boolean> {
  const apiKey = await loadOrganizationCredential(env, factionId, "tornstats")
    ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? env.TORNSTATS_API_KEY?.trim() : "")
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE || !apiKey) return false
  const db = requireDb(env)
  // Take one immutable snapshot at the exact fixed-EST weekly boundary
  // (Monday 00:10 UTC). Scheduler retries reuse that same boundary key.
  const weeklyBoundaryStart = weeklyFactionBoundaryStart(scheduledTime)
  if (scheduledTime - weeklyBoundaryStart > DAY * 1000) return false
  const bucketStart = weeklyBoundaryStart
  const snapshotAt = new Date(bucketStart).toISOString()
  const collectionKey = `${factionId}:tornstats:${bucketStart}`
  const active = await db.prepare(
    "SELECT user_id AS userId FROM faction_membership_intervals WHERE faction_id = ? AND COALESCE(estimated_joined_at, first_seen_at) <= ? AND (left_observed_at IS NULL OR left_observed_at > ?) ORDER BY user_id"
  ).bind(factionId, snapshotAt, snapshotAt).all<{ userId: string }>()
  const targetUserIds = Array.from(new Set((active.results ?? [])
    .map(row => String(row.userId))
    .filter(id => /^[1-9]\d*$/.test(id))))
  if (!targetUserIds.length) return false

  const now = new Date().toISOString()
  const proposedRunId = crypto.randomUUID()
  await db.prepare(
    "INSERT OR IGNORE INTO faction_battle_stats_collection_runs (run_id, collection_key, faction_id, boundary_at, target_user_ids_json, next_index, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 'queued', ?, ?)"
  ).bind(proposedRunId, collectionKey, factionId, snapshotAt, asJson(targetUserIds), now, now).run()
  const run = await db.prepare(
    "SELECT run_id AS runId, status, last_enqueued_at AS lastEnqueuedAt FROM faction_battle_stats_collection_runs WHERE collection_key = ?"
  ).bind(collectionKey).first<{ runId: string; status: string; lastEnqueuedAt: string | null }>()
  if (!run) throw new Error("TornStats snapshot collection run could not be initialized.")

  // Link exact weekly snapshots to the existing weekly-boundary manifest.
  if (bucketStart === weeklyBoundaryStart) {
    await db.prepare(
      "UPDATE faction_weekly_boundary_runs SET battle_stats_run_id = ? WHERE faction_id = ? AND boundary_at = ? AND battle_stats_run_id IS NULL"
    ).bind(run.runId, factionId, snapshotAt).run()
  }

  if (["completed", "partial", "failed"].includes(run.status)) return false
  const lastEnqueuedMs = run.lastEnqueuedAt ? Date.parse(run.lastEnqueuedAt) : Number.NEGATIVE_INFINITY
  if (Number.isFinite(lastEnqueuedMs) && scheduledTime - lastEnqueuedMs < 4 * 60 * 1000) return false
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_BATTLE_STATS_QUEUE_KIND, runId: run.runId })
  const enqueuedAt = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_battle_stats_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(enqueuedAt, enqueuedAt, run.runId).run()
  return true
}

async function markFactionBattleStatsRunFailed(env: WorkerEnv, runId: string, summary: string): Promise<void> {
  if (!env.DB) return
  const now = new Date().toISOString()
  await requireDb(env).prepare(
    "UPDATE faction_battle_stats_collection_runs SET status = 'failed', target_user_ids_json = '[]', faction_personal_stats_json = NULL, faction_personal_stats_fetched_at = NULL, completed_at = ?, last_error = ?, updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'partial', 'failed')"
  ).bind(now, summary, now, runId).run()
}

async function runFactionBattleStatsCollectionImpl(env: WorkerEnv, runId: string): Promise<void> {
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT run_id AS runId, faction_id AS factionId, boundary_at AS boundaryAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, available_count AS availableCount, partial_count AS partialCount, unavailable_count AS unavailableCount, status, last_enqueued_at AS lastEnqueuedAt, faction_personal_stats_json AS factionPersonalStatsJson, faction_personal_stats_fetched_at AS factionPersonalStatsFetchedAt FROM faction_battle_stats_collection_runs WHERE run_id = ?"
  ).bind(runId).first<FactionBattleStatsRunRow>()
  if (!run || ["completed", "partial", "failed"].includes(run.status)) return
  const apiKey = await loadOrganizationCredential(env, run.factionId, "tornstats")
    ?? (run.factionId === NAUGHTY_SOULS_FACTION_ID ? env.TORNSTATS_API_KEY?.trim() : "")
  if (!apiKey) {
    await markFactionBattleStatsRunFailed(env, runId, "TornStats API key is not configured for this faction or its alliance.")
    return
  }
  let targetUserIds: string[]
  try {
    const parsed: unknown = JSON.parse(run.targetUserIdsJson)
    targetUserIds = Array.isArray(parsed)
      ? Array.from(new Set(parsed.filter((value): value is string => typeof value === "string" && /^[1-9]\d*$/.test(value))))
      : []
  } catch {
    throw new Error("TornStats boundary run has an invalid member list.")
  }
  if (!targetUserIds.length) {
    await markFactionBattleStatsRunFailed(env, runId, "TornStats boundary run contains no valid faction member IDs.")
    return
  }

  const now = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_battle_stats_collection_runs SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(now, now, runId).run()

  const client = new TornStatsApiClient({ apiKey, baseUrl: env.TORNSTATS_API_BASE_URL })
  let factionPersonalStats = new Map<string, TornStatsFactionMemberPersonalData>()
  if (run.factionPersonalStatsJson) {
    try {
      const parsed: unknown = JSON.parse(run.factionPersonalStatsJson)
      if (isRecord(parsed)) {
        for (const [userId, value] of Object.entries(parsed)) {
          if (!/^[1-9]\d*$/.test(userId) || !isRecord(value)) continue
          const personalStats = Array.isArray(value.personalStats)
            ? value.personalStats.filter((stat): stat is TornStatsPersonalStat =>
              isRecord(stat) && typeof stat.label === "string" && typeof stat.amount === "number" &&
              Number.isFinite(stat.amount) && (stat.difference === null || typeof stat.difference === "number"),
            )
            : []
          factionPersonalStats.set(userId, {
            userId,
            memberName: typeof value.memberName === "string" ? value.memberName : null,
            personalStats,
            personalStatsTimestampSeconds: typeof value.personalStatsTimestampSeconds === "number"
              ? value.personalStatsTimestampSeconds : null,
          })
        }
      }
    } catch {
      throw new Error("Stored TornStats faction personal-stat snapshot is malformed.")
    }
  }

  // One faction-spy request supplies a fixed default personal-stat set for the
  // whole roster. Its member-specific timestamp is inside each personalstats
  // object. Persist it once per weekly run so Queue pagination never refetches
  // the same faction payload; clear it after the immutable member rows are saved.
  if (!run.factionPersonalStatsJson) {
    const factionPayload = await client.getFactionSpy(run.factionId)
    factionPersonalStats = parseTornStatsPersonalStatsFactionSpyResponse(factionPayload, run.factionId)
    const fetchedAt = new Date().toISOString()
    await db.prepare(
      "UPDATE faction_battle_stats_collection_runs SET faction_personal_stats_json = ?, faction_personal_stats_fetched_at = ?, updated_at = ? WHERE run_id = ?"
    ).bind(asJson(Object.fromEntries(factionPersonalStats)), fetchedAt, fetchedAt, runId).run()
  }

  const serviceApiKey = workerServiceTornApiKey(env)
  const tornClient = serviceApiKey
    ? createTornApiClient(env, serviceApiKey, "faction-tornstats-personalstats-fallback")
    : null
  const startIndex = Math.max(0, Number(run.nextIndex) || 0)
  const endIndex = Math.min(targetUserIds.length, startIndex + TORNSTATS_MEMBERS_PER_QUEUE_MESSAGE)
  const pageRows: Array<{
    userId: string
    data: TornStatsUserData | null
    status: "available" | "stale" | "freshness_unknown" | "personal_only" | "unavailable" | "error"
    errorStatus: number | null
    collectedAt: string
  }> = []

  for (let index = startIndex; index < endIndex; index += 1) {
    const userId = targetUserIds[index]
    const factionMember = factionPersonalStats.get(userId) ?? null
    let data: TornStatsUserData | null = null
    let status: "available" | "stale" | "freshness_unknown" | "personal_only" | "unavailable" | "error" = "unavailable"
    let errorStatus: number | null = null
    try {
      data = await client.getUserData(userId)
    } catch (error) {
      if (error instanceof TornStatsApiError && (error.retryable || error.status === 401)) throw error
      errorStatus = error instanceof TornStatsApiError ? error.status : null
      status = "error"
    }

    const nowSeconds = Math.floor(Date.now() / 1000)
    const factionTimestamp = factionMember?.personalStatsTimestampSeconds ?? null
    const compareTimestamp = data?.personalStatsTimestampSeconds ?? null
    let personalStats = mergeTornStatsPersonalStats([
      {
        personalStats: factionMember?.personalStats ?? [],
        timestampSeconds: factionTimestamp,
      },
      {
        personalStats: data?.personalStats ?? [],
        timestampSeconds: compareTimestamp,
      },
    ])
    let personalStatsTimestamps = [factionTimestamp, compareTimestamp]

    // TornStats spy/user only includes the comparison fields enabled by the
    // API-key owner's profile settings. If those results are stale, or the
    // combined fresh sources still omit a required leaderboard stat, fetch
    // public Torn personal stats for this member only.
    const fallbackWasRequested = shouldFallbackToTornPersonalStats(personalStats, personalStatsTimestamps, nowSeconds)
    if (fallbackWasRequested && tornClient) {
      try {
        const publicStatsPayload = await tornClient.getUserPersonalStatsFor(userId, { kind: "all" })
        const fallback = parseTornV2PublicPersonalStats(publicStatsPayload)
        personalStats = mergeTornStatsPersonalStats([
          { personalStats, timestampSeconds: null },
          { personalStats: fallback.personalStats, timestampSeconds: fallback.timestampSeconds },
        ])
        personalStatsTimestamps = [...personalStatsTimestamps, fallback.timestampSeconds]
      } catch (error) {
        if (error instanceof TornApiClientError && (error.status === 429 || error.status >= 500)) throw error
        errorStatus = error instanceof TornApiClientError ? error.status : errorStatus
      }
      if (index + 1 < endIndex) {
        await new Promise(resolve => setTimeout(resolve, TORN_V2_PERSONAL_STATS_FALLBACK_INTERVAL_MS))
      }
    }

    const latestPersonalStatsTimestamp = personalStatsTimestamps
      .filter((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0)
      .reduce<number | null>((latest, value) => latest === null || value > latest ? value : latest, null)
    const personalStatsNeedFallback = shouldFallbackToTornPersonalStats(personalStats, personalStatsTimestamps, nowSeconds)
    const anyPersonalStats = personalStats.length > 0

    if (data?.battleStats) {
      status = data.spyAgeSeconds === null
        ? "freshness_unknown"
        : data.spyAgeSeconds > TORNSTATS_MAX_SPY_AGE_SECONDS ? "stale" : "available"
    } else if (anyPersonalStats) {
      status = "personal_only"
    } else if (status !== "error") {
      status = "unavailable"
    }

    const enrichedData: TornStatsUserData | null = data || anyPersonalStats
      ? {
        userId,
        memberName: data?.memberName ?? factionMember?.memberName ?? null,
        battleStats: data?.battleStats ?? null,
        spyType: data?.spyType ?? null,
        spyDifference: data?.spyDifference ?? null,
        spyTimestampSeconds: data?.spyTimestampSeconds ?? null,
        spyAgeSeconds: data?.spyAgeSeconds ?? null,
        personalStats,
        personalStatsTimestampSeconds: latestPersonalStatsTimestamp,
      }
      : null
    if (personalStatsNeedFallback && !tornClient && errorStatus === null) errorStatus = 503

    pageRows.push({
      userId,
      data: enrichedData,
      status,
      errorStatus,
      collectedAt: new Date().toISOString(),
    })
    if (index + 1 < endIndex) await new Promise(resolve => setTimeout(resolve, TORNSTATS_REQUEST_INTERVAL_MS))
  }

  const availableCount = pageRows.filter(row => row.status === "available").length
  const partialCount = pageRows.filter(row => row.status === "personal_only").length
  const unavailableCount = pageRows.filter(row => ["stale", "freshness_unknown", "unavailable", "error"].includes(row.status)).length
  const nextIndex = endIndex
  const nextStatus = nextIndex < targetUserIds.length ? "queued"
    : partialCount > 0 || unavailableCount > 0 ? "partial" : "completed"
  const updatedAt = new Date().toISOString()
  const statements = pageRows.map(({ userId, data, status, errorStatus, collectedAt }) => db.prepare(
    "INSERT OR IGNORE INTO faction_battle_stat_snapshots (run_id, faction_id, boundary_at, user_id, member_name, strength, defense, speed, dexterity, total, spy_type, spy_difference, spy_timestamp_seconds, spy_age_seconds, personal_stats_json, personal_stats_timestamp_seconds, personal_stats_count, collected_at, collection_status, error_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    runId, run.factionId, run.boundaryAt, userId, data?.memberName ?? null,
    data?.battleStats?.strength ?? null, data?.battleStats?.defense ?? null,
    data?.battleStats?.speed ?? null, data?.battleStats?.dexterity ?? null,
    data?.battleStats?.total ?? null, data?.spyType ?? null, data?.spyDifference ?? null,
    data?.spyTimestampSeconds ?? null, data?.spyAgeSeconds ?? null, asJson(data?.personalStats ?? []),
    data?.personalStatsTimestampSeconds ?? null, data?.personalStats.length ?? 0,
    collectedAt, status, errorStatus,
  ))
  statements.push(db.prepare(
    "UPDATE faction_battle_stats_collection_runs SET next_index = ?, available_count = available_count + ?, partial_count = partial_count + ?, unavailable_count = unavailable_count + ?, status = ?, target_user_ids_json = CASE WHEN ? IN ('completed', 'partial') THEN '[]' ELSE target_user_ids_json END, faction_personal_stats_json = CASE WHEN ? IN ('completed', 'partial') THEN NULL ELSE faction_personal_stats_json END, faction_personal_stats_fetched_at = CASE WHEN ? IN ('completed', 'partial') THEN NULL ELSE faction_personal_stats_fetched_at END, completed_at = CASE WHEN ? IN ('completed', 'partial') THEN ? ELSE completed_at END, last_error = CASE WHEN ? = 'partial' THEN 'Some faction members have stale or unavailable spy/personal-stat data.' ELSE last_error END, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(nextIndex, availableCount, partialCount, unavailableCount, nextStatus, nextStatus, nextStatus, nextStatus, nextStatus, updatedAt, nextStatus, updatedAt, runId))
  if (db.batch) await db.batch(statements)
  else for (const statement of statements) await statement.run()

  if (nextIndex < targetUserIds.length) {
    const enqueuedAt = new Date().toISOString()
    await db.prepare(
      "UPDATE faction_battle_stats_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status = 'queued'"
    ).bind(enqueuedAt, enqueuedAt, runId).run()
    if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("TornStats faction collection queue is not configured.")
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_BATTLE_STATS_QUEUE_KIND, runId }, { delaySeconds: 2 })
    return
  }
  await db.prepare(
    "UPDATE faction_weekly_boundary_runs SET battle_stats_run_id = ? WHERE faction_id = ? AND boundary_at = ?"
  ).bind(runId, run.factionId, run.boundaryAt).run()
}

async function runFactionBattleStatsCollection(env: WorkerEnv, runId: string): Promise<void> {
  return runFactionBattleStatsCollectionImpl(env, runId)
}

async function finalizeFactionWeeklyReport(env: WorkerEnv, weekStartMs: number, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<boolean> {
  if (!env.DB || !Number.isFinite(weekStartMs)) return false
  const db = requireDb(env)
  const weekStartAt = new Date(weekStartMs).toISOString()
  const weekEndAt = new Date(weeklyFactionWindowEnd(weekStartMs)).toISOString()
  const existing = await db.prepare(
    "SELECT report_status AS reportStatus FROM faction_weekly_reports WHERE faction_id = ? AND week_start_at = ?"
  ).bind(factionId, weekStartAt).first<{ reportStatus: string }>()
  if (existing) return false

  const boundaries = await db.prepare(
    "SELECT boundary_at AS boundaryAt, stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId FROM faction_weekly_boundary_runs WHERE faction_id = ? AND boundary_at IN (?, ?)"
  ).bind(factionId, weekStartAt, weekEndAt).all<{
    boundaryAt: string; statsRunId: string; gymEnergyRunId: string
  }>()
  const boundaryByAt = new Map((boundaries.results ?? []).map((row) => [row.boundaryAt, row]))
  const startBoundary = boundaryByAt.get(weekStartAt)
  const endBoundary = boundaryByAt.get(weekEndAt)
  if (!startBoundary || !endBoundary) return false

  const runIds = [
    startBoundary.statsRunId, endBoundary.statsRunId,
    startBoundary.gymEnergyRunId, endBoundary.gymEnergyRunId,
  ]
  const placeholders = runIds.map(() => "?").join(",")
  const runRows = await db.prepare(
    `SELECT run_id AS runId, collection_kind AS collectionKind, status FROM faction_performance_collection_runs WHERE run_id IN (${placeholders})`
  ).bind(...runIds).all<{ runId: string; collectionKind: string; status: string }>()
  const runsById = new Map((runRows.results ?? []).map((row) => [row.runId, row]))
  const allTerminal = runIds.every((runId) => {
    const status = runsById.get(runId)?.status
    return status === "completed" || status === "partial" || status === "failed"
  })
  if (!allTerminal) return false

  const now = new Date().toISOString()
  const [membersRows, statsRows, gymRows, captureRows] = await Promise.all([
    db.prepare(
      "SELECT user_id AS userId, member_name AS name, position, level, estimated_joined_at AS estimatedJoinedAt, first_seen_at AS firstSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id = ? AND first_seen_at < ? AND (left_observed_at IS NULL OR left_observed_at > ?) ORDER BY member_name COLLATE NOCASE, user_id"
    ).bind(factionId, weekEndAt, weekStartAt).all<WeeklyMembership>(),
    db.prepare(
      "SELECT snapshot_id AS snapshotId, run_id AS runId, user_id AS userId, captured_at AS capturedAt, scheduled_at AS scheduledAt, collection_status AS collectionStatus, xantaken, lsdtaken, drugsused, overdosed, alcoholused, boostersused, energydrinkused, refills, statenhancersused, networth, cantaken, exttaken, kettaken, opitaken, shrtaken, spetaken, pcptaken, victaken FROM faction_member_stat_snapshots WHERE faction_id = ? AND ((captured_at >= ? AND captured_at < ?) OR run_id IN (?, ?)) ORDER BY user_id, captured_at, snapshot_id"
    ).bind(factionId, weekStartAt, weekEndAt, startBoundary.statsRunId, endBoundary.statsRunId).all<WeeklySnapshot>(),
    db.prepare(
      "SELECT snapshot_id AS snapshotId, run_id AS runId, user_id AS userId, captured_at AS capturedAt, gym_energy_total AS gymEnergyTotal, collection_status AS collectionStatus FROM faction_gym_energy_snapshots WHERE faction_id = ? AND ((captured_at >= ? AND captured_at < ?) OR run_id IN (?, ?)) ORDER BY user_id, captured_at, snapshot_id"
    ).bind(factionId, weekStartAt, weekEndAt, startBoundary.gymEnergyRunId, endBoundary.gymEnergyRunId).all<WeeklySnapshot>(),
    db.prepare(
      "SELECT (SELECT MIN(captured_at) FROM faction_member_stat_snapshots WHERE run_id = ?) AS statsStartCapturedAt, (SELECT MIN(captured_at) FROM faction_member_stat_snapshots WHERE run_id = ?) AS statsEndCapturedAt, (SELECT MIN(captured_at) FROM faction_gym_energy_snapshots WHERE run_id = ?) AS gymStartCapturedAt, (SELECT MIN(captured_at) FROM faction_gym_energy_snapshots WHERE run_id = ?) AS gymEndCapturedAt"
    ).bind(startBoundary.statsRunId, endBoundary.statsRunId, startBoundary.gymEnergyRunId, endBoundary.gymEnergyRunId).first<{
      statsStartCapturedAt: string | null
      statsEndCapturedAt: string | null
      gymStartCapturedAt: string | null
      gymEndCapturedAt: string | null
    }>(),
  ])

  const calculated = (membersRows.results ?? []).map((member) => calculateWeeklyMemberResult({
    member,
    statSnapshots: statsRows.results ?? [],
    gymSnapshots: gymRows.results ?? [],
    weekStart: weekStartAt,
    weekEnd: weekEndAt,
    now,
    statsBoundaryRunId: startBoundary.statsRunId,
    gymBoundaryRunId: startBoundary.gymEnergyRunId,
    statsEndingBoundaryRunId: endBoundary.statsRunId,
    gymEndingBoundaryRunId: endBoundary.gymEnergyRunId,
    requireEndingBoundary: true,
  }))

  const statSummary = Object.fromEntries(WEEKLY_METRIC_NAMES.map((metric) => {
    const known = calculated.map((member) => member.metrics[metric]).filter((value): value is number => value !== null)
    return [metric, { total: known.reduce((sum, value) => sum + value, 0), knownMembers: known.length }]
  }))
  const knownGymEnergy = calculated.map((member) => member.gymEnergy).filter((value): value is number => value !== null)
  const summary = {
    ...statSummary,
    gymEnergy: { total: knownGymEnergy.reduce((sum, value) => sum + value, 0), knownMembers: knownGymEnergy.length },
  }
  const allRunsCompleted = runIds.every((runId) => runsById.get(runId)?.status === "completed")
  const allMembersComplete = calculated.every((member) => member.status === "complete")
  const reportStatus = allRunsCompleted && allMembersComplete && calculated.length > 0 ? "complete" : "partial"
  const finalizedAt = new Date().toISOString()

  if (!db.batch) throw new Error("D1 transactional batch support is required to finalize immutable weekly reports.")
  const statements = [
    db.prepare(
      "INSERT OR IGNORE INTO faction_weekly_reports (faction_id, week_start_at, week_end_at, report_status, stats_start_run_id, stats_end_run_id, gym_start_run_id, gym_end_run_id, stats_start_captured_at, stats_end_captured_at, gym_start_captured_at, gym_end_captured_at, member_count, complete_member_count, summary_json, finalized_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      factionId, weekStartAt, weekEndAt, reportStatus,
      startBoundary.statsRunId, endBoundary.statsRunId, startBoundary.gymEnergyRunId, endBoundary.gymEnergyRunId,
      captureRows?.statsStartCapturedAt ?? null, captureRows?.statsEndCapturedAt ?? null,
      captureRows?.gymStartCapturedAt ?? null, captureRows?.gymEndCapturedAt ?? null,
      calculated.length, calculated.filter((member) => member.status === "complete").length,
      asJson(summary), finalizedAt, finalizedAt,
    ),
    ...calculated.map((member) => db.prepare(
      "INSERT OR IGNORE INTO faction_weekly_member_results (faction_id, week_start_at, user_id, member_name, position, level, participation, result_status, metrics_json, starting_networth, ending_networth, gym_energy, known_metric_count, anomaly_metrics_json, baseline_captured_at, ending_captured_at, ending_is_boundary, baseline_snapshot_id, ending_snapshot_id, gym_baseline_captured_at, gym_ending_captured_at, gym_ending_is_boundary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      factionId, weekStartAt, member.userId, member.name, member.position, member.level,
      member.participation, member.status, asJson(member.metrics), member.startingNetworth, member.endingNetworth,
      member.gymEnergy, member.knownMetricCount, asJson(member.anomalyMetrics),
      member.baselineCapturedAt, member.endingCapturedAt, member.endingIsBoundary ? 1 : 0,
      member.baselineSnapshotId === null ? null : Number(member.baselineSnapshotId),
      member.endingSnapshotId === null ? null : Number(member.endingSnapshotId),
      member.gymEnergyBaselineCapturedAt, member.gymEnergyEndingCapturedAt,
      member.gymEnergyEndingIsBoundary ? 1 : 0, finalizedAt,
    )),
  ]
  await db.batch(statements)
  return true
}

function sqliteBoolean(value: boolean | null): number | null {
  return value === null ? null : value ? 1 : 0
}

async function runFactionRosterCollection(env: WorkerEnv, run: FactionPerformanceRunRow, client: TornApiClient): Promise<void> {
  const payload = await client.getFactionMembersForRoster()
  const members = parseFactionRosterResponse(payload)
  if (members.length === 0) {
    throw new Error("Torn returned an empty faction roster; existing membership intervals were preserved.")
  }
  const capturedAt = new Date().toISOString()
  const db = requireDb(env)
  // A retried run may have persisted a subset from an earlier response. Replace
  // its child rows so members absent from the successful retry cannot linger.
  await db.prepare("DELETE FROM faction_member_roster_snapshots WHERE run_id = ?").bind(run.runId).run()

  await db.prepare(
    "INSERT INTO faction_roster_snapshots (run_id, faction_id, captured_at, scheduled_at, member_count, response_version) VALUES (?, ?, ?, ?, ?, 'torn-v2') ON CONFLICT(run_id) DO UPDATE SET captured_at = excluded.captured_at, member_count = excluded.member_count"
  ).bind(run.runId, run.factionId, capturedAt, run.scheduledAt, members.length).run()

  const activeRows = await db.prepare(
    "SELECT interval_id AS intervalId, user_id AS userId FROM faction_membership_intervals WHERE faction_id = ? AND left_observed_at IS NULL"
  ).bind(run.factionId).all<{ intervalId: string; userId: string }>()
  const activeByUser = new Map((activeRows.results ?? []).map((row) => [String(row.userId), String(row.intervalId)]))
  const seen = new Set<string>()

  for (const member of members) {
    seen.add(member.userId)
    const activeIntervalId = activeByUser.get(member.userId)
    const estimatedJoinedAt = member.daysInFaction === null
      ? null
      : new Date(Date.parse(capturedAt) - Math.max(0, member.daysInFaction) * DAY * 1000).toISOString()
    if (activeIntervalId) {
      await db.prepare(
        "UPDATE faction_membership_intervals SET member_name = ?, position = ?, level = ?, days_in_faction = ?, last_seen_at = ? WHERE interval_id = ? AND left_observed_at IS NULL"
      ).bind(member.name, member.position, member.level, member.daysInFaction, capturedAt, activeIntervalId).run()
    } else {
      await db.prepare(
        "INSERT INTO faction_membership_intervals (interval_id, faction_id, user_id, member_name, position, level, days_in_faction, estimated_joined_at, first_seen_at, last_seen_at, left_observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)"
      ).bind(crypto.randomUUID(), run.factionId, member.userId, member.name, member.position, member.level, member.daysInFaction, estimatedJoinedAt, capturedAt, capturedAt).run()
    }

    await db.prepare(
      "INSERT INTO faction_member_roster_snapshots (run_id, faction_id, user_id, captured_at, name, position, level, days_in_faction, last_action_status, last_action_timestamp, last_action_relative, status_description, status_details, status_state, status_until, status_color, is_revivable, revive_setting, is_on_wall, is_in_oc, has_early_discharge) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, user_id) DO UPDATE SET captured_at = excluded.captured_at, name = excluded.name, position = excluded.position, level = excluded.level, days_in_faction = excluded.days_in_faction, last_action_status = excluded.last_action_status, last_action_timestamp = excluded.last_action_timestamp, last_action_relative = excluded.last_action_relative, status_description = excluded.status_description, status_details = excluded.status_details, status_state = excluded.status_state, status_until = excluded.status_until, status_color = excluded.status_color, is_revivable = excluded.is_revivable, revive_setting = excluded.revive_setting, is_on_wall = excluded.is_on_wall, is_in_oc = excluded.is_in_oc, has_early_discharge = excluded.has_early_discharge"
    ).bind(
      run.runId, run.factionId, member.userId, capturedAt, member.name, member.position, member.level, member.daysInFaction,
      member.lastActionStatus, member.lastActionTimestamp, member.lastActionRelative, member.statusDescription, member.statusDetails,
      member.statusState, member.statusUntil, member.statusColor, sqliteBoolean(member.isRevivable), member.reviveSetting,
      sqliteBoolean(member.isOnWall), sqliteBoolean(member.isInOc), sqliteBoolean(member.hasEarlyDischarge),
    ).run()
  }

  for (const active of activeRows.results ?? []) {
    const userId = String(active.userId)
    if (seen.has(userId)) continue
    await db.prepare(
      "UPDATE faction_membership_intervals SET left_observed_at = ? WHERE interval_id = ? AND left_observed_at IS NULL"
    ).bind(capturedAt, String(active.intervalId)).run()
  }

  await finishFactionPerformanceRun(env, run, "completed", capturedAt)
}

function emptyFactionPublicStats(): ReturnType<typeof parseFactionPublicStatsResponse> {
  const metrics = Object.fromEntries(PERSONAL_STATS_HISTORICAL_NAMES.map((name) => [name, null])) as Record<(typeof PERSONAL_STATS_HISTORICAL_NAMES)[number], number | null>
  return { ...metrics, missingMetrics: [...PERSONAL_STATS_HISTORICAL_NAMES] }
}

async function saveFactionMemberStatSample(
  env: WorkerEnv,
  run: FactionPerformanceRunRow,
  userId: string,
  capturedAt: string,
  stats: ReturnType<typeof parseFactionPublicStatsResponse>,
  status: "complete" | "partial" | "failed",
  tornErrorCode: number | null = null,
): Promise<void> {
  const columns = FACTION_PUBLIC_STAT_COLUMNS.join(", ")
  const values = FACTION_PUBLIC_STAT_COLUMNS.map((name) => stats[name])
  const placeholders = Array.from({ length: values.length + 9 }, () => "?").join(", ")
  const updateColumns = [
    "captured_at", "scheduled_at", "collection_status", ...FACTION_PUBLIC_STAT_COLUMNS, "missing_metrics_json", "torn_error_code",
  ]
  const updateSql = updateColumns.map((column) => `${column} = excluded.${column}`).join(", ")
  await requireDb(env).prepare(
    `INSERT INTO faction_member_stat_snapshots (run_id, faction_id, user_id, captured_at, scheduled_at, response_variant, collection_status, ${columns}, missing_metrics_json, torn_error_code) VALUES (${placeholders}) ON CONFLICT(run_id, user_id) DO UPDATE SET ${updateSql}`
  ).bind(
    run.runId, run.factionId, userId, capturedAt, run.scheduledAt, "popular", status, ...values,
    asJson(stats.missingMetrics), tornErrorCode,
  ).run()
}

async function runFactionPersonalStatsCollectionPage(env: WorkerEnv, run: FactionPerformanceRunRow, client: TornApiClient): Promise<void> {
  let targetUserIds: string[]
  try {
    const parsed: unknown = run.targetUserIdsJson ? JSON.parse(run.targetUserIdsJson) : []
    targetUserIds = Array.isArray(parsed) ? Array.from(new Set(parsed.filter((value): value is string => typeof value === "string" && /^[1-9]\d*$/.test(value)))) : []
  } catch {
    throw new Error("Faction personalstats run has an invalid target list.")
  }
  let index = Math.max(0, Number(run.nextIndex) || 0)
  const endIndex = Math.min(targetUserIds.length, index + FACTION_PERFORMANCE_PAGE_SIZE)
  let partialCount = 0

  while (index < endIndex) {
    const userId = targetUserIds[index]
    let capturedAt = new Date().toISOString()
    let stats = emptyFactionPublicStats()
    let sampleStatus: "complete" | "partial" | "failed" = "failed"
    let tornErrorCode: number | null = null
    try {
      const payload = await client.getUserPersonalStatsFor(userId, { kind: "popular" })
      stats = parseFactionPublicStatsResponse(payload)
      capturedAt = new Date().toISOString()
      sampleStatus = stats.missingMetrics.length ? "partial" : "complete"
      if (sampleStatus === "partial") partialCount += 1
    } catch (error) {
      // Rate limits, transient Torn failures and network errors retry the same
      // member. Permanent per-member errors are recorded without blocking the
      // remaining roster. D1 writes stay outside this catch so storage failures
      // retry the queue message instead of becoming false member/API failures.
      if (error instanceof TornApiClientError &&
        (error.status === 429 || error.status >= 500 || error.code === 9)) {
        throw error
      }
      capturedAt = new Date().toISOString()
      partialCount += 1
      tornErrorCode = factionCollectionSafeError(error).tornCode
    }
    await saveFactionMemberStatSample(env, run, userId, capturedAt, stats, sampleStatus, tornErrorCode)
    index += 1
    if (index < endIndex) await new Promise((resolve) => setTimeout(resolve, 800))
    await requireDb(env).prepare(
      "UPDATE faction_performance_collection_runs SET next_index = ?, updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
    ).bind(index, new Date().toISOString(), run.runId).run()
  }

  if (index < targetUserIds.length) {
    await requireDb(env).prepare(
      "UPDATE faction_performance_collection_runs SET status = 'queued', updated_at = ? WHERE run_id = ? AND status NOT IN ('completed', 'partial', 'failed')"
    ).bind(new Date().toISOString(), run.runId).run()
    if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("Faction performance collection queue is not configured.")
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_PERFORMANCE_QUEUE_KIND, runId: run.runId })
    await requireDb(env).prepare(
      "UPDATE faction_performance_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ?"
    ).bind(new Date().toISOString(), new Date().toISOString(), run.runId).run()
    return
  }

  const failures = await requireDb(env).prepare(
    "SELECT COUNT(*) AS count FROM faction_member_stat_snapshots WHERE run_id = ? AND collection_status != 'complete'"
  ).bind(run.runId).first<{ count: number }>()
  const status = partialCount > 0 || Number(failures?.count ?? 0) > 0 ? "partial" : "completed"
  const capturedAt = new Date().toISOString()
  await finishFactionPerformanceRun(env, run, status, capturedAt, status === "partial" ? "One or more member stat samples were incomplete or unavailable." : null)
}

async function runFactionGymEnergyCollection(env: WorkerEnv, run: FactionPerformanceRunRow, client: TornApiClient): Promise<void> {
  const payload = await client.getFactionGymEnergyContributors()
  const contributors = parseFactionGymEnergyResponse(payload)
  const capturedAt = new Date().toISOString()
  let partial = false
  for (const contributor of contributors) {
    const status = contributor.value === null || contributor.inFaction === null ? "partial" : "complete"
    if (status === "partial") partial = true
    await requireDb(env).prepare(
      "INSERT INTO faction_gym_energy_snapshots (run_id, faction_id, user_id, captured_at, gym_energy_total, in_faction, collection_status) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, user_id) DO UPDATE SET captured_at = excluded.captured_at, gym_energy_total = excluded.gym_energy_total, in_faction = excluded.in_faction, collection_status = excluded.collection_status"
    ).bind(run.runId, run.factionId, contributor.userId, capturedAt, contributor.value, sqliteBoolean(contributor.inFaction), status).run()
  }
  await finishFactionPerformanceRun(env, run, partial ? "partial" : "completed", capturedAt, partial ? "One or more gym-energy values were missing." : null)
}

async function runFactionPerformanceCollection(env: WorkerEnv, runId: string): Promise<void> {
  const db = requireDb(env)
  const run = await db.prepare(
    "SELECT run_id AS runId, faction_id AS factionId, collection_kind AS collectionKind, status, scheduled_at AS scheduledAt, target_user_ids_json AS targetUserIdsJson, next_index AS nextIndex, last_enqueued_at AS lastEnqueuedAt FROM faction_performance_collection_runs WHERE run_id = ?"
  ).bind(runId).first<FactionPerformanceRunRow>()
  if (!run || run.status === "completed" || run.status === "partial" || run.status === "failed") return
  const apiKey = await loadOrganizationCredential(env, run.factionId, "torn")
    ?? (run.factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
  if (!apiKey) throw new Error("No valid Torn API credential is configured for this faction.")
  const now = new Date().toISOString()
  await db.prepare(
    "UPDATE faction_performance_collection_runs SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running')"
  ).bind(now, now, runId).run()
  const client = createTornApiClient(env, apiKey, "faction-performance-collection")
  if (run.collectionKind === "personalstats" && Number(run.nextIndex) === 0) {
    const keyInfoPayload = await client.getKeyInfo()
    const keyInfoRoot = isRecord(keyInfoPayload.info) ? keyInfoPayload.info : keyInfoPayload
    const access = isRecord(keyInfoRoot.access) ? keyInfoRoot.access : null
    const selections = isRecord(keyInfoRoot.selections) ? keyInfoRoot.selections : null
    console.info(JSON.stringify({
      event: "faction_collector_key_info",
      runId,
      factionId: run.factionId,
      access: access ?? null,
      selections: selections ?? null,
    }))
  }

  if (run.collectionKind === "roster") {
    await runFactionRosterCollection(env, run, client)
  } else if (run.collectionKind === "personalstats") {
    await runFactionPersonalStatsCollectionPage(env, run, client)
  } else if (run.collectionKind === "gym_energy") {
    await runFactionGymEnergyCollection(env, run, client)
  } else {
    throw new Error("Unknown faction performance collection kind.")
  }
}
async function saveCompanyKey(env: WorkerEnv, playerId: string, apiKey: string): Promise<void> {
  const encrypted = await encryptKey(env, apiKey)
  const now = new Date().toISOString()
  await requireDb(env).prepare("INSERT INTO company_keys (player_id, ciphertext, iv, last_four, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, updated_at = excluded.updated_at").bind(playerId, encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), now, now).run()
}
async function savedCompanyKey(env: WorkerEnv, playerId: string): Promise<string | null> {
  const row = await requireDb(env).prepare("SELECT ciphertext, iv FROM company_keys WHERE player_id = ?").bind(playerId).first<{ ciphertext: string; iv: string }>()
  return row ? decryptKey(env, row.ciphertext, row.iv) : null
}
async function saveCompanyApiKey(env: WorkerEnv, playerId: string, companyId: number, apiKey: string, profile: unknown): Promise<void> {
  const encrypted = await encryptKey(env, apiKey)
  const root = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : isRecord(profile) ? profile : {}
  const type = isRecord(root.type) ? root.type : {}
  const now = new Date().toISOString()
  await requireDb(env).prepare("INSERT INTO company_api_keys (player_id, company_id, ciphertext, iv, last_four, company_name, company_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, company_name = excluded.company_name, company_type = excluded.company_type, updated_at = excluded.updated_at").bind(playerId, String(companyId), encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), typeof root.name === "string" ? root.name : `Company #${companyId}`, typeof type.name === "string" ? type.name : null, now, now).run()
}
async function persistCompanyConnection(
  env: WorkerEnv,
  playerId: string,
  apiKey: string,
  validated: { companyId: number; profile: unknown; employees: unknown; stock: unknown; sourceTimestamp?: number | null },
  captureHistory = true,
  saveLegacyKey = true,
): Promise<void> {
  // The member's primary portal key may be retained in the legacy slot.
  // Secondary company credentials are stored only against their company ID.
  if (saveLegacyKey) await saveCompanyKey(env, playerId, apiKey)
  await saveCompanyApiKey(env, playerId, validated.companyId, apiKey, validated.profile)
  const profile = validated.profile
  const root = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : {}
  const type = isRecord(root.type) ? root.type : {}
  const companyName = typeof root.name === "string" ? root.name : `Company #${validated.companyId}`
  const companyType = typeof type.name === "string" ? type.name : null
  const db = requireDb(env)
  const existing = await db.prepare("SELECT employees_json FROM companies WHERE player_id = ? AND company_id = ?").bind(playerId, String(validated.companyId)).first<{ employees_json: string }>()
  const employeesJson = validated.employees ? asJson(validated.employees) : existing?.employees_json ?? "{}"
  const now = new Date().toISOString()
  const sourceMs = typeof validated.sourceTimestamp === "number" && Number.isFinite(validated.sourceTimestamp) && validated.sourceTimestamp > 0
    ? validated.sourceTimestamp * 1000
    : NaN
  const initialFetchedAt = Number.isFinite(sourceMs) && !Number.isNaN(new Date(sourceMs).getTime())
    ? new Date(sourceMs).toISOString()
    : now

  await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at")
    .bind(playerId, String(validated.companyId), companyName, companyType, asJson(profile), employeesJson, now).run()
  if (validated.stock !== null && validated.stock !== undefined) {
    await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at")
      .bind(playerId, String(validated.companyId), asJson(validated.stock), now).run()
  }

  // Connecting or signing in again must not append another historical point.
  // Create a one-time initialization baseline only when this company has no
  // saved profile, financial, or director history at all.
  if (captureHistory) {
    const [profileHistory, financialHistory, directorHistory] = await Promise.all([
      db.prepare("SELECT 1 AS found FROM company_snapshots WHERE player_id = ? AND company_id = ? LIMIT 1").bind(playerId, String(validated.companyId)).first<{ found: number }>(),
      db.prepare("SELECT 1 AS found FROM company_financial_snapshots WHERE player_id = ? AND company_id = ? LIMIT 1").bind(playerId, String(validated.companyId)).first<{ found: number }>(),
      db.prepare("SELECT 1 AS found FROM faction_director_snapshots WHERE player_id = ? AND company_id = ? LIMIT 1").bind(playerId, String(validated.companyId)).first<{ found: number }>(),
    ])
    if (!profileHistory && !financialHistory && !directorHistory) {
      await db.prepare("INSERT INTO company_snapshots (player_id, company_id, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?)")
        .bind(playerId, String(validated.companyId), asJson(profile), employeesJson, initialFetchedAt).run()
      if (validated.stock !== null && validated.stock !== undefined) {
        await db.prepare("INSERT INTO company_financial_snapshots (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?)")
          .bind(playerId, String(validated.companyId), asJson(validated.stock), initialFetchedAt).run()
      }
      try {
        await persistFactionDirectorSnapshot(env, profile, validated.stock, {
          kind: "initialization",
          sourceTimestamp: validated.sourceTimestamp,
        })
      } catch {
        /* The current company data is already persisted. */
      }
    }
  }
}
async function ensurePrimaryCompanyConnection(env: WorkerEnv, playerId: string): Promise<{ saved: boolean; companyId?: string }> {
  const db = requireDb(env)
  const existing = await db.prepare("SELECT company_id FROM company_api_keys WHERE player_id = ? ORDER BY updated_at DESC LIMIT 1").bind(playerId).first<{ company_id: string }>()
  if (existing) {
    const snapshot = await db.prepare("SELECT company_id FROM companies WHERE player_id = ? AND company_id = ?").bind(playerId, existing.company_id).first<{ company_id: string }>()
    if (snapshot) return { saved: true, companyId: existing.company_id }
    const existingKey = await savedCompanyApiKey(env, playerId, existing.company_id)
    if (existingKey) {
      const validated = await validateCompanyKey(env, existingKey, playerId)
      await persistCompanyConnection(env, playerId, existingKey, validated)
      return { saved: true, companyId: String(validated.companyId) }
    }
  }
  const director = await db.prepare("SELECT is_director FROM faction_member_cache WHERE player_id = ?").bind(playerId).first<{ is_director: number }>()
  if (director?.is_director !== 1) return { saved: false }
  const apiKey = await savedKey(env, playerId)
  if (!apiKey) return { saved: false }
  const validated = await validateCompanyKey(env, apiKey, playerId)
  await persistCompanyConnection(env, playerId, apiKey, validated)
  return { saved: true, companyId: String(validated.companyId) }
}

async function savedCompanyApiKey(env: WorkerEnv, playerId: string, companyId: string): Promise<string | null> {
  const row = await requireDb(env).prepare("SELECT ciphertext, iv FROM company_api_keys WHERE player_id = ? AND company_id = ?").bind(playerId, companyId).first<{ ciphertext: string; iv: string }>()
  return row ? decryptKey(env, row.ciphertext, row.iv) : null
}
async function companyKeyMeta(env: WorkerEnv, playerId: string): Promise<{ saved: boolean; lastFour?: string; updatedAt?: string }> {
  const legacy = await requireDb(env).prepare("SELECT last_four, updated_at FROM company_keys WHERE player_id = ?").bind(playerId).first<{ last_four: string; updated_at: string }>()
  const perCompany = await requireDb(env).prepare("SELECT last_four, updated_at FROM company_api_keys WHERE player_id = ? ORDER BY updated_at DESC LIMIT 1").bind(playerId).first<{ last_four: string; updated_at: string }>()
  const row = perCompany ?? legacy
  return row ? { saved: true, lastFour: row.last_four, updatedAt: row.updated_at } : { saved: false }
}
async function validateCompanyKey(env: WorkerEnv, apiKey: string, playerId?: string): Promise<{ companyId: number; profile: unknown; employees: unknown; stock: unknown; sourceTimestamp: number | null }> {
  const client = createTornApiClient(env, apiKey, "company-key-validation", playerId)
  let profile: unknown, employees: unknown = null, stock: unknown = null
  let sourceTimestamp: number | null = null
  try {
    const selections = await client.getCompanySelections()
    profile = selections.profile
    employees = selections.employees
    stock = selections.stock
    sourceTimestamp = selections.timestamp
  } catch {
    // A profile-capable login key should still be promoted even if the combined
    // endpoint rejects one optional selection. Try the individual endpoints.
    profile = await client.getCompanyProfile()
    const fallbackId = companyIdFromPayload(profile)
    if (!fallbackId) throw Object.assign(new Error("That key did not return a valid company profile. Use a key with company profile access."), { status: 403 })
    try { employees = await client.getCompanyEmployees() } catch { /* Preserve any existing employee snapshot. */ }
    try { stock = await client.getCompanyStock() } catch { /* Stock can be refreshed later if access is available. */ }
  }
  const companyId = companyIdFromPayload(profile)
  if (!companyId) throw Object.assign(new Error("That key did not return a valid company profile. Use a key with company profile access."), { status: 403 })
  return { companyId, profile, employees, stock, sourceTimestamp }
}
async function inspectDirectorKey(env: WorkerEnv, apiKey: string, playerId: string): Promise<{ isDirector: boolean; profile?: unknown }> {
  try {
    const client = createTornApiClient(env, apiKey, "director-key-validation", playerId)
    const jobPayload = await client.getUserJob()
    const job = isRecord(jobPayload) && isRecord(jobPayload.job) ? jobPayload.job : {}
    const position = typeof job.position === "string" ? job.position.trim().toLowerCase() : ""
    const jobCompanyId = job.id
    if (position !== "director" || (typeof jobCompanyId !== "number" && !(typeof jobCompanyId === "string" && /^\d+$/.test(jobCompanyId)))) {
      return { isDirector: false }
    }
    // /user/job is the authoritative director/permission signal. Confirm the
    // same company can be read using the combined profile, employees and stock endpoint.
    const selections = await client.getCompanySelections()
    const companyId = companyIdFromPayload(selections.profile)
    if (!companyId || String(companyId) !== String(jobCompanyId)) return { isDirector: false }
    return { isDirector: true, profile: selections.profile }
  } catch {
    return { isDirector: false }
  }
}
function companyIdFromPayload(payload: unknown): number | null {
  if (!isRecord(payload)) return null
  const company = isRecord(payload.company) ? payload.company : isRecord(payload.profile) ? payload.profile : payload
  const candidates = [company.id, company.company_id, company.companyId, company.ID, payload.company_id, payload.companyId]
  for (const candidate of candidates) {
    const id = typeof candidate === "number" ? candidate : typeof candidate === "string" && /^\d+$/.test(candidate) ? Number(candidate) : NaN
    if (Number.isSafeInteger(id) && id > 0) return id
  }
  return null
}

function tornError(error: unknown, origin: string): Response {
  if (error instanceof TornApiClientError) return jsonResponse({ error: error.message }, error.status, origin, error.retryAfter ? { "retry-after": error.retryAfter } : {})
  const status = isRecord(error) && typeof error.status === "number" ? error.status : 500
  return jsonResponse({ error: error instanceof Error ? error.message : "Unexpected server error." }, status, origin)
}

type GlobalCompanyType = { id: number; name: string }
type GlobalRankingRunRow = {
  run_id: string; source: string; status: string; types_json: string; type_index: number; page_offset: number;
  expected_total: number | null; companies_seen: number; snapshot_fetched_at: string; admin_job_id: string | null;
  lease_until: number; started_at: string; updated_at: string
}

async function ensureGlobalRankingRefreshSchema(env: WorkerEnv): Promise<void> {
  const db = requireDb(env)
  await db.prepare("CREATE TABLE IF NOT EXISTS global_rankings_refresh_runs (run_id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL, types_json TEXT NOT NULL, type_index INTEGER NOT NULL DEFAULT 0, page_offset INTEGER NOT NULL DEFAULT 0, expected_total INTEGER, companies_seen INTEGER NOT NULL DEFAULT 0, snapshot_fetched_at TEXT NOT NULL, admin_job_id TEXT, lease_until INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT, error_message TEXT)").run()
  await db.prepare("CREATE TABLE IF NOT EXISTS global_rankings_refresh_pages (run_id TEXT NOT NULL, type_index INTEGER NOT NULL, page_offset INTEGER NOT NULL, companies_json TEXT NOT NULL, PRIMARY KEY (run_id, type_index, page_offset))").run()
}

async function fetchGlobalCompanyTypeCatalog(apiKey: string): Promise<GlobalCompanyType[]> {
  // A complete, validated type catalog is required before creating a durable cache-refresh run.
  const response = await trackedTornFetch("global-company-type-catalog", "https://api.torn.com/v2/torn/companies", {
    headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  })
  const body = await response.text()
  if (!response.ok) {
    let message = "Torn could not provide the company type catalog."
    try { const payload = JSON.parse(body); if (isRecord(payload) && isRecord(payload.error)) message = typeof payload.error.error === "string" ? payload.error.error : message } catch { /* Keep the fallback message. */ }
    throw Object.assign(new Error(message), { status: response.status === 429 ? 429 : 502 })
  }
  let payload: unknown
  try { payload = JSON.parse(body) } catch { throw Object.assign(new Error("Torn returned malformed company type metadata."), { status: 502 }) }
  // Torn may return an API error object with HTTP 200. Detect it before treating
  // an empty error payload as a malformed company-type catalog.
  if (isRecord(payload) && isRecord(payload.error)) {
    const message = typeof payload.error.error === "string" && payload.error.error.trim()
      ? payload.error.error
      : "Torn rejected the global company type catalog request."
    throw Object.assign(new Error(message), { status: response.status === 429 ? 429 : 502 })
  }
  const root = isRecord(payload)
    ? (Array.isArray(payload.companies) || isRecord(payload.companies) ? payload.companies
      : Array.isArray(payload.company_types) || isRecord(payload.company_types) ? payload.company_types : payload)
    : payload
  const entries = Array.isArray(root) ? root : isRecord(root) ? Object.values(root) : []
  const byId = new Map<number, GlobalCompanyType>()
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    const id = positiveId(entry.id ?? entry.type_id ?? entry.typeId ?? entry.company_type_id)
    if (!id) continue
    const typeId = Number(id)
    byId.set(typeId, { id: typeId, name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : "Type #" + typeId })
  }
  const types = Array.from(byId.values()).sort((a, b) => a.id - b.id)
  if (!types.length) throw Object.assign(new Error("Torn returned no valid company type IDs; the existing ranking cache was preserved."), { status: 502 })
  return types
}

async function getGlobalRankingApiKey(env: WorkerEnv): Promise<string> {
  // Use the service-owned master Torn key for shared Torn company
  // directory/ranking data. Keep the Custom Access service key as a fallback,
  // and never borrow a member's personal key.
  const serviceKey = serviceFullAccessApiKey(env)
  if (serviceKey) return serviceKey
  const customAccess = env.TORN_API_KEY_CUSTOM?.trim()
  if (customAccess) return customAccess
  throw Object.assign(new Error("No Worker-owned Torn service API key is configured for shared company-ranking requests."), { status: 503 })
}


type LatestGlobalCompanyRankRow = {
  reportingDay: string; companyId: string; companyName: string; companyType: string; companyTypeId: number
  globalRank: number; typeRank: number; companyTypeCount: number; starRating: number | null
  weeklyIncome: number; dailyIncome: number | null; sourceFetchedAt: string; capturedAt: string
}

async function getLatestGlobalCompanyRankRows(db: D1Database): Promise<LatestGlobalCompanyRankRow[]> {
  const latest = await db.prepare("SELECT MAX(reporting_day) AS reportingDay FROM global_company_rank_snapshots")
    .first<{ reportingDay: string | null }>()
  if (!latest?.reportingDay) return []
  const result = await db.prepare(
    "SELECT reporting_day AS reportingDay, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, global_rank AS globalRank, type_rank AS typeRank, company_type_count AS companyTypeCount, star_rating AS starRating, weekly_income AS weeklyIncome, daily_income AS dailyIncome, source_fetched_at AS sourceFetchedAt, captured_at AS capturedAt FROM global_company_rank_snapshots WHERE reporting_day = ? ORDER BY company_type_id ASC, type_rank ASC"
  ).bind(latest.reportingDay).all<LatestGlobalCompanyRankRow>()
  return result.results ?? []
}

/** One daily Torn CSV replaces the paginated global-company crawl. */
async function captureDailyGlobalCompanySnapshot(env: WorkerEnv, scheduledAt: string): Promise<{
  companyCount: number; companyTypeCount: number; trackedCompanyCount: number
  benchmarkCompanyCount: number; reportingDay: string; capturedAt: string
}> {
  const db = requireDb(env)
  if (!Number.isFinite(Date.parse(scheduledAt))) throw new Error("The daily global-company snapshot schedule timestamp is invalid.")
  const apiKey = await getGlobalRankingApiKey(env)
  const sourceStartedAt = new Date().toISOString()
  const [types, csvResponse] = await Promise.all([
    fetchGlobalCompanyTypeCatalog(apiKey),
    trackedTornFetch("global-company-daily-snapshot", "https://api.torn.com/v2/company/snapshot", {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "text/csv" },
      signal: AbortSignal.timeout(20000),
    }),
  ])
  const csv = await csvResponse.text()
  if (!csvResponse.ok) {
    let message = "Torn could not provide the daily global-company snapshot."
    try { const payload = JSON.parse(csv); if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.error === "string") message = payload.error.error } catch { /* Non-JSON CSV error body. */ }
    throw Object.assign(new Error(message), { status: csvResponse.status === 429 ? 429 : 502 })
  }
  const typeNames = new Map(types.map((type) => [type.id, type.name]))
  const companies = parseCompanySnapshotCsv(csv, typeNames)
  const previousSnapshot = await db.prepare(
    "SELECT company_count AS companyCount FROM global_star_income_buffer_snapshots ORDER BY reporting_day DESC LIMIT 1"
  ).first<{ companyCount: number | null }>()
  assertCompanySnapshotCompleteness(companies.length, previousSnapshot?.companyCount ?? null)
  const sourceCompletedAt = new Date().toISOString()
  // 00:10 UTC is 19:10 EST / 20:10 EDT on the prior Eastern calendar date.
  // It captures the UTC/TCT company day that just ended, not the date the cron fires.
  const reportingDay = companySnapshotReportingDay(scheduledAt)

  // Full global rows stay in Worker memory. D1 only keeps connected companies
  // and current confirmed Naughty Souls faction directors.
  const trackedQuery = await db.prepare(
    "SELECT company_id AS companyId FROM companies UNION SELECT company_id AS companyId FROM faction_member_cache WHERE faction_id = '8317' AND is_director = 1 AND company_id IS NOT NULL"
  ).all<{ companyId: string }>()
  const trackedIds = new Set((trackedQuery.results ?? []).map((row) => String(row.companyId)).filter((id) => /^[1-9]\d*$/.test(id)))
  const rankedCompanies = rankTrackedCompanySnapshotRows(companies, trackedIds)
  if (trackedIds.size === 0) {
    throw new Error("No portal-tracked company IDs were available for the daily global ranking snapshot; the prior complete snapshot was preserved.")
  }
  if (rankedCompanies.length === 0) {
    throw new Error(`The daily global company CSV did not contain any of the ${trackedIds.size} portal-tracked companies; no placement snapshot was published.`)
  }
  if (rankedCompanies.some((row) => !Number.isSafeInteger(row.companyTypeCount) || row.companyTypeCount < 1)) {
    throw new Error("A tracked global company rank had no valid all-star company-type denominator; the prior snapshot was preserved.")
  }
  const starIncomeBuffers = buildRankedGlobalStarIncomeBuffers(companies.map((company) => ({
    companyTypeId: company.companyTypeId, companyType: company.companyType,
    starRating: company.starRating, weeklyIncome: company.weeklyIncome,
  })))
  if (!starIncomeBuffers.length) throw new Error("Torn's daily company snapshot contained no valid weekly-income/star-rating benchmarks; the previous complete snapshot was preserved.")

  const rankingTuples = rankedCompanies.map((row) => [
    reportingDay, row.companyId, row.companyName, row.companyType, row.companyTypeId,
    row.globalRank, row.typeRank, row.companyTypeCount, row.starRating, row.weeklyIncome,
    row.dailyIncome, row.averageDailyIncome, "", sourceCompletedAt, sourceCompletedAt, "torn-company-daily-snapshot",
  ])
  const bufferTuples = starIncomeBuffers.map((row) => [
    reportingDay, row.companyTypeId, row.companyType, row.starRating, row.minWeeklyIncome,
    row.maxWeeklyIncome, null, row.companyCount, sourceStartedAt, sourceCompletedAt,
  ])
  const benchmarkCompanyCount = starIncomeBuffers.reduce((sum, row) => sum + row.companyCount, 0)
  const companyTypeCount = new Set(companies.map((row) => row.companyTypeId)).size
  if (!db.batch) throw new Error("D1 batch support is required to atomically publish the daily global-company snapshot.")

  await db.batch([
    // Clear same-day rows first. Missing or unrankable IDs must not expose stale ranks.
    db.prepare("DELETE FROM global_company_rank_snapshots WHERE reporting_day = ? AND company_id IN (SELECT value FROM json_each(?))")
      .bind(reportingDay, asJson(Array.from(trackedIds))),
    db.prepare("INSERT INTO global_company_rank_snapshots (reporting_day, company_id, company_name, company_type, company_type_id, global_rank, type_rank, company_type_count, star_rating, weekly_income, daily_income, average_daily_income, director_name, source_fetched_at, captured_at, source) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'), json_extract(value, '$[12]'), json_extract(value, '$[13]'), json_extract(value, '$[14]'), json_extract(value, '$[15]') FROM json_each(?) WHERE 1 ON CONFLICT(reporting_day, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, company_type_id = excluded.company_type_id, global_rank = excluded.global_rank, type_rank = excluded.type_rank, company_type_count = excluded.company_type_count, star_rating = excluded.star_rating, weekly_income = excluded.weekly_income, daily_income = excluded.daily_income, average_daily_income = excluded.average_daily_income, director_name = excluded.director_name, source_fetched_at = excluded.source_fetched_at, captured_at = excluded.captured_at, source = excluded.source")
      .bind(asJson(rankingTuples)),
    db.prepare("INSERT INTO global_star_income_buffers (reporting_day, company_type_id, company_type, star_rating, min_weekly_income, max_weekly_income, third_lowest_weekly_income, company_count, source_started_at, captured_at) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), json_extract(value, '$[9]') FROM json_each(?) WHERE 1 ON CONFLICT(reporting_day, company_type_id, star_rating) DO UPDATE SET company_type = excluded.company_type, min_weekly_income = excluded.min_weekly_income, max_weekly_income = excluded.max_weekly_income, third_lowest_weekly_income = excluded.third_lowest_weekly_income, company_count = excluded.company_count, source_started_at = excluded.source_started_at, captured_at = excluded.captured_at")
      .bind(asJson(bufferTuples)),
    db.prepare("INSERT INTO global_star_income_buffer_snapshots (reporting_day, scheduled_at, source_started_at, source_completed_at, company_count, benchmark_company_count, company_type_count, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(reporting_day) DO UPDATE SET scheduled_at = excluded.scheduled_at, source_started_at = excluded.source_started_at, source_completed_at = excluded.source_completed_at, company_count = excluded.company_count, benchmark_company_count = excluded.benchmark_company_count, company_type_count = excluded.company_type_count, captured_at = excluded.captured_at")
      .bind(reportingDay, scheduledAt, sourceStartedAt, sourceCompletedAt, companies.length, benchmarkCompanyCount, companyTypeCount, sourceCompletedAt),
  ])
  return { companyCount: companies.length, companyTypeCount, trackedCompanyCount: rankedCompanies.length, benchmarkCompanyCount, reportingDay, capturedAt: sourceCompletedAt }
}

async function startGlobalRankingRefresh(env: WorkerEnv, scheduledAt: string): Promise<{ runId: string }> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The resumable global star-income buffer queue is not configured.")
  const db = requireDb(env)
  await ensureGlobalRankingRefreshSchema(env)
  const active = await db.prepare("SELECT run_id AS runId FROM global_rankings_refresh_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")
    .first<{ runId: string }>()
  if (active) return { runId: active.runId }
  const apiKey = await getGlobalRankingApiKey(env)
  const types = await fetchGlobalCompanyTypeCatalog(apiKey)
  const now = new Date().toISOString()
  if (!Number.isFinite(Date.parse(scheduledAt))) throw new Error("The scheduled global star-income capture timestamp is invalid.")
  const runId = randomToken().slice(0, 24)
  await db.prepare("INSERT INTO global_rankings_refresh_runs (run_id, source, status, types_json, type_index, page_offset, expected_total, companies_seen, snapshot_fetched_at, admin_job_id, lease_until, started_at, updated_at) VALUES (?, 'scheduled', 'running', ?, 0, 0, NULL, 0, ?, NULL, 0, ?, ?)")
    .bind(runId, asJson(types), scheduledAt, now, now).run()
  try {
    await env.GLOBAL_RANKINGS_QUEUE.send({ runId })
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 220) : "Could not enqueue the weekly star-income buffer collection."
    await db.prepare("UPDATE global_rankings_refresh_runs SET status = 'failed', finished_at = ?, updated_at = ?, error_message = ? WHERE run_id = ? AND status = 'running'")
      .bind(new Date().toISOString(), new Date().toISOString(), message, runId).run()
    throw new Error("Could not queue the weekly star-income buffer collection: " + message)
  }
  return { runId }
}

async function markGlobalRankingRunFailed(env: WorkerEnv, runId: string, error: unknown): Promise<void> {
  const db = requireDb(env)
  const run = await db.prepare("SELECT run_id, source, status, types_json, type_index, page_offset, expected_total, companies_seen, snapshot_fetched_at, admin_job_id, lease_until, started_at, updated_at FROM global_rankings_refresh_runs WHERE run_id = ?")
    .bind(runId).first<GlobalRankingRunRow>()
  if (!run || run.status !== "running") return
  const message = error instanceof Error ? error.message.slice(0, 220) : "Global company rankings refresh failed unexpectedly."
  const now = new Date().toISOString()
  await db.prepare("UPDATE global_rankings_refresh_runs SET status = 'failed', lease_until = 0, finished_at = ?, updated_at = ?, error_message = ? WHERE run_id = ? AND status = 'running'")
    .bind(now, now, message, runId).run()
  await db.prepare("DELETE FROM global_rankings_refresh_pages WHERE run_id = ?").bind(runId).run()
}

async function finalizeGlobalRankingRefresh(env: WorkerEnv, run: GlobalRankingRunRow, types: GlobalCompanyType[]): Promise<void> {
  const db = requireDb(env)
  const pages = await db.prepare("SELECT type_index AS typeIndex, page_offset AS pageOffset, companies_json AS companiesJson FROM global_rankings_refresh_pages WHERE run_id = ? ORDER BY type_index, page_offset")
    .bind(run.run_id).all<{ typeIndex: number; pageOffset: number; companiesJson: string }>()
  const companyIds = new Set<string>()
  const combined = new Map<string, GlobalStarIncomeBufferPage>()
  let stagedCompanyCount = 0
  for (const page of pages.results ?? []) {
    const type = types[Number(page.typeIndex)]
    if (!type) throw new Error("Staged data referenced an unknown company type; the prior star-income buffer snapshot was preserved.")
    let parsed: unknown
    try { parsed = JSON.parse(page.companiesJson) } catch { throw new Error("Staged page data was malformed; the prior star-income buffer snapshot was preserved.") }
    // Queue pages created before this compact-aggregate release contain raw company
    // rows. Convert those staged rows in place during finalization so an in-flight
    // weekly run can finish safely across the deployment boundary.
    let stagedIds: unknown[]
    let stagedBuffers: unknown[]
    if (Array.isArray(parsed)) {
      const legacyInputs: GlobalStarIncomeBufferInput[] = []
      stagedIds = []
      for (const value of parsed) {
        if (!isRecord(value)) throw new Error("Legacy staged company row was malformed; the prior snapshot was preserved.")
        const id = positiveId(value.id ?? value.company_id ?? value.companyId ?? value.ID)
        if (!id) throw new Error("Legacy staged company row had no valid ID; the prior snapshot was preserved.")
        stagedIds.push(id)
        const rowType = isRecord(value.type) ? value.type : {}
        const rowTypeId = positiveId(rowType.id ?? value.company_type_id ?? value.companyTypeId)
        if (rowTypeId !== null && Number(rowTypeId) !== type.id) throw new Error("Legacy staged company row had a mismatched type; the prior snapshot was preserved.")
        const income = isRecord(value.income) ? value.income : {}
        legacyInputs.push({
          companyTypeId: type.id,
          companyType: typeof rowType.name === "string" && rowType.name.trim() ? rowType.name.trim() : type.name,
          starRating: numericField(value.rating ?? value.stars ?? value.star_rating),
          weeklyIncome: numericField(income.weekly ?? value.weekly_income ?? value.weeklyIncome),
        })
      }
      stagedBuffers = buildGlobalStarIncomeBuffers(legacyInputs)
    } else if (isRecord(parsed) && Array.isArray(parsed.companyIds) && Array.isArray(parsed.buffers)) {
      stagedIds = parsed.companyIds
      stagedBuffers = parsed.buffers
    } else {
      throw new Error("Staged page aggregate was incomplete; the prior snapshot was preserved.")
    }
    for (const value of stagedIds) {
      const id = positiveId(value)
      if (!id) throw new Error("Torn returned a company row without a valid ID; the prior snapshot was preserved.")
      if (companyIds.has(id)) throw new Error("Torn returned duplicate company IDs across company types; the prior snapshot was preserved.")
      companyIds.add(id)
    }
    stagedCompanyCount += stagedIds.length
    for (const value of stagedBuffers) {
      if (!isRecord(value)) throw new Error("Staged star-income aggregate was malformed; the prior snapshot was preserved.")
      const typeId = numericField(value.companyTypeId), star = numericField(value.starRating)
      const minimum = numericField(value.minWeeklyIncome), maximum = numericField(value.maxWeeklyIncome)
      const third = numericField(value.thirdLowestWeeklyIncome)
      const count = numericField(value.companyCount)
      const lowest = value.lowestWeeklyIncomes
      if (typeId !== type.id || star === null || minimum === null || maximum === null || count === null ||
        !Number.isInteger(count) || count <= 0 || minimum > maximum || !Array.isArray(lowest) ||
        lowest.length !== Math.min(3, count) || lowest.some((entry, index) =>
          typeof entry !== "number" || !Number.isFinite(entry) || (index > 0 && entry < lowest[index - 1])) ||
        (star !== 0 && lowest.some(entry => entry === 0)) ||
        (lowest.length > 0 && lowest[0] !== minimum) ||
        (lowest.length === 3 ? third !== lowest[2] : third !== null)) {
        throw new Error("Staged star-income aggregate failed validation; the prior snapshot was preserved.")
      }
      const key = typeId + ":" + star
      const current = combined.get(key)
      if (current) {
        current.minWeeklyIncome = Math.min(current.minWeeklyIncome, minimum)
        current.maxWeeklyIncome = Math.max(current.maxWeeklyIncome, maximum)
        current.companyCount += count
        current.lowestWeeklyIncomes = [...current.lowestWeeklyIncomes, ...lowest].sort((a, b) => a - b).slice(0, 3)
        current.thirdLowestWeeklyIncome = current.lowestWeeklyIncomes.length === 3 ? current.lowestWeeklyIncomes[2] : null
      } else combined.set(key, {
        companyTypeId: typeId,
        companyType: typeof value.companyType === "string" && value.companyType.trim() ? value.companyType : type.name,
        starRating: star, minWeeklyIncome: minimum, maxWeeklyIncome: maximum,
        thirdLowestWeeklyIncome: third, companyCount: count, lowestWeeklyIncomes: [...lowest],
      })
    }
  }
  if (stagedCompanyCount !== run.companies_seen) throw new Error("Staged company count did not match saved queue progress; the prior snapshot was preserved.")
  if (!stagedCompanyCount || companyIds.size !== stagedCompanyCount) throw new Error("Torn returned an incomplete or duplicate company-ID set; the prior snapshot was preserved.")
  const buffers = Array.from(combined.values()).sort((a, b) => a.companyTypeId - b.companyTypeId || a.starRating - b.starRating)
  if (!buffers.length) throw new Error("Torn returned no valid star-rating and weekly-income benchmarks; the prior snapshot was preserved.")

  const scheduledAt = run.snapshot_fetched_at
  const sourceStartedAt = run.started_at
  const sourceCompletedAt = new Date().toISOString()
  if (!Number.isFinite(Date.parse(scheduledAt)) || !Number.isFinite(Date.parse(sourceStartedAt))) throw new Error("The weekly star-income capture did not have valid scheduled and source timestamps.")
  const reportingDay = weeklyFactionReportingDay(scheduledAt)
  const benchmarkCompanyCount = buffers.reduce((sum, row) => sum + row.companyCount, 0)
  const tuples = buffers.map(row => [
    reportingDay, row.companyTypeId, row.companyType, row.starRating, row.minWeeklyIncome, row.maxWeeklyIncome,
    row.thirdLowestWeeklyIncome, row.companyCount, sourceStartedAt, sourceCompletedAt,
  ])
  if (!db.batch) throw new Error("D1 batch support is required to publish a complete weekly star-income snapshot; the prior snapshot was preserved.")
  await db.batch([
    db.prepare("INSERT INTO global_star_income_buffers (reporting_day, company_type_id, company_type, star_rating, min_weekly_income, max_weekly_income, third_lowest_weekly_income, company_count, source_started_at, captured_at) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), json_extract(value, '$[9]') FROM json_each(?) WHERE 1 ON CONFLICT(reporting_day, company_type_id, star_rating) DO UPDATE SET company_type = excluded.company_type, min_weekly_income = excluded.min_weekly_income, max_weekly_income = excluded.max_weekly_income, third_lowest_weekly_income = excluded.third_lowest_weekly_income, company_count = excluded.company_count, source_started_at = excluded.source_started_at, captured_at = excluded.captured_at").bind(asJson(tuples)),
    db.prepare("INSERT INTO global_star_income_buffer_snapshots (reporting_day, scheduled_at, source_started_at, source_completed_at, company_count, benchmark_company_count, company_type_count, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(reporting_day) DO UPDATE SET scheduled_at = excluded.scheduled_at, source_started_at = excluded.source_started_at, source_completed_at = excluded.source_completed_at, company_count = excluded.company_count, benchmark_company_count = excluded.benchmark_company_count, company_type_count = excluded.company_type_count, captured_at = excluded.captured_at")
      .bind(reportingDay, scheduledAt, sourceStartedAt, sourceCompletedAt, stagedCompanyCount, benchmarkCompanyCount, new Set(types.map(type => type.id)).size, sourceCompletedAt),
  ])
  const now = new Date().toISOString()
  await db.prepare("UPDATE global_rankings_refresh_runs SET status = 'completed', lease_until = 0, finished_at = ?, updated_at = ?, error_message = NULL WHERE run_id = ? AND status = 'running'")
    .bind(now, now, run.run_id).run()
  await db.prepare("DELETE FROM global_rankings_refresh_pages WHERE run_id = ?").bind(run.run_id).run()
}

async function processGlobalRankingQueueMessage(env: WorkerEnv, runId: string): Promise<"busy" | "pending" | "complete"> {
  const db = requireDb(env)
  await ensureGlobalRankingRefreshSchema(env)
  const nowSeconds = Math.floor(Date.now() / 1000)
  const leaseUntil = nowSeconds + 45
  const claim = await db.prepare("UPDATE global_rankings_refresh_runs SET lease_until = ?, updated_at = ? WHERE run_id = ? AND status = 'running' AND lease_until < ?")
    .bind(leaseUntil, new Date().toISOString(), runId, nowSeconds).run()
  if (claim.meta?.changes === 0) {
    const current = await db.prepare("SELECT status FROM global_rankings_refresh_runs WHERE run_id = ?").bind(runId).first<{ status: string }>()
    return current?.status === "running" ? "busy" : "complete"
  }
  let run = await db.prepare("SELECT run_id, source, status, types_json, type_index, page_offset, expected_total, companies_seen, snapshot_fetched_at, admin_job_id, lease_until, started_at, updated_at FROM global_rankings_refresh_runs WHERE run_id = ?")
    .bind(runId).first<GlobalRankingRunRow>()
  if (!run || run.status !== "running") return "complete"
  try {
    let typesValue: unknown
    try { typesValue = JSON.parse(run.types_json) } catch { throw new Error("Saved global-ranking type catalogue was malformed; the existing cache was preserved.") }
    if (!Array.isArray(typesValue) || typesValue.some((item) => !isRecord(item) || !Number.isFinite(Number(item.id)) || typeof item.name !== "string")) throw new Error("Saved global-ranking type catalogue was incomplete; the existing cache was preserved.")
    const types = typesValue as GlobalCompanyType[]
    if (!types.length) throw new Error("Saved global-ranking type catalogue is empty; the existing cache was preserved.")
    const key = await getGlobalRankingApiKey(env)
    let typeIndex = Number(run.type_index)
    let offset = Number(run.page_offset)
    let expectedTotal = run.expected_total === null ? null : Number(run.expected_total)
    let companiesSeen = Number(run.companies_seen)
    const pageSize = 100
    const maxPagesPerInvocation = GLOBAL_RANKING_PAGES_PER_QUEUE_MESSAGE
    for (let pageNumber = 0; pageNumber < maxPagesPerInvocation && typeIndex < types.length; pageNumber++) {
      const type = types[typeIndex]
      const response = await trackedTornFetch("global-company-ranking-page", "https://api.torn.com/v2/company/" + type.id + "/companies?offset=" + offset + "&limit=" + pageSize, {
        headers: { Authorization: "ApiKey " + key, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      })
      const body = await response.text()
      if (!response.ok) {
        let message = "Torn could not provide companies for " + type.name + " (type #" + type.id + ")."
        try { const payload = JSON.parse(body); if (isRecord(payload) && isRecord(payload.error)) message = typeof payload.error.error === "string" ? payload.error.error : message } catch { /* Keep the fallback message. */ }
        throw Object.assign(new Error(message), { status: response.status === 429 ? 429 : 502 })
      }
      let payload: unknown
      try { payload = JSON.parse(body) } catch { throw new Error("Torn returned malformed company-list data for type #" + type.id + "; the existing cache was preserved.") }
      if (!isRecord(payload) || !Array.isArray(payload.companies)) throw new Error("Torn returned no company list for type #" + type.id + "; the existing cache was preserved.")
      if (payload.companies.some((item) => !isRecord(item))) throw new Error("Torn returned a malformed company row for type #" + type.id + ".")
      const rows = payload.companies as Record<string, unknown>[]
      const metadata = isRecord(payload._metadata) ? payload._metadata : {}
      const metadataTotal = numericField(metadata.total)
      if (metadataTotal !== null && expectedTotal !== null && expectedTotal !== metadataTotal) throw new Error("Torn company-list total changed during type #" + type.id + " pagination.")
      if (metadataTotal !== null) expectedTotal = metadataTotal
      const nextOffset = offset + rows.length
      if (expectedTotal !== null && nextOffset > expectedTotal) throw new Error("Torn returned more companies than its declared total for type #" + type.id + ".")
      if (expectedTotal !== null && rows.length === 0 && offset < expectedTotal) throw new Error("Torn returned an incomplete company list for type #" + type.id + "; the existing cache was preserved.")
      const pageCompanyIds: string[] = []
      const pageInputs: GlobalStarIncomeBufferInput[] = []
      for (const row of rows) {
        const companyId = positiveId(row.id ?? row.company_id ?? row.companyId ?? row.ID)
        if (!companyId) throw new Error("Torn returned a company row without a valid ID; the prior snapshot was preserved.")
        const rowType = isRecord(row.type) ? row.type : {}
        const rowTypeId = positiveId(rowType.id ?? row.company_type_id ?? row.companyTypeId)
        if (rowTypeId !== null && Number(rowTypeId) !== type.id) throw new Error("Torn returned a company under a mismatched type; the prior snapshot was preserved.")
        const income = isRecord(row.income) ? row.income : {}
        pageCompanyIds.push(companyId)
        pageInputs.push({
          companyTypeId: type.id,
          companyType: typeof rowType.name === "string" && rowType.name.trim() ? rowType.name.trim() : type.name,
          starRating: numericField(row.rating ?? row.stars ?? row.star_rating),
          weeklyIncome: numericField(income.weekly ?? row.weekly_income ?? row.weeklyIncome),
        })
      }
      await db.prepare("INSERT INTO global_rankings_refresh_pages (run_id, type_index, page_offset, companies_json) VALUES (?, ?, ?, ?) ON CONFLICT(run_id, type_index, page_offset) DO UPDATE SET companies_json = excluded.companies_json")
        .bind(runId, typeIndex, offset, asJson({ companyIds: pageCompanyIds, buffers: buildGlobalStarIncomeBuffers(pageInputs) })).run()
      companiesSeen += rows.length
      const typeFinished = expectedTotal !== null
        ? nextOffset === expectedTotal
        : rows.length < pageSize
      if (typeFinished) {
        typeIndex += 1
        offset = 0
        expectedTotal = null
      } else {
        offset = nextOffset
      }
      const updatedAt = new Date().toISOString()
      await db.prepare("UPDATE global_rankings_refresh_runs SET type_index = ?, page_offset = ?, expected_total = ?, companies_seen = ?, lease_until = ?, updated_at = ? WHERE run_id = ? AND status = 'running' AND lease_until = ?")
        .bind(typeIndex, offset, expectedTotal, companiesSeen, leaseUntil, updatedAt, runId, leaseUntil).run()
    }
    run = { ...run, type_index: typeIndex, page_offset: offset, expected_total: expectedTotal, companies_seen: companiesSeen, lease_until: leaseUntil, updated_at: new Date().toISOString() }
    if (typeIndex >= types.length) {
      await finalizeGlobalRankingRefresh(env, run, types)
      return "complete"
    }
    if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The resumable global-ranking queue binding is missing.")
    await env.GLOBAL_RANKINGS_QUEUE.send({ runId })
    await db.prepare("UPDATE global_rankings_refresh_runs SET lease_until = 0, updated_at = ? WHERE run_id = ? AND status = 'running' AND lease_until = ?")
      .bind(new Date().toISOString(), runId, leaseUntil).run()
    return "pending"
  } catch (error) {
    await db.prepare("UPDATE global_rankings_refresh_runs SET lease_until = 0, updated_at = ? WHERE run_id = ? AND status = 'running' AND lease_until = ?")
      .bind(new Date().toISOString(), runId, leaseUntil).run().catch(() => undefined)
    throw error
  }
}

async function purgeHalloweenMemberData(env: WorkerEnv, playerId: string): Promise<void> {
  const db = requireDb(env)
  await db.prepare("DELETE FROM halloween_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_event_logs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_attack_metrics_jobs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_live_snapshots WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_collection_jobs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_live_snapshot_jobs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_member_event_slots WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM halloween_api_throttles WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM christmas_town_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM christmas_town_event_logs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM christmas_town_collection_jobs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("UPDATE administrators SET revoked_by = 'system', revoked_at = ? WHERE player_id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), playerId).run()
}

async function removeDepartedFactionAccess(env: WorkerEnv, playerId: string): Promise<void> {
  const db = requireDb(env)
  // Revoke the durable admin role first. If later archive/session cleanup fails,
  // administrator access is still removed immediately.
  await db.prepare("UPDATE administrators SET revoked_by = 'system', revoked_at = ? WHERE player_id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), playerId).run()
  await purgeHalloweenMemberData(env, playerId)
  // Private owner-key data is live-only and is removed immediately on a
  // confirmed faction departure. It is never retained as faction history.
  await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM member_private_live_api_throttles WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM gym_training_historical_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM gym_training_collection_jobs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM gym_training_event_logs WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM sessions WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM api_keys WHERE player_id = ?").bind(playerId).run()
  await db.prepare("DELETE FROM faction_member_cache WHERE player_id = ?").bind(playerId).run()
  // Sharing preferences are optional on older installations. Their absence
  // must not block session/key invalidation or Halloween-data deletion.
  await db.prepare("DELETE FROM company_sharing_recipients WHERE owner_player_id = ? OR recipient_player_id = ?")
    .bind(playerId, playerId).run().catch(() => undefined)
}

async function cleanupDepartedOrganizationFactionAccess(env: WorkerEnv, playerId: string, factionId: string): Promise<void> {
  const db = requireDb(env)
  // Organization departure must not erase member-owned sessions, API keys,
  // company history, training history, or personal event logs. Only revoke
  // the old faction's shared Private Live credential and snapshots.
  await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ? AND faction_id = ?")
    .bind(playerId, factionId).run()
  await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ? AND faction_id = ?")
    .bind(playerId, factionId).run()
  await db.prepare("DELETE FROM member_private_live_api_throttles WHERE player_id = ? AND faction_id = ?")
    .bind(playerId, factionId).run()
  await db.prepare("DELETE FROM faction_member_cache WHERE player_id = ? AND faction_id = ?")
    .bind(playerId, factionId).run()
}

async function applyConfirmedFactionDeparture(env: WorkerEnv, playerId: string, factionId: string): Promise<void> {
  const db = requireDb(env)
  // A collector may discover departure before the normal session revalidator.
  // Mark it pending before cleanup so every active session fails closed.
  await db.prepare("UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?")
    .bind(playerId).run()
  await removeDepartedFactionAccess(env, playerId)
  const verifiedAt = new Date().toISOString()
  await db.prepare("UPDATE players SET faction_id = ?, faction_verified_at = ?, membership_check_attempted_at = ?, membership_check_status = NULL, updated_at = ? WHERE player_id = ?")
    .bind(factionId || null, verifiedAt, verifiedAt, verifiedAt, playerId).run()
}

function classifyHalloweenLog(row: Record<string, unknown>): { labels: string[]; isHit: boolean; relevant: boolean } {
  const details = isRecord(row.details) ? row.details : {}
  const title = typeof details.title === "string" ? details.title.toLowerCase() : ""
  const category = typeof details.category === "string" ? details.category.toLowerCase() : ""
  const searchable = (title + " " + category + " " + JSON.stringify(row.data ?? {}) + " " + JSON.stringify(row.params ?? {})).toLowerCase()
  const labels = new Set<string>()
  if (searchable.includes("trick or treat")) labels.add("trick_or_treat")
  if (searchable.includes("treat") && /(receive|received|gain|gained|collect|collected|earned)/.test(searchable)) labels.add("treat_received")
  if (searchable.includes("basket")) labels.add("basket")
  if (title.includes("attack") && title.includes("leave")) labels.add("attack_leave")
  if (title.includes("attack") && title.includes("mug")) labels.add("attack_mug")
  if (title.includes("attack") && /(hospital|hospitalize|hospitalise)/.test(title)) labels.add("attack_hospitalize")
  if (searchable.includes("revitalize") || searchable.includes("revitalise")) labels.add("revitalize")
  if (searchable.includes("boost")) labels.add("boost")
  if (searchable.includes("book") && /(activate|activation|used|use)/.test(searchable)) labels.add("book_activation")
  if (searchable.includes("company") && /(change|changed|joined|left|director)/.test(searchable)) labels.add("company_change")
  if (title.includes("item use") || title.includes("items use")) labels.add("item_use")
  const isHit = labels.has("attack_leave") || labels.has("attack_mug") || labels.has("attack_hospitalize")
  return { labels: Array.from(labels), isHit, relevant: labels.size > 0 }
}

async function loadHalloweenEventMetricsForPlayers(db: D1Database, eventYear: number, playerIds: string[]): Promise<Map<string, HalloweenEventMetrics>> {
  const metricsByPlayer = new Map<string, HalloweenEventMetrics>()
  for (const playerId of playerIds) metricsByPlayer.set(playerId, emptyHalloweenEventMetrics())
  if (playerIds.length === 0) return metricsByPlayer

  const placeholders = playerIds.map(() => "?").join(", ")
  const itemRows = await db.prepare(
    `SELECT player_id AS playerId, log_type_id AS logTypeId, title, category, log_json AS logJson
     FROM halloween_event_logs
     WHERE event_year = ? AND (log_type_id IN (2535, 2536, 2547) OR lower(COALESCE(category, '')) = 'item use' OR lower(COALESCE(title, '')) LIKE 'item use %') AND player_id IN (${placeholders})`
  ).bind(eventYear, ...playerIds).all<{ playerId: string; logTypeId: number; title: string | null; category: string | null; logJson: string | null }>()
  const eventRowsByPlayer = new Map<string, Array<{ logTypeId: number; title: string | null; category: string | null; logJson: string | null }>>()
  for (const row of itemRows.results ?? []) {
    const list = eventRowsByPlayer.get(row.playerId) ?? []
    list.push(row)
    eventRowsByPlayer.set(row.playerId, list)
  }
  for (const [playerId, rows] of eventRowsByPlayer) {
    metricsByPlayer.set(playerId, calculateHalloweenEventMetrics(rows))
  }

  // Keep high-volume attack logs inside SQL aggregation. The archive can span
  // the entire faction, so fetching every individual attack row would be
  // wasteful and risks the D1 result-size ceiling.
  const summaries = await db.prepare(
    `SELECT player_id AS playerId, 'treat_exchange' AS metricType,
            COALESCE(SUM(CAST(json_extract(log_json, '$.data.energy_increased') AS REAL)), 0) AS energy,
            0 AS successfulAttacks
     FROM halloween_event_logs
     WHERE event_year = ? AND log_type_id = 2547 AND player_id IN (${placeholders})
     GROUP BY player_id
     UNION ALL
     SELECT player_id AS playerId, 'successful_attacks' AS metricType,
            COALESCE(SUM(CAST(json_extract(log_json, '$.data.energy_used') AS REAL)), 0) AS energy,
            COUNT(*) AS successfulAttacks
     FROM halloween_event_logs
     WHERE event_year = ? AND category = 'Attacking'
       AND title IN ('Attack leave', 'Attack mug', 'Attack hospitalize')
       AND json_extract(log_json, '$.params.color') = 'green'
       AND json_type(log_json, '$.data.energy_used') IN ('integer', 'real')
       AND CAST(json_extract(log_json, '$.data.energy_used') AS REAL) >= 0
       AND player_id IN (${placeholders})
     GROUP BY player_id`
  ).bind(eventYear, ...playerIds, eventYear, ...playerIds).all<{
    playerId: string
    metricType: string
    energy: number | null
    successfulAttacks: number | null
  }>()

  for (const summary of summaries.results ?? []) {
    const metrics = metricsByPlayer.get(summary.playerId)
    if (!metrics) continue
    if (summary.metricType === "treat_exchange") {
      metrics.treatExchangeEnergyGained = Number(summary.energy ?? 0)
    } else if (summary.metricType === "successful_attacks") {
      metrics.successfulAttackEnergyUsed = Number(summary.energy ?? 0)
      metrics.successfulAttacks = Number(summary.successfulAttacks ?? 0)
    }
  }
  const attackRows = await db.prepare(
    `SELECT player_id AS playerId, attacks_reviewed AS attacksReviewed, successful_attacks AS successfulAttacks,
            lost_stalemated_attacks AS lostStalematedAttacks, outcomes_version AS outcomesVersion,
            revitalize_procs AS revitalizeProcs, revitalize_chances_json AS chancesJson
     FROM halloween_attack_metrics_jobs
     WHERE event_year = ? AND status = 'complete' AND player_id IN (${placeholders})`
  ).bind(eventYear, ...playerIds).all<{
    playerId: string
    attacksReviewed: number
    successfulAttacks: number
    lostStalematedAttacks: number
    outcomesVersion: number
    revitalizeProcs: number
    chancesJson: string
  }>()
  for (const row of attackRows.results ?? []) {
    const metrics = metricsByPlayer.get(row.playerId)
    if (!metrics) continue
    metrics.revitalizeAttacksReviewed = Number(row.attacksReviewed ?? 0)
    metrics.revitalizeProcs = Number(row.revitalizeProcs ?? 0)
    if (Number(row.outcomesVersion ?? 0) >= 1) {
      metrics.successfulAttacks = Number(row.successfulAttacks ?? 0)
      metrics.lostStalematedAttacks = Number(row.lostStalematedAttacks ?? 0)
      metrics.revitalizeSuccessfulAttacks = metrics.successfulAttacks
      metrics.treatsByAttack["0"] = Math.max(0, metrics.successfulAttacks - metrics.successfulAttacksWithTreats)
    } else {
      // Preserve the existing log-derived successful-attack count until this
      // member refreshes detailed attack data with outcome coverage.
      metrics.revitalizeSuccessfulAttacks = metrics.successfulAttacks
    }
    try {
      const chances = JSON.parse(String(row.chancesJson ?? "{}"))
      if (isRecord(chances)) {
        metrics.revitalizeChanceCounts = Object.fromEntries(
          Object.entries(chances).filter(([chance, count]) =>
            /^[0-9]+$/.test(chance) && typeof count === "number" && Number.isFinite(count) && count >= 0)
        ) as Record<string, number>
      }
    } catch { metrics.revitalizeChanceCounts = {} }
  }
  return metricsByPlayer
}


async function loadHalloweenExchangeMarketValue(
  env: WorkerEnv,
  db: D1Database,
  basketItemsById: Record<string, number> | null | undefined,
): Promise<HalloweenExchangeMarketValue> {
  const quantities = Object.fromEntries(
    Object.entries(basketItemsById ?? {})
      .filter(([itemId, quantity]) => /^\d+$/.test(itemId) && Number.isSafeInteger(Number(quantity)) && Number(quantity) > 0),
  )
  const itemIds = Object.keys(quantities)
  const now = Math.floor(Date.now() / 1000)
  if (!itemIds.length) return calculateHalloweenExchangeMarketValue({}, [], now)

  const placeholders = itemIds.map(() => "?").join(", ")
  const readCache = async () => db.prepare(
    `SELECT item_id AS itemId, item_name AS itemName, average_price AS averagePrice,
            market_cache_timestamp AS marketCacheTimestamp, fetched_at AS fetchedAt,
            attempted_at AS attemptedAt
     FROM halloween_exchange_market_price_cache
     WHERE item_id IN (${placeholders})`,
  ).bind(...itemIds).all<{
    itemId: string
    itemName: string
    averagePrice: number | null
    marketCacheTimestamp: number | null
    fetchedAt: number | null
    attemptedAt: number | null
  }>()

  const cached = await readCache()
  const cacheById = new Map((cached.results ?? []).map(row => [String(row.itemId), row]))
  const apiKey = workerServiceTornApiKey(env)
  const refreshIds = apiKey
    ? itemIds
      .filter(itemId => {
        const attemptedAt = Number(cacheById.get(itemId)?.attemptedAt ?? 0)
        return !Number.isFinite(attemptedAt) || attemptedAt <= 0 || now - attemptedAt >= 3600
      })
      .slice(0, 50)
    : []

  // Torn globally caches this public-access selection. Use only the
  // service-owned Torn key, never a member's personal API key.
  const fetcher = privateLiveFetcher(env)
  for (let offset = 0; offset < refreshIds.length; offset += 4) {
    const batch = refreshIds.slice(offset, offset + 4)
    await Promise.all(batch.map(async itemId => {
      try {
        const response = await trackedTornFetch(
          "halloween-exchange-market-price",
          `https://api.torn.com/v2/market/${itemId}/itemmarket?offset=0`,
          { headers: { Accept: "application/json", Authorization: "ApiKey " + apiKey }, signal: AbortSignal.timeout(12000) },
          fetcher,
        )
        const payload: unknown = await response.json().catch(() => null)
        const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
        if (!response.ok || apiError) throw new Error("Torn item-market request failed.")
        const root = isRecord(payload) && isRecord(payload.itemmarket) ? payload.itemmarket : null
        const item = isRecord(root?.item) ? root.item : null
        if (!item) throw new Error("Torn returned no item-market item details.")

        const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 120) : "Item #" + itemId
        const rawAverage = typeof item.average_price === "number" || typeof item.average_price === "string"
          ? Number(item.average_price)
          : Number.NaN
        const averagePrice = Number.isFinite(rawAverage) && rawAverage > 0 ? rawAverage : null
        const rawTimestamp = root?.cache_timestamp
        const parsedTimestamp = typeof rawTimestamp === "number" || typeof rawTimestamp === "string"
          ? Number(rawTimestamp)
          : Number.NaN
        const marketCacheTimestamp = Number.isFinite(parsedTimestamp) && parsedTimestamp > 0
          ? Math.floor(parsedTimestamp)
          : null

        await db.prepare(
          `INSERT INTO halloween_exchange_market_price_cache
             (item_id, item_name, average_price, market_cache_timestamp, fetched_at, attempted_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_id) DO UPDATE SET
             item_name = excluded.item_name,
             average_price = excluded.average_price,
             market_cache_timestamp = excluded.market_cache_timestamp,
             fetched_at = excluded.fetched_at,
             attempted_at = excluded.attempted_at`,
        ).bind(itemId, name, averagePrice, marketCacheTimestamp, now, now).run()
      } catch {
        // Retain any last successful market price and suppress a retry storm.
        try {
          await db.prepare(
            `INSERT INTO halloween_exchange_market_price_cache
               (item_id, item_name, average_price, market_cache_timestamp, fetched_at, attempted_at)
             VALUES (?, ?, NULL, NULL, NULL, ?)
             ON CONFLICT(item_id) DO UPDATE SET attempted_at = excluded.attempted_at`,
          ).bind(itemId, "Item #" + itemId, now).run()
        } catch { /* A temporary cache-write failure must not hide the Halloween archive. */ }
      }
    }))
  }

  const refreshed = await readCache()
  const prices: HalloweenExchangeMarketPriceRecord[] = (refreshed.results ?? []).map(row => ({
    itemId: String(row.itemId),
    itemName: String(row.itemName ?? "Item #" + row.itemId),
    averagePrice: row.averagePrice === null || row.averagePrice === undefined ? null : Number(row.averagePrice),
    marketCacheTimestamp: row.marketCacheTimestamp === null || row.marketCacheTimestamp === undefined ? null : Number(row.marketCacheTimestamp),
    fetchedAt: row.fetchedAt === null || row.fetchedAt === undefined ? null : Number(row.fetchedAt),
  }))
  return calculateHalloweenExchangeMarketValue(quantities, prices, now)
}

async function loadRecordedHalloweenEventWindows(db: D1Database): Promise<Array<{ eventYear: number; startAt: string; endAt: string }>> {
  // Keep every historical year selectable without writing from a read route.
  // Existing disabled event definitions remain disabled; only genuinely
  // missing prior years receive an in-memory historical_fallback window.
  const currentYear = new Date().getUTCFullYear()
  const rows = await db.prepare(
    `SELECT event_year AS eventYear, start_at AS startAt, end_at AS endAt,
            historical_collection_enabled AS historicalCollectionEnabled
     FROM halloween_event_windows
     ORDER BY event_year DESC`
  ).all<{ eventYear: number; startAt: string; endAt: string; historicalCollectionEnabled: number }>()
  const existingYears = new Set((rows.results ?? []).map((row) => Number(row.eventYear)))
  const windows = new Map<number, { eventYear: number; startAt: string; endAt: string }>()
  for (const row of rows.results ?? []) {
    if (Number(row.historicalCollectionEnabled) === 1) {
      windows.set(Number(row.eventYear), {
        eventYear: Number(row.eventYear),
        startAt: String(row.startAt),
        endAt: String(row.endAt),
      })
    }
  }
  // Migration 0029 seeds the known prior seasons. This fallback preserves the
  // former loader behavior for any later missing year, but only in memory.
  for (let year = 2021; year < currentYear; year++) {
    if (existingYears.has(year)) continue
    windows.set(year, {
      eventYear: year,
      startAt: year + "-10-25T00:00:00.000Z",
      endAt: year + "-11-01T23:59:59.000Z",
    })
  }
  return Array.from(windows.values()).sort((a, b) => b.eventYear - a.eventYear)
}

async function loadHalloweenAllTimeArchive(env: WorkerEnv, db: D1Database, signedInPlayerId: string, factionId = NAUGHTY_SOULS_FACTION_ID) {
  const events = await loadRecordedHalloweenEventWindows(db)
  const eventYears = events.map((event) => Number(event.eventYear))
  const membersResult = await db.prepare(
    `SELECT p.player_id AS playerId, p.player_name AS playerName,
       EXISTS(SELECT 1 FROM halloween_historical_keys k WHERE k.player_id = p.player_id) AS keyConnected,
       COALESCE(pc.private_data_visibility, 'self') AS privateDataVisibility
     FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id
     LEFT JOIN portal_user_consents pc ON pc.player_id = p.player_id
     WHERE p.faction_id = ? AND st.disabled_at IS NULL
     ORDER BY p.player_name`
  ).bind(factionId).all<{ playerId: string; playerName: string; keyConnected: number; privateDataVisibility: string }>()
  const memberRows = membersResult.results ?? []
  const needsFactionAccess = memberRows.some(member =>
    member.playerId !== signedInPlayerId && normalizePrivateDataVisibility(member.privateDataVisibility) === "faction_access",
  )
  const viewerHasFactionAccess = needsFactionAccess && await memberHasFactionApiAccess(env, signedInPlayerId)
  const members = memberRows.filter(member => {
    if (member.playerId === signedInPlayerId) return true
    const visibility = normalizePrivateDataVisibility(member.privateDataVisibility)
    return visibility === "faction_members" || (visibility === "faction_access" && viewerHasFactionAccess)
  })
  if (!eventYears.length) {
    return {
      event: null, events: [], eventYears: [], myWindow: null, leaderboard: [],
      myCollection: null, myEventMetrics: null,
      myExchangeMarketValue: await loadHalloweenExchangeMarketValue(env, db, {}),
      eventTotals: { ...emptyHalloweenEventMetrics(), coveredMembers: 0, revitalizeCoveredMembers: 0, coveredMemberYears: 0, revitalizeCoveredMemberYears: 0 },
      memberComparisons: [],
    }
  }

  const placeholders = eventYears.map(() => "?").join(", ")
  const [jobResult, attackResult, logResult, slotResult] = await Promise.all([
    db.prepare(
      `SELECT player_id AS playerId, event_year AS eventYear, status, pages_collected AS pagesCollected, updated_at AS updatedAt
       FROM halloween_collection_jobs WHERE event_year IN (${placeholders}) ORDER BY updated_at DESC`
    ).bind(...eventYears).all<{ playerId: string; eventYear: number; status: string; pagesCollected: number; updatedAt: string }>(),
    db.prepare(
      `SELECT player_id AS playerId, event_year AS eventYear, status, outcomes_version AS outcomesVersion
       FROM halloween_attack_metrics_jobs WHERE event_year IN (${placeholders})`
    ).bind(...eventYears).all<{ playerId: string; eventYear: number; status: string; outcomesVersion: number }>(),
    db.prepare(
      `SELECT player_id AS playerId, event_year AS eventYear, COUNT(*) AS logsCollected,
              COALESCE(SUM(is_hit), 0) AS totalHits, MAX(collected_at) AS lastCollectedAt
       FROM halloween_event_logs WHERE event_year IN (${placeholders})
       GROUP BY player_id, event_year`
    ).bind(...eventYears).all<{ playerId: string; eventYear: number; logsCollected: number; totalHits: number; lastCollectedAt: string | null }>(),
    db.prepare(
      `SELECT player_id AS playerId, event_year AS eventYear, start_minute_of_day AS startMinuteOfDay
       FROM halloween_member_event_slots WHERE event_year IN (${placeholders}) ORDER BY event_year DESC`
    ).bind(...eventYears).all<{ playerId: string; eventYear: number; startMinuteOfDay: number }>(),
  ])

  const keyFor = (playerId: string, year: number) => playerId + ":" + year
  const latestJobs = new Map<string, { status: string; pagesCollected: number }>()
  for (const row of jobResult.results ?? []) {
    const key = keyFor(row.playerId, Number(row.eventYear))
    if (!latestJobs.has(key)) latestJobs.set(key, { status: row.status, pagesCollected: Number(row.pagesCollected ?? 0) })
  }
  const attackJobs = new Map<string, { status: string; outcomesVersion: number }>()
  for (const row of attackResult.results ?? []) {
    attackJobs.set(keyFor(row.playerId, Number(row.eventYear)), {
      status: row.status,
      outcomesVersion: Number(row.outcomesVersion ?? 0),
    })
  }
  const logSummary = new Map<string, { logsCollected: number; totalHits: number; lastCollectedAt: string | null }>()
  for (const row of logResult.results ?? []) {
    logSummary.set(keyFor(row.playerId, Number(row.eventYear)), {
      logsCollected: Number(row.logsCollected ?? 0),
      totalHits: Number(row.totalHits ?? 0),
      lastCollectedAt: row.lastCollectedAt ?? null,
    })
  }
  const latestSlots = new Map<string, { eventYear: number; startMinuteOfDay: number }>()
  for (const row of slotResult.results ?? []) {
    if (!latestSlots.has(row.playerId)) latestSlots.set(row.playerId, { eventYear: Number(row.eventYear), startMinuteOfDay: Number(row.startMinuteOfDay) })
  }

  const metricsByPlayer = new Map<string, HalloweenEventMetrics>()
  const completedMemberIds = new Set<string>()
  const revitalizeMemberIds = new Set<string>()
  let coveredMemberYears = 0
  let revitalizeCoveredMemberYears = 0
  for (const eventYear of eventYears) {
    const completedIds = members
      .filter((member) => latestJobs.get(keyFor(member.playerId, eventYear))?.status === "complete")
      .map((member) => member.playerId)
    if (!completedIds.length) continue
    const yearMetrics = await loadHalloweenEventMetricsForPlayers(db, eventYear, completedIds)
    for (const [playerId, metrics] of yearMetrics) {
      const previous = metricsByPlayer.get(playerId)
      metricsByPlayer.set(playerId, previous ? sumHalloweenEventMetrics([previous, metrics]) : metrics)
      completedMemberIds.add(playerId)
      coveredMemberYears += 1
    }
    for (const playerId of completedIds) {
      if (attackJobs.get(keyFor(playerId, eventYear))?.status === "complete") {
        revitalizeMemberIds.add(playerId)
        revitalizeCoveredMemberYears += 1
      }
    }
  }

  const leaderboard = members.map((member) => {
    const eligibleYears = eventYears.filter((year) =>
      latestJobs.has(keyFor(member.playerId, year)) || logSummary.has(keyFor(member.playerId, year)),
    )
    const completeYears = eligibleYears.filter((year) => latestJobs.get(keyFor(member.playerId, year))?.status === "complete")
    const knownLogs = eventYears.map((year) => logSummary.get(keyFor(member.playerId, year))).filter((row): row is NonNullable<typeof row> => Boolean(row))
    const completeLogRows = completeYears.map((year) => logSummary.get(keyFor(member.playerId, year))).filter((row): row is NonNullable<typeof row> => Boolean(row))
    const logsCollected = knownLogs.reduce((total, row) => total + row.logsCollected, 0)
    const totalHits = completeYears.length ? completeLogRows.reduce((total, row) => total + row.totalHits, 0) : null
    const hasRunning = eligibleYears.some((year) => ["queued", "running"].includes(latestJobs.get(keyFor(member.playerId, year))?.status ?? ""))
    const hasFailed = eligibleYears.some((year) => latestJobs.get(keyFor(member.playerId, year))?.status === "failed")
    const coverage = eligibleYears.length > 0 && completeYears.length === eligibleYears.length
      ? "complete"
      : completeYears.length > 0 || logsCollected > 0
        ? "partial"
        : hasRunning ? "collecting" : "not_collected"
    const attackCompleteYears = completeYears.filter((year) => attackJobs.get(keyFor(member.playerId, year))?.status === "complete")
    const attackMetricsStatus = completeYears.length > 0 && attackCompleteYears.length === completeYears.length
      ? "complete"
      : attackCompleteYears.length > 0 ? "partial"
        : eligibleYears.some((year) => ["queued", "running"].includes(attackJobs.get(keyFor(member.playerId, year))?.status ?? "")) ? "running"
          : "not_collected"
    const attackOutcomeCompleteYears = completeYears.filter((year) => {
      const job = attackJobs.get(keyFor(member.playerId, year))
      return job?.status === "complete" && job.outcomesVersion >= 1
    })
    const hasOutcomeRefreshRequired = completeYears.some((year) => {
      const job = attackJobs.get(keyFor(member.playerId, year))
      return job?.status === "complete" && job.outcomesVersion < 1
    })
    const attackOutcomesStatus = completeYears.length > 0 && attackOutcomeCompleteYears.length === completeYears.length
      ? "complete"
      : hasOutcomeRefreshRequired ? "refresh_required"
        : attackOutcomeCompleteYears.length > 0 ? "partial"
          : eligibleYears.some((year) => ["queued", "running"].includes(attackJobs.get(keyFor(member.playerId, year))?.status ?? "")) ? "running"
            : "not_collected"
    const slot = latestSlots.get(member.playerId)
    const latestCollected = knownLogs.map((row) => row.lastCollectedAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null
    const pagesCollected = eligibleYears.reduce((total, year) => total + Number(latestJobs.get(keyFor(member.playerId, year))?.pagesCollected ?? 0), 0)
    return {
      playerId: member.playerId,
      playerName: member.playerName,
      eventWindowConfigured: Boolean(slot),
      startTime: slot ? formatHalloweenStartTime(slot.startMinuteOfDay) : null,
      keyConnected: member.keyConnected === 1,
      collectionStatus: coverage === "complete" ? "complete" : coverage === "partial" ? hasFailed ? "failed" : "partial" : coverage === "collecting" ? "running" : "not_collected",
      pagesCollected,
      logsCollected,
      totalHits,
      lastCollectedAt: latestCollected,
      coverage,
      attackMetricsStatus,
      attackOutcomesStatus,
      completedEventYears: completeYears,
      recordedEventYears: eligibleYears,
    }
  }).sort((a, b) => (b.totalHits ?? -1) - (a.totalHits ?? -1) || a.playerName.localeCompare(b.playerName))

  const myEventMetrics = metricsByPlayer.get(signedInPlayerId) ?? null
  const myExchangeMarketValue = await loadHalloweenExchangeMarketValue(env, db, myEventMetrics?.basketItemsById ?? {})
  const eventTotals = {
    ...sumHalloweenEventMetrics(Array.from(metricsByPlayer.values())),
    coveredMembers: completedMemberIds.size,
    revitalizeCoveredMembers: revitalizeMemberIds.size,
    coveredMemberYears,
    revitalizeCoveredMemberYears,
  }
  const memberComparisons = leaderboard.map((member) => ({
    playerId: member.playerId,
    playerName: member.playerName,
    totalHits: member.totalHits,
    coverage: member.coverage,
    attackMetricsStatus: member.attackMetricsStatus,
    completedEventYears: member.completedEventYears,
    metrics: metricsByPlayer.get(member.playerId) ?? null,
  }))
  return {
    event: null,
    events,
    eventYears,
    myWindow: null,
    leaderboard,
    myCollection: leaderboard.find((member) => member.playerId === signedInPlayerId) ?? null,
    myEventMetrics,
    myExchangeMarketValue,
    eventTotals,
    memberComparisons,
  }
}

async function throttleHalloweenRequest(env: WorkerEnv, playerId: string): Promise<void> {
  await reserveHalloweenRequestSlot(requireDb(env), playerId)
}

async function getHalloweenHistoricalCollectionKey(env: WorkerEnv, playerId: string): Promise<string | null> {
  const db = requireDb(env)
  const [keyRegistration, portalConsent] = await Promise.all([
    db.prepare("SELECT player_id FROM halloween_historical_keys WHERE player_id = ?")
      .bind(playerId).first<{ player_id: string }>(),
    db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
      .bind(playerId).first<{ enabled: number }>(),
  ])
  if (!keyRegistration || Number(portalConsent?.enabled) !== 1) return null

  // Historical logs and attack details are member-specific. Always use the
  // authenticated member's saved primary key, never the Worker's shared
  // service key. Central portal consent is the sole collection authorization.
  return savedKey(env, playerId)
}

async function sendHalloweenCollectionJob(env: WorkerEnv, jobId: string): Promise<void> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background collection queue is not configured.")
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "halloween-log-collection", jobId })
}

async function sendHalloweenAttackMetricsJob(env: WorkerEnv, jobId: string): Promise<void> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background collection queue is not configured.")
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "halloween-attack-metrics", jobId })
}

async function runHalloweenAttackMetricsPage(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare(
    "SELECT job_id, player_id, event_year, status, cursor_url, window_start_at, window_end_at, pages_collected, attacks_reviewed, successful_attacks, lost_stalemated_attacks, revitalize_procs, revitalize_chances_json FROM halloween_attack_metrics_jobs WHERE job_id = ?"
  ).bind(jobId).first<{
    job_id: string
    player_id: string
    event_year: number
    status: string
    cursor_url: string | null
    window_start_at: string
    window_end_at: string
    pages_collected: number
    attacks_reviewed: number
    successful_attacks: number
    lost_stalemated_attacks: number
    revitalize_procs: number
    revitalize_chances_json: string
  }>()
  if (!job || ["complete", "failed", "cancelled"].includes(job.status)) return

  const memberStatus = await db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?")
    .bind(job.player_id).first<{ disabled_at: string | null }>()
  if (memberStatus?.disabled_at) {
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Revitalize collection was cancelled because this member's dashboard access is disabled.", new Date().toISOString(), jobId).run()
    return
  }

  const event = await db.prepare("SELECT historical_collection_enabled FROM halloween_event_windows WHERE event_year = ?")
    .bind(job.event_year).first<{ historical_collection_enabled: number }>()
  if (!event || event.historical_collection_enabled !== 1) {
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection is disabled for this event year.", new Date().toISOString(), jobId).run()
    return
  }

  const apiKey = await getHalloweenHistoricalCollectionKey(env, job.player_id)
  if (!apiKey) {
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Enable historical collection in central portal preferences and connect a member key with User → Log and User → Attacks access.", new Date().toISOString(), jobId).run()
    return
  }

  await throttleHalloweenRequest(env, job.player_id)
  const factionId = await verifyFactionMembershipWithKey(apiKey)
  if (!await isActiveOrganizationFaction(env, factionId)) {
    await applyConfirmedFactionDeparture(env, job.player_id, factionId)
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection requires current membership in an active registered organization faction.", new Date().toISOString(), jobId).run()
    return
  }

  const windowStart = Math.floor(Date.parse(job.window_start_at) / 1000)
  const windowEnd = Math.floor(Date.parse(job.window_end_at) / 1000)
  if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd) || windowEnd <= windowStart) {
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The personal Halloween event window is invalid.", new Date().toISOString(), jobId).run()
    return
  }

  let requestUrl = job.cursor_url || (() => {
    const url = new URL("https://api.torn.com/v2/user/attacks")
    url.searchParams.set("from", String(windowStart - 1))
    url.searchParams.set("to", String(windowEnd - 1))
    url.searchParams.set("limit", "100")
    url.searchParams.set("sort", "DESC")
    url.searchParams.set("filters", "outgoing")
    return url.toString()
  })()
  let parsedUrl: URL
  try { parsedUrl = new URL(requestUrl) } catch { throw new Error("Torn returned an invalid attack pagination URL.") }
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "api.torn.com" || parsedUrl.pathname !== "/v2/user/attacks" || parsedUrl.searchParams.has("key")) {
    throw new Error("Torn returned an unsafe attack pagination URL. The API key was not sent.")
  }

  await throttleHalloweenRequest(env, job.player_id)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)
  let response: Response
  let payload: unknown
  try {
    response = await trackedTornFetch("halloween-revitalize-attacks", parsedUrl.toString(), {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    }, fetch, job.player_id)
    payload = await response.json().catch(() => null)
  } finally { clearTimeout(timeout) }

  const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
  if (!response.ok || apiError) {
    const code = typeof apiError?.code === "number" ? apiError.code : undefined
    if (code === 2 || code === 16 || code === 18) {
      await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
        .bind("Torn rejected the saved key for detailed attacks. Check that User → Attacks is enabled for your Custom API key.", new Date().toISOString(), jobId).run()
      return
    }
    throw new Error(code === 5 || code === 8 || code === 14 ? "Torn rate limit reached during Revitalize collection." : code === 9 ? "Torn's API is currently disabled." : "Torn detailed attack request failed.")
  }
  if (!isRecord(payload) || !Array.isArray(payload.attacks)) throw new Error("Torn returned an unexpected detailed attacks response.")

  const attacks = payload.attacks.filter(isRecord) as unknown as HalloweenAttackMetric[]
  const pageMetrics = calculateHalloweenRevitalizeMetrics(attacks, job.player_id, windowStart, windowEnd)
  let chances: Record<string, number> = {}
  try {
    const parsed = JSON.parse(String(job.revitalize_chances_json ?? "{}"))
    if (isRecord(parsed)) chances = Object.fromEntries(
      Object.entries(parsed).filter(([chance, count]) => /^\d+$/.test(chance) && typeof count === "number" && Number.isFinite(count) && count >= 0)
    ) as Record<string, number>
  } catch { chances = {} }
  for (const [chance, count] of Object.entries(pageMetrics.revitalizeChanceCounts)) {
    chances[chance] = (chances[chance] ?? 0) + count
  }

  const metadata = isRecord(payload._metadata) ? payload._metadata : {}
  const links = isRecord(metadata.links) ? metadata.links : {}
  const nextCandidate = typeof links.next === "string" ? links.next : typeof links.prev === "string" ? links.prev : null
  const pages = Number(job.pages_collected ?? 0) + 1
  const reviewed = Number(job.attacks_reviewed ?? 0) + pageMetrics.revitalizeAttacksReviewed
  const successfulAttacks = Number(job.successful_attacks ?? 0) + pageMetrics.successfulAttacks
  const lostStalematedAttacks = Number(job.lost_stalemated_attacks ?? 0) + pageMetrics.lostStalematedAttacks
  const procs = Number(job.revitalize_procs ?? 0) + pageMetrics.revitalizeProcs
  const now = new Date().toISOString()

  if (nextCandidate) {
    const nextUrl = new URL(nextCandidate, parsedUrl)
    if (nextUrl.protocol !== "https:" || nextUrl.hostname !== "api.torn.com" || nextUrl.pathname !== "/v2/user/attacks" || nextUrl.searchParams.has("key")) {
      throw new Error("Torn returned an unsafe detailed attack pagination link.")
    }
    await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'running', cursor_url = ?, pages_collected = ?, attacks_reviewed = ?, successful_attacks = ?, lost_stalemated_attacks = ?, revitalize_procs = ?, revitalize_chances_json = ?, outcomes_version = 0, last_error = NULL, updated_at = ? WHERE job_id = ?")
      .bind(nextUrl.toString(), pages, reviewed, successfulAttacks, lostStalematedAttacks, procs, asJson(chances), now, jobId).run()
    await sendHalloweenAttackMetricsJob(env, jobId)
    return
  }

  await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'complete', cursor_url = NULL, pages_collected = ?, attacks_reviewed = ?, successful_attacks = ?, lost_stalemated_attacks = ?, revitalize_procs = ?, revitalize_chances_json = ?, outcomes_version = 1, last_error = NULL, completed_at = ?, updated_at = ? WHERE job_id = ?")
    .bind(pages, reviewed, successfulAttacks, lostStalematedAttacks, procs, asJson(chances), now, now, jobId).run()
}

type HalloweenEventDefinition = {
  eventYear: number
  startAt: string
  endAt: string
  fixedStartTime?: number
  requiresTimeConfirmation?: number
  calendarSource?: string
}
type HalloweenMemberEventWindow = {
  configured: boolean
  startMinuteOfDay: number | null
  startTime: string | null
  startAt: string | null
  endAt: string | null
  requiresConfirmation?: boolean
  source?: string
}
type TornCalendarActivity = {
  title: string
  startAt: string
  endAt: string
  earliestStartAt: string
  latestEndAt: string
  fixedStartTime: boolean
  personalStartMinuteOfDay: number | null
}

function formatHalloweenStartTime(startMinuteOfDay: number): string {
  const hour = Math.floor(startMinuteOfDay / 60)
  const minute = startMinuteOfDay % 60
  return String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0")
}

function unixSecondsToIso(value: unknown): string | null {
  const seconds = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null
}

function parseTornCalendarStartTime(value: unknown): number | null {
  if (typeof value !== "string") return null
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?:\s*TCT)?$/i)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? hour * 60 + minute : null
}

async function loadTornCalendarActivity(
  env: WorkerEnv,
  playerId: string,
  eventKey: string,
  expectedTitle: string,
): Promise<TornCalendarActivity | null> {
  const db = requireDb(env)
  const cached = await db.prepare(
    "SELECT title, start_at AS startAt, end_at AS endAt, earliest_start_at AS earliestStartAt, latest_end_at AS latestEndAt, fixed_start_time AS fixedStartTime, personal_start_minute_of_day AS personalStartMinuteOfDay, fetched_at AS fetchedAt FROM torn_event_calendar_cache WHERE player_id = ? AND event_key = ? AND event_year = ?",
  ).bind(playerId, eventKey, new Date().getUTCFullYear()).first<{
    title: string; startAt: string; endAt: string; earliestStartAt: string; latestEndAt: string
    fixedStartTime: number; personalStartMinuteOfDay: number | null; fetchedAt: string
  }>()
  const freshAfter = Date.now() - 6 * 60 * 60 * 1000
  if (cached && Date.parse(cached.fetchedAt) >= freshAfter) {
    return {
      title: cached.title, startAt: cached.startAt, endAt: cached.endAt,
      earliestStartAt: cached.earliestStartAt, latestEndAt: cached.latestEndAt,
      fixedStartTime: cached.fixedStartTime === 1,
      personalStartMinuteOfDay: cached.personalStartMinuteOfDay == null ? null : Number(cached.personalStartMinuteOfDay),
    }
  }

  const apiKey = await savedKey(env, playerId).catch(() => null)
  if (!apiKey) return cached ? {
    title: cached.title, startAt: cached.startAt, endAt: cached.endAt,
    earliestStartAt: cached.earliestStartAt, latestEndAt: cached.latestEndAt,
    fixedStartTime: cached.fixedStartTime === 1,
    personalStartMinuteOfDay: cached.personalStartMinuteOfDay == null ? null : Number(cached.personalStartMinuteOfDay),
  } : null

  try {
    await throttleHalloweenRequest(env, playerId)
    const response = await trackedTornFetch("event-calendar-sync", "https://api.torn.com/v2/torn/calendar", {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
    }, fetch, playerId)
    const payload: unknown = await response.json().catch(() => null)
    const root = isRecord(payload) && isRecord(payload.calendar) ? payload.calendar : null
    if (!response.ok || !root) throw new Error("Torn's event calendar could not be read.")
    const activities = [
      ...(Array.isArray(root.events) ? root.events : []),
      ...(Array.isArray(root.competitions) ? root.competitions : []),
    ]
    const normalizedTitle = expectedTitle.toLowerCase().replace(/[^a-z0-9]+/g, "")
    const activity = activities.find(item => isRecord(item) &&
      typeof item.title === "string" &&
      item.title.toLowerCase().replace(/[^a-z0-9]+/g, "") === normalizedTitle)
    if (!isRecord(activity)) return null
    const startAt = unixSecondsToIso(activity.start)
    const endAt = unixSecondsToIso(activity.end)
    const earliestStartAt = unixSecondsToIso(activity.earliest_start)
    const latestEndAt = unixSecondsToIso(activity.latest_end)
    if (!startAt || !endAt || !earliestStartAt || !latestEndAt || Date.parse(endAt) < Date.parse(startAt)) {
      throw new Error("Torn returned an invalid event calendar window.")
    }
    const fixedStartTime = activity.fixed_start_time === true
    let personalStartMinuteOfDay: number | null = null
    if (!fixedStartTime) {
      await throttleHalloweenRequest(env, playerId)
      const personalResponse = await trackedTornFetch("event-personal-calendar-time", "https://api.torn.com/v2/user/calendar", {
        headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      }, fetch, playerId)
      const personalPayload: unknown = await personalResponse.json().catch(() => null)
      const personalRoot = isRecord(personalPayload) && isRecord(personalPayload.calendar) ? personalPayload.calendar : null
      if (personalResponse.ok && personalRoot) personalStartMinuteOfDay = parseTornCalendarStartTime(personalRoot.start_time)
    }
    const now = new Date().toISOString()
    await db.prepare(
      "INSERT INTO torn_event_calendar_cache (player_id, event_key, event_year, title, start_at, end_at, earliest_start_at, latest_end_at, fixed_start_time, personal_start_minute_of_day, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, event_key, event_year) DO UPDATE SET title = excluded.title, start_at = excluded.start_at, end_at = excluded.end_at, earliest_start_at = excluded.earliest_start_at, latest_end_at = excluded.latest_end_at, fixed_start_time = excluded.fixed_start_time, personal_start_minute_of_day = excluded.personal_start_minute_of_day, fetched_at = excluded.fetched_at",
    ).bind(playerId, eventKey, new Date().getUTCFullYear(), String(activity.title), startAt, endAt, earliestStartAt, latestEndAt, fixedStartTime ? 1 : 0, personalStartMinuteOfDay, now).run()
    return { title: String(activity.title), startAt, endAt, earliestStartAt, latestEndAt, fixedStartTime, personalStartMinuteOfDay }
  } catch {
    return cached ? {
      title: cached.title, startAt: cached.startAt, endAt: cached.endAt,
      earliestStartAt: cached.earliestStartAt, latestEndAt: cached.latestEndAt,
      fixedStartTime: cached.fixedStartTime === 1,
      personalStartMinuteOfDay: cached.personalStartMinuteOfDay == null ? null : Number(cached.personalStartMinuteOfDay),
    } : null
  }
}

function buildTornCalendarEventWindow(activity: TornCalendarActivity): { startAt: string; endAt: string; startMinuteOfDay: number | null } {
  const nominalStartMs = Date.parse(activity.startAt)
  const nominalEndExclusiveMs = Date.parse(activity.endAt) + 1000
  if (activity.fixedStartTime) {
    return { startAt: activity.startAt, endAt: new Date(nominalEndExclusiveMs).toISOString(), startMinuteOfDay: null }
  }
  const minute = activity.personalStartMinuteOfDay
  if (minute !== null) {
    const startDate = activity.startAt.slice(0, 10)
    const endDate = activity.endAt.slice(0, 10)
    const startDay = Date.parse(startDate + "T00:00:00.000Z")
    const endDay = Date.parse(endDate + "T00:00:00.000Z")
    const candidateStart = startDay + minute * 60 * 1000
    const candidateEnd = endDay + minute * 60 * 1000
    const earliest = Date.parse(activity.earliestStartAt)
    const latest = Date.parse(activity.latestEndAt)
    if (Number.isFinite(candidateStart) && Number.isFinite(candidateEnd) &&
        candidateStart >= earliest && candidateEnd <= latest && candidateEnd > candidateStart) {
      return { startAt: new Date(candidateStart).toISOString(), endAt: new Date(candidateEnd).toISOString(), startMinuteOfDay: minute }
    }
  }
  // If Torn has no usable personal start time, collect the complete nominal
  // calendar envelope instead of guessing a personalized start or end.
  return { startAt: new Date(nominalStartMs).toISOString(), endAt: new Date(nominalEndExclusiveMs).toISOString(), startMinuteOfDay: null }
}

function buildHalloweenMemberEventWindow(event: HalloweenEventDefinition, startMinuteOfDay: number, apiDerived = false): HalloweenMemberEventWindow {
  if (!Number.isInteger(startMinuteOfDay) || startMinuteOfDay < 600 || startMinuteOfDay > 960 ||
      (!apiDerived && startMinuteOfDay % 15 !== 0)) {
    throw new Error("Choose a Trick or Treat start time from 10:00 through 16:00 TCT in 15-minute increments.")
  }
  const startDate = event.startAt.slice(0, 10)
  const endDate = event.endAt.slice(0, 10)
  const startDay = Date.parse(startDate + "T00:00:00.000Z")
  const endDay = Date.parse(endDate + "T00:00:00.000Z")
  if (!Number.isFinite(startDay) || !Number.isFinite(endDay) || endDay <= startDay) {
    throw new Error("The configured Halloween calendar dates are invalid.")
  }
  const time = formatHalloweenStartTime(startMinuteOfDay)
  const startAt = new Date(startDay + startMinuteOfDay * 60 * 1000).toISOString()
  const endAt = new Date(endDay + startMinuteOfDay * 60 * 1000).toISOString()
  return { configured: true, startMinuteOfDay, startTime: time, startAt, endAt, source: apiDerived ? "torn_api" : "user_confirmed" }
}

async function ensureHalloweenEventDefinition(env: WorkerEnv, playerId: string, eventYear: number): Promise<void> {
  const db = requireDb(env)
  const currentYear = new Date().getUTCFullYear()
  if (eventYear === currentYear) {
    const activity = await loadTornCalendarActivity(env, playerId, "halloween", "Trick or Treat")
    if (activity && Date.parse(activity.endAt) + 1000 > Date.now()) {
      const hasAnyCollection = await db.prepare(
        "SELECT 1 AS found FROM halloween_collection_jobs WHERE event_year = ? LIMIT 1",
      ).bind(eventYear).first<{ found: number }>()
      const hasAnyLogs = await db.prepare(
        "SELECT 1 AS found FROM halloween_event_logs WHERE event_year = ? LIMIT 1",
      ).bind(eventYear).first<{ found: number }>()
      const hasAnySnapshots = await db.prepare(
        "SELECT 1 AS found FROM halloween_live_snapshots WHERE event_year = ? LIMIT 1",
      ).bind(eventYear).first<{ found: number }>()
      if (!hasAnyCollection && !hasAnyLogs && !hasAnySnapshots) {
        await db.prepare(
          "INSERT INTO halloween_event_windows (event_year, start_at, end_at, historical_collection_enabled, live_collection_enabled, created_at, updated_at, fixed_start_time, requires_time_confirmation, calendar_source) VALUES (?, ?, ?, 1, 0, ?, ?, ?, 0, 'torn_calendar') ON CONFLICT(event_year) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at, fixed_start_time = excluded.fixed_start_time, requires_time_confirmation = 0, calendar_source = 'torn_calendar', updated_at = excluded.updated_at",
        ).bind(eventYear, activity.startAt, activity.endAt, new Date().toISOString(), new Date().toISOString(), activity.fixedStartTime ? 1 : 0).run()
      }
      const resolvedWindow = buildTornCalendarEventWindow(activity)
      if (!activity.fixedStartTime && resolvedWindow.startMinuteOfDay !== null) {
        const [existingSlot, memberJob, memberLog, memberSnapshot] = await Promise.all([
          db.prepare("SELECT start_minute_of_day FROM halloween_member_event_slots WHERE player_id = ? AND event_year = ?").bind(playerId, eventYear).first<{ start_minute_of_day: number }>(),
          db.prepare("SELECT 1 AS found FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(playerId, eventYear).first<{ found: number }>(),
          db.prepare("SELECT 1 AS found FROM halloween_event_logs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(playerId, eventYear).first<{ found: number }>(),
          db.prepare("SELECT 1 AS found FROM halloween_live_snapshots WHERE player_id = ? AND event_year = ? LIMIT 1").bind(playerId, eventYear).first<{ found: number }>(),
        ])
        if (!existingSlot && !memberJob && !memberLog && !memberSnapshot) {
          const now = new Date().toISOString()
          await db.prepare(
            "INSERT OR IGNORE INTO halloween_member_event_slots (event_year, player_id, start_minute_of_day, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, 'torn_api')",
          ).bind(eventYear, playerId, resolvedWindow.startMinuteOfDay, now, now).run()
        }
      }
      return
    }
  }

  const existing = await db.prepare("SELECT event_year FROM halloween_event_windows WHERE event_year = ?")
    .bind(eventYear).first<{ event_year: number }>()
  if (existing || eventYear > currentYear) return
  const startAt = eventYear + "-10-25T00:00:00.000Z"
  const endAt = eventYear + "-11-01T23:59:59.000Z"
  const now = new Date().toISOString()
  await db.prepare(
    "INSERT OR IGNORE INTO halloween_event_windows (event_year, start_at, end_at, historical_collection_enabled, live_collection_enabled, created_at, updated_at, fixed_start_time, requires_time_confirmation, calendar_source) VALUES (?, ?, ?, 1, 0, ?, ?, 0, 0, 'historical_fallback')",
  ).bind(eventYear, startAt, endAt, now, now).run()
}

async function getHalloweenMemberEventWindow(env: WorkerEnv, playerId: string, eventYear: number): Promise<{ event: HalloweenEventDefinition; window: HalloweenMemberEventWindow } | null> {
  const db = requireDb(env)
  const event = await db.prepare(
    "SELECT event_year AS eventYear, start_at AS startAt, end_at AS endAt, fixed_start_time AS fixedStartTime, requires_time_confirmation AS requiresTimeConfirmation, calendar_source AS calendarSource FROM halloween_event_windows WHERE event_year = ?",
  ).bind(eventYear).first<HalloweenEventDefinition>()
  if (!event) return null
  const slot = await db.prepare(
    "SELECT start_minute_of_day AS startMinuteOfDay, source FROM halloween_member_event_slots WHERE player_id = ? AND event_year = ?",
  ).bind(playerId, eventYear).first<{ startMinuteOfDay: number; source: string }>()
  const requiresConfirmation = Number(event.requiresTimeConfirmation ?? 1) === 1
  if (slot?.startMinuteOfDay != null) {
    const window = buildHalloweenMemberEventWindow(event, Number(slot.startMinuteOfDay), slot.source === "torn_api")
    return { event, window: { ...window, requiresConfirmation, source: slot.source } }
  }
  if (requiresConfirmation) {
    return { event, window: { configured: false, startMinuteOfDay: null, startTime: null, startAt: null, endAt: null, requiresConfirmation: true, source: "confirmation_required" } }
  }
  return {
    event,
    window: {
      configured: true,
      startMinuteOfDay: null,
      startTime: null,
      startAt: event.fixedStartTime === 1 ? event.startAt : event.startAt,
      endAt: new Date(Date.parse(event.endAt) + 1000).toISOString(),
      requiresConfirmation: false,
      source: event.calendarSource ?? "historical_fallback",
    },
  }
}

async function runHalloweenLogCollectionPage(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_id, player_id, event_year, status, cursor_ts, cursor_url, cursor_direction, pages_collected, logs_collected, window_start_at, window_end_at FROM halloween_collection_jobs WHERE job_id = ?")
    .bind(jobId).first<{ job_id: string; player_id: string; event_year: number; status: string; cursor_ts: number; cursor_url: string | null; cursor_direction: string | null; pages_collected: number; logs_collected: number; window_start_at: string | null; window_end_at: string | null }>()
  if (!job || ["complete", "failed", "cancelled"].includes(job.status)) return
  const memberStatus = await db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?")
    .bind(job.player_id).first<{ disabled_at: string | null }>()
  if (memberStatus?.disabled_at) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Collection was cancelled because this member's dashboard access is disabled.", new Date().toISOString(), jobId).run()
    return
  }
  const event = await db.prepare("SELECT start_at, end_at, historical_collection_enabled FROM halloween_event_windows WHERE event_year = ?")
    .bind(job.event_year).first<{ start_at: string; end_at: string; historical_collection_enabled: number }>()
  if (!event || event.historical_collection_enabled !== 1) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection is disabled for this event year.", new Date().toISOString(), jobId).run()
    return
  }
  const apiKey = await getHalloweenHistoricalCollectionKey(env, job.player_id)
  if (!apiKey) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The member's portal API key is no longer connected. Sign in with a key that includes user log access.", new Date().toISOString(), jobId).run()
    return
  }
  await throttleHalloweenRequest(env, job.player_id)
  const factionId = await verifyFactionMembershipWithKey(apiKey)
  if (!await isActiveOrganizationFaction(env, factionId)) {
    await applyConfirmedFactionDeparture(env, job.player_id, factionId)
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection requires current membership in an active registered organization faction.", new Date().toISOString(), jobId).run()
    return
  }

  const eventStart = Math.floor(Date.parse(job.window_start_at || event.start_at) / 1000)
  const eventEnd = Math.floor(Date.parse(job.window_end_at || event.end_at) / 1000)
  const dayStart = Number(job.cursor_ts)
  if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd) || eventEnd <= eventStart || !Number.isFinite(dayStart) || dayStart < eventStart) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The personal Halloween event window is invalid.", new Date().toISOString(), jobId).run()
    return
  }
  if (dayStart >= eventEnd) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'complete', completed_at = ?, updated_at = ?, last_error = NULL WHERE job_id = ?")
      .bind(new Date().toISOString(), new Date().toISOString(), jobId).run()
    return
  }
  const dayEnd = Math.min(dayStart + 86400, eventEnd)
  let requestUrl = job.cursor_url || (() => {
    const url = new URL("https://api.torn.com/v2/user/log")
    url.searchParams.set("from", String(dayStart))
    url.searchParams.set("to", String(dayEnd - 1))
    url.searchParams.set("limit", "100")
    url.searchParams.set("sort", "desc")
    return url.toString()
  })()
  const parsedUrl = new URL(requestUrl)
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "api.torn.com" || parsedUrl.pathname !== "/v2/user/log" || parsedUrl.searchParams.has("key")) {
    throw new Error("Torn returned an unsafe pagination URL. The API key was not sent.")
  }
  await throttleHalloweenRequest(env, job.player_id)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)
  let response: Response
  let payload: unknown
  try {
    response = await trackedTornFetch("halloween-historical-log", parsedUrl.toString(), {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    }, fetch, job.player_id)
    payload = await response.json().catch(() => null)
  } finally { clearTimeout(timeout) }
  const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
  if (!response.ok || apiError) {
    const code = typeof apiError?.code === "number" ? apiError.code : undefined
    if (code === 2 || code === 16 || code === 18) {
      await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
        .bind("Torn rejected the saved key. Reconnect a valid key with unrestricted User → Log access.", new Date().toISOString(), jobId).run()
      return
    }
    throw new Error(code === 5 || code === 8 || code === 14 ? "Torn rate limit reached during historical collection." : code === 9 ? "Torn's API is currently disabled." : "Torn historical log request failed.")
  }
  if (!isRecord(payload) || !Array.isArray(payload.log)) throw new Error("Torn returned an unexpected user log response.")
  const collectedAt = new Date().toISOString()
  let inserted = 0
  for (const raw of payload.log) {
    if (!isRecord(raw) || raw.id == null || !Number.isFinite(Number(raw.timestamp))) continue
    const eventTimestamp = Number(raw.timestamp)
    if (eventTimestamp < eventStart || eventTimestamp >= eventEnd) continue
    const classification = classifyHalloweenLog(raw)
    if (!classification.relevant) continue
    const details = isRecord(raw.details) ? raw.details : {}
    const logTypeId = details.id == null ? null : Number(details.id)
    const result = await db.prepare("INSERT OR IGNORE INTO halloween_event_logs (event_year, player_id, log_id, event_timestamp, log_type_id, category, title, labels_json, is_hit, log_json, collected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(job.event_year, job.player_id, String(raw.id), Number(raw.timestamp), Number.isFinite(logTypeId) ? logTypeId : null, typeof details.category === "string" ? details.category : null, typeof details.title === "string" ? details.title : null, asJson(classification.labels), classification.isHit ? 1 : 0, asJson(raw), collectedAt).run()
    inserted += Number(result.meta?.changes ?? 0)
  }
  const metadata = isRecord(payload._metadata) ? payload._metadata : {}
  const links = isRecord(metadata.links) ? metadata.links : {}
  const direction = job.cursor_direction || (typeof links.prev === "string" ? "prev" : "next")
  const candidate = links[direction]
  const nextUrl = typeof candidate === "string" ? candidate : null
  const pages = Number(job.pages_collected ?? 0) + 1
  const logs = Number(job.logs_collected ?? 0) + inserted
  const now = new Date().toISOString()
  if (nextUrl) {
    const next = new URL(nextUrl, parsedUrl)
    if (next.protocol !== "https:" || next.hostname !== "api.torn.com" || next.pathname !== "/v2/user/log" || next.searchParams.has("key")) throw new Error("Torn returned an unsafe historical pagination link.")
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'running', cursor_url = ?, cursor_direction = ?, pages_collected = ?, logs_collected = ?, last_error = NULL, updated_at = ? WHERE job_id = ?")
      .bind(next.toString(), direction, pages, logs, now, jobId).run()
    await sendHalloweenCollectionJob(env, jobId)
    return
  }
  if (dayEnd < eventEnd) {
    await db.prepare("UPDATE halloween_collection_jobs SET status = 'queued', cursor_ts = ?, cursor_url = NULL, cursor_direction = NULL, pages_collected = ?, logs_collected = ?, last_error = NULL, updated_at = ? WHERE job_id = ?")
      .bind(dayEnd, pages, logs, now, jobId).run()
    await sendHalloweenCollectionJob(env, jobId)
    return
  }
  await db.prepare("UPDATE halloween_collection_jobs SET status = 'complete', pages_collected = ?, logs_collected = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE job_id = ?")
    .bind(pages, logs, now, now, jobId).run()
}


function classifyChristmasTownLog(row: Record<string, unknown>): boolean {
  const details = isRecord(row.details) ? row.details : {}
  const title = typeof details.title === "string" ? details.title.toLowerCase() : ""
  const category = typeof details.category === "string" ? details.category.toLowerCase() : ""
  const dataText = JSON.stringify(row.data ?? {}).toLowerCase()
  const paramsText = JSON.stringify(row.params ?? {}).toLowerCase()
  const searchable = title + " " + category + " " + dataText + " " + paramsText
  if (category.includes("christmas town") || title.includes("christmas town") || searchable.includes("christmas town")) return true
  return /present pick|picked out (?:a )?present|spin(?:ned)? the (?:christmas )?wheel|garland assemble|santa claws|gingerbread men|gingerbread man|word fixer|christmas wreath|snowball shooter|typocalypse|combination chest|bronze chest|silver chest|gold(?:en)? chest|prize coupon|christmas buck|visited santa|santa's grotto|christmas town'?s pot|ornament/.test(searchable)
}

async function sendChristmasTownCollectionJob(env: WorkerEnv, jobId: string): Promise<void> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background collection queue is not configured.")
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "christmas-town-log-collection", jobId })
}

async function runChristmasTownLogCollectionPage(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare(
    "SELECT job_id, player_id, event_year, status, cursor_ts, cursor_url, cursor_direction, pages_collected, logs_collected, window_start_at, window_end_at FROM christmas_town_collection_jobs WHERE job_id = ?",
  ).bind(jobId).first<{
    job_id: string
    player_id: string
    event_year: number
    status: string
    cursor_ts: number
    cursor_url: string | null
    cursor_direction: string | null
    pages_collected: number
    logs_collected: number
    window_start_at: string
    window_end_at: string
  }>()
  if (!job || ["complete", "failed", "cancelled"].includes(job.status)) return

  const portalConsent = await db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
    .bind(job.player_id).first<{ enabled: number }>()
  if (Number(portalConsent?.enabled) !== 1) {
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection is disabled in the member's central portal data preferences.", new Date().toISOString(), jobId).run()
    return
  }

  const memberStatus = await db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?")
    .bind(job.player_id).first<{ disabled_at: string | null }>()
  if (memberStatus?.disabled_at) {
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Collection was cancelled because this member's dashboard access is disabled.", new Date().toISOString(), jobId).run()
    return
  }

  const keyRow = await db.prepare("SELECT player_id FROM christmas_town_historical_keys WHERE player_id = ?")
    .bind(job.player_id).first<{ player_id: string }>()
  const apiKey = keyRow ? await savedKey(env, job.player_id) : null
  if (!apiKey) {
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The member's Christmas Town key connection is unavailable. Reconnect the member key through central portal preferences.", new Date().toISOString(), jobId).run()
    return
  }

  await throttleHalloweenRequest(env, job.player_id)
  const factionId = await verifyFactionMembershipWithKey(apiKey)
  if (!await isActiveOrganizationFaction(env, factionId)) {
    await applyConfirmedFactionDeparture(env, job.player_id, factionId)
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection requires current membership in an active registered organization faction.", new Date().toISOString(), jobId).run()
    return
  }

  const eventStart = Math.floor(Date.parse(job.window_start_at) / 1000)
  const eventEnd = Math.floor(Date.parse(job.window_end_at) / 1000)
  let cursorTs = Number(job.cursor_ts)
  let cursorUrl = job.cursor_url
  let cursorDirection = job.cursor_direction
  let pages = Number(job.pages_collected ?? 0)
  let logs = Number(job.logs_collected ?? 0)
  if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd) || eventEnd <= eventStart ||
      !Number.isFinite(cursorTs) || cursorTs < eventStart) {
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The Christmas Town collection window is invalid.", new Date().toISOString(), jobId).run()
    return
  }
  if (cursorTs >= eventEnd) {
    const now = new Date().toISOString()
    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'complete', cursor_url = NULL, pages_collected = ?, logs_collected = ?, completed_at = ?, updated_at = ?, last_error = NULL WHERE job_id = ?")
      .bind(pages, logs, now, now, jobId).run()
    return
  }

  // Each invocation verifies membership once, then consumes up to eight Torn
  // pages. Cursor progress is committed after every page so retries resume
  // safely without rescanning or enqueueing one message per API page.
  for (let pagesProcessed = 0; pagesProcessed < HISTORICAL_LOG_PAGES_PER_QUEUE_MESSAGE; pagesProcessed += 1) {
    const dayEnd = Math.min(cursorTs + 86400, eventEnd)
    const requestUrl = cursorUrl || (() => {
      const url = new URL("https://api.torn.com/v2/user/log")
      url.searchParams.set("from", String(cursorTs))
      url.searchParams.set("to", String(dayEnd - 1))
      url.searchParams.set("limit", "100")
      url.searchParams.set("sort", "desc")
      return url.toString()
    })()
    const parsedUrl = new URL(requestUrl)
    if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "api.torn.com" ||
        parsedUrl.pathname !== "/v2/user/log" || parsedUrl.searchParams.has("key")) {
      throw new Error("Torn returned an unsafe Christmas Town pagination URL. The API key was not sent.")
    }

    await throttleHalloweenRequest(env, job.player_id)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    let response: Response
    let payload: unknown
    try {
      response = await trackedTornFetch("christmas-town-historical-log", parsedUrl.toString(), {
        headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
        signal: controller.signal,
      }, fetch, job.player_id)
      payload = await response.json().catch(() => null)
    } finally {
      clearTimeout(timeout)
    }

    const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || apiError) {
      const code = typeof apiError?.code === "number" ? apiError.code : undefined
      if (code === 2 || code === 16 || code === 18) {
        await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
          .bind("Torn rejected the saved key. Reconnect a key that includes User → Log access.", new Date().toISOString(), jobId).run()
        return
      }
      throw new Error(code === 5 || code === 8 || code === 14
        ? "Torn rate limit reached during Christmas Town collection."
        : code === 9 ? "Torn's API is currently disabled." : "Torn Christmas Town log request failed.")
    }
    if (!isRecord(payload) || !Array.isArray(payload.log)) {
      throw new Error("Torn returned an unexpected Christmas Town user log response.")
    }

    const collectedAt = new Date().toISOString()
    let inserted = 0
    for (const raw of payload.log) {
      if (!isRecord(raw) || raw.id == null || !Number.isFinite(Number(raw.timestamp))) continue
      const timestamp = Number(raw.timestamp)
      if (timestamp < eventStart || timestamp >= eventEnd || !classifyChristmasTownLog(raw)) continue
      const details = isRecord(raw.details) ? raw.details : {}
      const parsedLogType = details.id == null ? null : Number(details.id)
      const logTypeId = parsedLogType !== null && Number.isFinite(parsedLogType) ? parsedLogType : null
      const result = await db.prepare(
        "INSERT OR IGNORE INTO christmas_town_event_logs (player_id, event_year, log_id, event_timestamp, log_type_id, category, title, log_json, collected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        job.player_id,
        job.event_year,
        String(raw.id),
        timestamp,
        logTypeId,
        typeof details.category === "string" ? details.category : null,
        typeof details.title === "string" ? details.title : null,
        asJson(raw),
        collectedAt,
      ).run()
      inserted += Number(result.meta?.changes ?? 0)
    }

    const metadata = isRecord(payload._metadata) ? payload._metadata : {}
    const links = isRecord(metadata.links) ? metadata.links : {}
    const direction = cursorDirection || (typeof links.prev === "string" ? "prev" : "next")
    const candidate = links[direction]
    const nextUrl = typeof candidate === "string" ? candidate : null
    pages += 1
    logs += inserted
    const now = new Date().toISOString()

    if (nextUrl) {
      const next = new URL(nextUrl, parsedUrl)
      if (next.protocol !== "https:" || next.hostname !== "api.torn.com" ||
          next.pathname !== "/v2/user/log" || next.searchParams.has("key")) {
        throw new Error("Torn returned an unsafe Christmas Town pagination link.")
      }
      cursorUrl = next.toString()
      cursorDirection = direction
    } else if (dayEnd < eventEnd) {
      cursorTs = dayEnd
      cursorUrl = null
      cursorDirection = null
    } else {
      await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'complete', cursor_ts = ?, cursor_url = NULL, cursor_direction = NULL, pages_collected = ?, logs_collected = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE job_id = ?")
        .bind(cursorTs, pages, logs, now, now, jobId).run()
      return
    }

    await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'running', cursor_ts = ?, cursor_url = ?, cursor_direction = ?, pages_collected = ?, logs_collected = ?, last_error = NULL, updated_at = ? WHERE job_id = ?")
      .bind(cursorTs, cursorUrl, cursorDirection, pages, logs, now, jobId).run()
  }

  await sendChristmasTownCollectionJob(env, jobId)
}

async function sendGymTrainingCollectionJob(env: WorkerEnv, jobId: string): Promise<void> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background collection queue is not configured.")
  await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "gym-training-log-collection", jobId })
}

async function enqueueGymTrainingHistoryAfterBattleStatsChange(
  env: WorkerEnv,
  playerId: string,
  battleStats: Record<string, number | null>,
): Promise<void> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return
  const db = requireDb(env)
  const eligibility = await db.prepare(
    "SELECT c.historical_collection_enabled AS enabled, k.player_id AS historicalKeyPlayerId, s.disabled_at AS disabledAt FROM portal_user_consents c LEFT JOIN gym_training_historical_keys k ON k.player_id = c.player_id LEFT JOIN dashboard_member_status s ON s.player_id = c.player_id WHERE c.player_id = ?",
  ).bind(playerId).first<{ enabled: number; historicalKeyPlayerId: string | null; disabledAt: string | null }>()
  if (Number(eligibility?.enabled) !== 1 || !eligibility?.historicalKeyPlayerId || eligibility.disabledAt) return
  const recentLogs = await db.prepare(
    "SELECT log_id AS logId, event_timestamp AS eventTimestamp, title, log_json AS logJson FROM gym_training_event_logs WHERE player_id = ? ORDER BY event_timestamp DESC, log_id DESC LIMIT 250",
  ).bind(playerId).all<{ logId: string; eventTimestamp: number; title: string | null; logJson: string }>()
  const rows = recentLogs.results ?? []
  if (!rows.length) return

  const latestAfterByStat = new Map<string, number>()
  for (const row of rows) {
    let record: unknown = null
    try { record = JSON.parse(row.logJson) as unknown } catch { continue }
    const parsed = parseGymHistoryLog({ title: row.title || "Gym training", record: isRecord(record) ? record : {} })
    if (parsed.stat && parsed.statAfter !== null && !latestAfterByStat.has(parsed.stat)) {
      latestAfterByStat.set(parsed.stat, parsed.statAfter)
    }
    if (latestAfterByStat.size === 4) break
  }
  const changed = Array.from(latestAfterByStat.entries()).some(([stat, lastLoggedAfter]) => {
    const live = battleStats[stat]
    return typeof live === "number" && Number.isFinite(live) && Math.abs(live - lastLoggedAfter) > 0.01
  })
  if (!changed) return

  const latestEventAt = Number(rows[0].eventTimestamp)
  if (!Number.isFinite(latestEventAt) || latestEventAt <= 0) return
  const signature = ["strength", "defense", "speed", "dexterity"]
    .map((stat) => `${stat}:${typeof battleStats[stat] === "number" ? battleStats[stat] : "missing"}`)
    .join("|")
  const job = await db.prepare(
    "SELECT job_id AS jobId, status, last_battle_stats_signature AS lastBattleStatsSignature FROM gym_training_collection_jobs WHERE player_id = ?",
  ).bind(playerId).first<{ jobId: string; status: string; lastBattleStatsSignature: string | null }>()
  if (job && ["queued", "running"].includes(job.status)) return
  if (job?.status === "complete" && job.lastBattleStatsSignature === signature) return

  const now = new Date().toISOString()
  const jobId = job?.jobId || crypto.randomUUID()
  if (job) {
    await db.prepare(
      "UPDATE gym_training_collection_jobs SET status = 'queued', cursor_url = NULL, cursor_direction = NULL, stop_before_timestamp = ?, last_battle_stats_signature = ?, pages_collected = 0, logs_scanned = 0, logs_collected = 0, last_error = NULL, completed_at = NULL, updated_at = ? WHERE player_id = ?",
    ).bind(latestEventAt, signature, now, playerId).run()
  } else {
    await db.prepare(
      "INSERT INTO gym_training_collection_jobs (job_id, player_id, status, cursor_url, cursor_direction, stop_before_timestamp, last_battle_stats_signature, pages_collected, logs_scanned, logs_collected, created_at, updated_at) VALUES (?, ?, 'queued', NULL, NULL, ?, ?, 0, 0, 0, ?, ?)",
    ).bind(jobId, playerId, latestEventAt, signature, now, now).run()
  }
  try {
    await sendGymTrainingCollectionJob(env, jobId)
  } catch {
    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_battle_stats_signature = NULL, last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The incremental gym-history job could not be queued. It will be retried on the next Battle Stats refresh.", new Date().toISOString(), jobId).run()
    throw new Error("The incremental gym-history job could not be queued.")
  }
}

async function runGymTrainingCollectionPage(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare(
    "SELECT job_id, player_id, status, cursor_url, cursor_direction, stop_before_timestamp, pages_collected, logs_scanned, logs_collected FROM gym_training_collection_jobs WHERE job_id = ?"
  ).bind(jobId).first<{
    job_id: string
    player_id: string
    status: string
    cursor_url: string | null
    cursor_direction: string | null
    stop_before_timestamp: number | null
    pages_collected: number
    logs_scanned: number
    logs_collected: number
  }>()
  if (!job || ["complete", "failed", "cancelled"].includes(job.status)) return

  const [portalConsent, connection, memberStatus] = await Promise.all([
    db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
      .bind(job.player_id).first<{ enabled: number }>(),
    db.prepare("SELECT player_id FROM gym_training_historical_keys WHERE player_id = ?")
      .bind(job.player_id).first<{ player_id: string }>(),
    db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?")
      .bind(job.player_id).first<{ disabled_at: string | null }>(),
  ])
  if (Number(portalConsent?.enabled) !== 1) {
    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection is disabled in the member's central portal preferences. Previously collected records were retained.", new Date().toISOString(), jobId).run()
    return
  }
  if (memberStatus?.disabled_at) {
    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Gym training collection was cancelled because this member's dashboard access is disabled.", new Date().toISOString(), jobId).run()
    return
  }

  const apiKey = connection ? await savedKey(env, job.player_id) : null
  if (!apiKey) {
    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("The member's saved portal key is no longer connected. Reconnect a key with User → Log access through Account Settings.", new Date().toISOString(), jobId).run()
    return
  }

  await throttleHalloweenRequest(env, job.player_id)
  const factionId = await verifyFactionMembershipWithKey(apiKey)
  if (!await isActiveOrganizationFaction(env, factionId)) {
    await applyConfirmedFactionDeparture(env, job.player_id, factionId)
    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Historical collection requires current membership in an active registered organization faction.", new Date().toISOString(), jobId).run()
    return
  }

  let cursorUrl = job.cursor_url
  let cursorDirection = job.cursor_direction
  let pages = Number(job.pages_collected ?? 0)
  let scannedTotal = Number(job.logs_scanned ?? 0)
  let logsTotal = Number(job.logs_collected ?? 0)

  // Verify membership once per bounded batch, not once per historical API
  // page. Persist the cursor after every page so a retry never replays progress.
  for (let pagesProcessed = 0; pagesProcessed < HISTORICAL_LOG_PAGES_PER_QUEUE_MESSAGE; pagesProcessed += 1) {
    const requestUrl = cursorUrl || (() => {
      const url = new URL("https://api.torn.com/v2/user/log")
      url.searchParams.set("limit", "100")
      url.searchParams.set("sort", "desc")
      return url.toString()
    })()
    const parsedUrl = new URL(requestUrl)
    if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "api.torn.com" ||
        parsedUrl.pathname !== "/v2/user/log" || parsedUrl.searchParams.has("key")) {
      throw new Error("Torn returned an unsafe gym training pagination URL. The API key was not sent.")
    }

    await throttleHalloweenRequest(env, job.player_id)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    let response: Response
    let payload: unknown
    try {
      response = await trackedTornFetch("gym-training-historical-log", parsedUrl.toString(), {
        headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
        signal: controller.signal,
      }, fetch, job.player_id)
      payload = await response.json().catch(() => null)
    } finally {
      clearTimeout(timeout)
    }

    const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
    if (!response.ok || apiError) {
      const code = typeof apiError?.code === "number" ? apiError.code : undefined
      if (code === 2 || code === 16 || code === 18) {
        await db.prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
          .bind("Torn rejected the saved portal key or its User → Log permission was removed. Reconnect a valid member key.", new Date().toISOString(), jobId).run()
        return
      }
      throw new Error(code === 5 || code === 8 || code === 14
        ? "Torn rate limit reached during gym training history collection."
        : code === 9 ? "Torn's API is currently disabled." : "Torn gym training log request failed.")
    }
    if (!isRecord(payload) || !Array.isArray(payload.log)) {
      throw new Error("Torn returned an unexpected gym training user log response.")
    }

    const collectedAt = new Date().toISOString()
    let scanned = 0
    let inserted = 0
    let reachedStopBoundary = false
    for (const raw of payload.log) {
      if (!isRecord(raw) || raw.id == null || !Number.isFinite(Number(raw.timestamp))) continue
      if (job.stop_before_timestamp !== null && Number(raw.timestamp) < Number(job.stop_before_timestamp)) {
        reachedStopBoundary = true
        break
      }
      scanned += 1
      if (!isGymTrainingLog(raw)) continue
      const details = isRecord(raw.details) ? raw.details : {}
      const rawTypeId = details.id == null ? null : Number(details.id)
      const logTypeId = rawTypeId !== null && Number.isFinite(rawTypeId) ? rawTypeId : null
      const result = await db.prepare(
        "INSERT OR IGNORE INTO gym_training_event_logs (player_id, log_id, event_timestamp, log_type_id, category, title, log_json, collected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        job.player_id,
        String(raw.id),
        Number(raw.timestamp),
        logTypeId,
        typeof details.category === "string" ? details.category : null,
        typeof details.title === "string" ? details.title : null,
        asJson(raw),
        collectedAt,
      ).run()
      inserted += Number(result.meta?.changes ?? 0)
    }

    const metadata = isRecord(payload._metadata) ? payload._metadata : {}
    const links = isRecord(metadata.links) ? metadata.links : {}
    const direction = cursorDirection || (typeof links.prev === "string" ? "prev" : "next")
    const candidate = links[direction]
    const nextUrl = typeof candidate === "string" ? candidate : null
    pages += 1
    scannedTotal += scanned
    logsTotal += inserted
    const now = new Date().toISOString()

    if (reachedStopBoundary) {
      await db.prepare("UPDATE gym_training_collection_jobs SET status = 'complete', cursor_url = NULL, cursor_direction = NULL, pages_collected = ?, logs_scanned = ?, logs_collected = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE job_id = ?")
        .bind(pages, scannedTotal, logsTotal, now, now, jobId).run()
      return
    }

    if (nextUrl) {
      const next = new URL(nextUrl, parsedUrl)
      if (next.protocol !== "https:" || next.hostname !== "api.torn.com" ||
          next.pathname !== "/v2/user/log" || next.searchParams.has("key")) {
        throw new Error("Torn returned an unsafe gym training pagination link.")
      }
      cursorUrl = next.toString()
      cursorDirection = direction
      await db.prepare("UPDATE gym_training_collection_jobs SET status = 'running', cursor_url = ?, cursor_direction = ?, pages_collected = ?, logs_scanned = ?, logs_collected = ?, last_error = NULL, updated_at = ? WHERE job_id = ?")
        .bind(cursorUrl, cursorDirection, pages, scannedTotal, logsTotal, now, jobId).run()
      continue
    }

    await db.prepare("UPDATE gym_training_collection_jobs SET status = 'complete', cursor_url = NULL, cursor_direction = NULL, pages_collected = ?, logs_scanned = ?, logs_collected = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE job_id = ?")
      .bind(pages, scannedTotal, logsTotal, now, now, jobId).run()
    return
  }

  await sendGymTrainingCollectionJob(env, jobId)
}

async function runHalloweenLiveSnapshot(env: WorkerEnv, playerId: string, eventYear: number, snapshotKind: "opening" | "periodic" | "closing" | "manual"): Promise<Record<string, unknown>> {
  const db = requireDb(env)
  const personal = await getHalloweenMemberEventWindow(env, playerId, eventYear)
  if (!personal) throw new Error("No Halloween event window is configured for that year.")
  if (!personal.window.configured || !personal.window.startAt || !personal.window.endAt) throw new Error("Select your personal Trick or Treat start time before collecting live snapshots.")
  const startMs = Date.parse(personal.window.startAt)
  const endMs = Date.parse(personal.window.endAt)
  const nowMs = Date.now()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error("The personal Halloween event window is invalid.")
  if (snapshotKind === "manual" && (nowMs < startMs || nowMs >= endMs)) throw new Error("Manual live snapshots are only available during your personal Halloween event window.")

  const apiKey = await savedKey(env, playerId)
  if (!apiKey) throw new Error("This member has no saved faction login key.")
  await throttleHalloweenRequest(env, playerId)
  const factionId = await verifyFactionMembershipWithKey(apiKey)
  if (!await isActiveOrganizationFaction(env, factionId)) {
    await applyConfirmedFactionDeparture(env, playerId, factionId)
    throw new Error("This member is not in an active registered organization faction. Halloween snapshots were not collected.")
  }

  await throttleHalloweenRequest(env, playerId)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)
  let response: Response
  let payload: unknown
  try {
    response = await trackedTornFetch("halloween-live-collection", "https://api.torn.com/v2/user/halloween", {
      headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
      signal: controller.signal,
    }, fetch, playerId)
    payload = await response.json().catch(() => null)
  } finally { clearTimeout(timeout) }
  const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
  if (!response.ok || error) {
    const code = typeof error?.code === "number" ? error.code : undefined
    throw new Error(code === 5 || code === 8 || code === 14 ? "Torn rate limit reached while collecting the Halloween summary." : code === 9 ? "Torn's API is currently disabled." : code === 3 ? "The saved login key does not have the Minimal Access Halloween selection." : "Torn's Halloween summary endpoint is temporarily unavailable.")
  }
  const halloween = isRecord(payload) && isRecord(payload.halloween) ? payload.halloween : null
  const treats = isRecord(halloween?.treats) ? halloween.treats : null
  const upgrades = Array.isArray(halloween?.basket_upgrades) ? halloween.basket_upgrades : null
  if (!treats || !upgrades) throw new Error("Torn returned an incomplete Halloween treats summary.")
  const current = Number(treats.current)
  const total = Number(treats.total)
  if (!Number.isInteger(current) || current < 0 || !Number.isInteger(total) || total < 0) throw new Error("Torn returned invalid Halloween treat counts.")
  const metadata = isRecord(payload) && isRecord(payload._metadata) ? payload._metadata : {}
  const sourceTimestamp = typeof metadata.timestamp === "number" && Number.isFinite(metadata.timestamp) ? metadata.timestamp : null
  const capturedAt = new Date().toISOString()
  await db.prepare("INSERT INTO halloween_live_snapshots (event_year, player_id, captured_at, snapshot_kind, treats_current, treats_total, upgrades_json, payload_json, source_timestamp, collection_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'complete')")
    .bind(eventYear, playerId, capturedAt, snapshotKind, current, total, asJson(upgrades), asJson(payload), sourceTimestamp).run()
  return { eventYear, playerId, capturedAt, snapshotKind, treatsCurrent: current, treatsTotal: total, upgradesUnlocked: upgrades.length, sourceTimestamp }
}

async function runHalloweenLiveSnapshotJob(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_id AS jobId, player_id AS playerId, event_year AS eventYear, snapshot_kind AS snapshotKind, status FROM halloween_live_snapshot_jobs WHERE job_id = ?")
    .bind(jobId).first<{ jobId: string; playerId: string; eventYear: number; snapshotKind: "opening" | "periodic" | "closing"; status: string }>()
  if (!job || job.status === "complete" || job.status === "failed") return
  const memberStatus = await db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?")
    .bind(job.playerId).first<{ disabled_at: string | null }>()
  if (memberStatus?.disabled_at) {
    await db.prepare("UPDATE halloween_live_snapshot_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind("Snapshot was cancelled because this member's dashboard access is disabled.", new Date().toISOString(), jobId).run()
    return
  }
  await db.prepare("UPDATE halloween_live_snapshot_jobs SET status = 'running', updated_at = ? WHERE job_id = ?")
    .bind(new Date().toISOString(), jobId).run()
  try {
    await runHalloweenLiveSnapshot(env, job.playerId, job.eventYear, job.snapshotKind)
    const now = new Date().toISOString()
    await db.prepare("UPDATE halloween_live_snapshot_jobs SET status = 'complete', completed_at = ?, updated_at = ?, last_error = NULL WHERE job_id = ?")
      .bind(now, now, jobId).run()
  } catch (error) {
    const now = new Date().toISOString()
    const message = error instanceof Error ? error.message.slice(0, 240) : "Halloween snapshot failed."
    // Keep transient failures eligible for the queue's bounded retry policy.
    // The consumer marks the job failed only after the final delivery attempt.
    await db.prepare("UPDATE halloween_live_snapshot_jobs SET status = 'queued', last_error = ?, updated_at = ? WHERE job_id = ?")
      .bind(message, now, jobId).run()
    throw error
  }
}

async function enqueueHalloweenLiveSnapshot(env: WorkerEnv, eventYear: number, playerId: string, kind: "opening" | "periodic" | "closing", bucketStart: number): Promise<boolean> {
  if (!env.GLOBAL_RANKINGS_QUEUE) return false
  const db = requireDb(env)
  const now = new Date().toISOString()
  const jobId = crypto.randomUUID()
  // The schema's unique event/member/kind/bucket key is the idempotency guard.
  // INSERT OR IGNORE avoids a separate preflight SELECT for every member.
  const inserted = await db.prepare(
    "INSERT OR IGNORE INTO halloween_live_snapshot_jobs (job_id, event_year, player_id, snapshot_kind, bucket_start, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)",
  ).bind(jobId, eventYear, playerId, kind, bucketStart, now, now).run()
  if (Number(inserted.meta?.changes ?? 0) !== 1) return false
  try {
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "halloween-live-snapshot", jobId })
    return true
  } catch (error) {
    // A send failure must not strand an unsent queued row. The next scheduler
    // pass can then retry the same unique bucket with a new job ID.
    await db.prepare("DELETE FROM halloween_live_snapshot_jobs WHERE job_id = ? AND status = 'queued'")
      .bind(jobId).run().catch(() => undefined)
    throw error
  }
}

async function enqueueScheduledHalloweenSnapshots(env: WorkerEnv, scheduledTime: number): Promise<number> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return 0
  const db = requireDb(env)
  const factionIds = await loadActiveOrganizationFactionIds(env)
  if (!factionIds.length) return 0
  const factionPlaceholders = factionIds.map(() => "?").join(", ")
  const candidates = await db.prepare(
    `WITH params AS (
       SELECT ? AS now_ms
     ),
     member_windows AS (
       SELECT
         e.event_year AS event_year,
         p.player_id AS player_id,
         p.player_name AS player_name,
         e.start_at AS event_start_at,
         e.end_at AS event_end_at,
         s.start_minute_of_day AS start_minute_of_day,
         params.now_ms AS now_ms,
         CAST(strftime('%s', substr(e.start_at, 1, 10) || 'T00:00:00Z') AS INTEGER) * 1000
           + s.start_minute_of_day * 60000 AS member_start_ms,
         CAST(strftime('%s', substr(e.end_at, 1, 10) || 'T00:00:00Z') AS INTEGER) * 1000
           + s.start_minute_of_day * 60000 AS member_end_ms,
         (SELECT MAX(snap.captured_at)
          FROM halloween_live_snapshots snap
          WHERE snap.event_year = e.event_year AND snap.player_id = p.player_id) AS last_captured_at,
         EXISTS(
           SELECT 1 FROM halloween_live_snapshot_jobs opening
           WHERE opening.event_year = e.event_year AND opening.player_id = p.player_id
             AND opening.snapshot_kind = 'opening' AND opening.status = 'complete'
         ) AS opening_complete,
         EXISTS(
           SELECT 1 FROM halloween_live_snapshot_jobs closing
           WHERE closing.event_year = e.event_year AND closing.player_id = p.player_id
             AND closing.snapshot_kind = 'closing' AND closing.status = 'complete'
         ) AS closing_complete
       FROM halloween_event_windows e
       JOIN halloween_member_event_slots s ON s.event_year = e.event_year
       JOIN players p ON p.player_id = s.player_id
       LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id
       CROSS JOIN params
       WHERE e.live_collection_enabled = 1
         AND p.faction_id IN (${factionPlaceholders})
         AND st.disabled_at IS NULL
     ),
     member_buckets AS (
       SELECT *,
         CAST(member_start_ms / 1000 AS INTEGER) AS opening_bucket_start,
         CAST(member_end_ms / 1000 AS INTEGER) AS closing_bucket_start,
         CAST((member_start_ms
           + CAST((now_ms - member_start_ms) / 21600000 AS INTEGER) * 21600000) / 1000 AS INTEGER)
           AS periodic_bucket_start
       FROM member_windows
     ),
     member_state AS (
       SELECT *,
         EXISTS(
           SELECT 1 FROM halloween_live_snapshot_jobs opening
           WHERE opening.event_year = b.event_year AND opening.player_id = b.player_id
             AND opening.snapshot_kind = 'opening' AND opening.bucket_start = b.opening_bucket_start
         ) AS opening_job_exists,
         EXISTS(
           SELECT 1 FROM halloween_live_snapshot_jobs periodic
           WHERE periodic.event_year = b.event_year AND periodic.player_id = b.player_id
             AND periodic.snapshot_kind = 'periodic' AND periodic.bucket_start = b.periodic_bucket_start
         ) AS periodic_job_exists,
         EXISTS(
           SELECT 1 FROM halloween_live_snapshot_jobs closing
           WHERE closing.event_year = b.event_year AND closing.player_id = b.player_id
             AND closing.snapshot_kind = 'closing' AND closing.bucket_start = b.closing_bucket_start
         ) AS closing_job_exists
       FROM member_buckets b
     ),
     scheduled_candidates AS (
       SELECT *,
         CASE
           WHEN now_ms >= member_start_ms - 300000 AND now_ms <= member_start_ms + 60000
             AND opening_complete = 0
             THEN CASE WHEN opening_job_exists = 0 THEN 'opening' END
           WHEN now_ms >= member_start_ms AND now_ms < member_end_ms
             AND (last_captured_at IS NULL
               OR COALESCE(CAST(strftime('%s', last_captured_at) AS INTEGER) * 1000, -1) <= now_ms - 21600000)
             THEN CASE WHEN periodic_job_exists = 0 THEN 'periodic' END
           WHEN now_ms >= member_end_ms AND now_ms <= member_end_ms + 300000
             AND closing_complete = 0
             THEN CASE WHEN closing_job_exists = 0 THEN 'closing' END
         END AS snapshot_kind
       FROM member_state
     )
     SELECT event_year AS eventYear, player_id AS playerId, snapshot_kind AS snapshotKind,
       CASE snapshot_kind
         WHEN 'opening' THEN opening_bucket_start
         WHEN 'periodic' THEN periodic_bucket_start
         WHEN 'closing' THEN closing_bucket_start
       END AS bucketStart,
       event_start_at AS eventStartAt, event_end_at AS eventEndAt,
       start_minute_of_day AS startMinuteOfDay
     FROM scheduled_candidates
     WHERE snapshot_kind IS NOT NULL
     ORDER BY event_year, member_start_ms, player_id`,
  ).bind(scheduledTime, ...factionIds).all<{
    eventYear: number
    playerId: string
    snapshotKind: "opening" | "periodic" | "closing"
    bucketStart: number
    eventStartAt: string
    eventEndAt: string
    startMinuteOfDay: number
  }>()
  let queued = 0
  for (const candidate of candidates.results ?? []) {
    // Validate the stored personal slot/window at the boundary before queuing.
    try {
      buildHalloweenMemberEventWindow({
        eventYear: Number(candidate.eventYear),
        startAt: String(candidate.eventStartAt),
        endAt: String(candidate.eventEndAt),
      }, Number(candidate.startMinuteOfDay))
    } catch {
      continue
    }
    const bucketStart = Number(candidate.bucketStart)
    if (!Number.isSafeInteger(bucketStart) || bucketStart <= 0) continue
    if (await enqueueHalloweenLiveSnapshot(
      env,
      Number(candidate.eventYear),
      String(candidate.playerId),
      candidate.snapshotKind,
      bucketStart,
    )) queued++
  }
  return queued
}

async function markAdminFactionDirectoryRefreshFailed(env: WorkerEnv, jobId: string, reason: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_type, status FROM admin_jobs WHERE job_id = ?").bind(jobId)
    .first<{ job_type: string; status: string }>()
  if (!job || job.job_type !== "endpoint-refresh" || job.status !== "running") return
  const message = reason.slice(0, 220)
  const updated = await db.prepare("UPDATE admin_jobs SET status = 'failed', finished_at = ?, error_message = ? WHERE job_id = ? AND status = 'running'")
    .bind(new Date().toISOString(), message, jobId).run()
  if ((updated.meta?.changes ?? 0) === 0) return
  const actor: Session = { player_id: ADMIN_PLAYER_ID, player_name: "SharpSplinter", is_admin: 1 }
  await writeAdminAudit(env, actor, "job.failed", "job", jobId, "failed",
    "Faction directory refresh could not finish after repeated queue attempts.", { jobType: "endpoint-refresh", error: message })
}

async function continueAdminFactionDirectoryRefresh(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_type, status, job_payload_json AS jobPayloadJson, result_json AS resultJson FROM admin_jobs WHERE job_id = ?")
    .bind(jobId).first<{ job_type: string; status: string; jobPayloadJson: string | null; resultJson: string | null }>()
  if (!job || job.job_type !== "endpoint-refresh" || job.status !== "running") return

  const config = parseStoredJson(job.jobPayloadJson)
  if (!isRecord(config) || !Array.isArray(config.endpoints) || !config.endpoints.includes("faction-directory")) {
    throw new Error("The saved administrator job does not include the faction directory endpoint.")
  }
  const rawResult = parseStoredJson(job.resultJson)
  if (!isRecord(rawResult)) throw new Error("The saved administrator job result is unavailable.")
  const globalResults = isRecord(rawResult.globalResults) ? { ...rawResult.globalResults } : {}
  const previous = isRecord(globalResults["faction-directory"]) ? globalResults["faction-directory"] : {}
  const previousBatches = Number(previous.batches ?? 1)
  const apiKey = workerServiceTornApiKey(env)
  if (!apiKey) throw new Error("Worker TORN_API_KEY_SERVICE is not configured for faction-directory refresh.")
  const batch = await syncFactionDirectorDirectory(env, apiKey, ADMIN_FACTION_DIRECTORY_BATCH_SIZE, true)
  const batches = Math.max(1, Number.isSafeInteger(previousBatches) ? previousBatches : 1) + 1
  const processed = Math.max(0, Number(previous.processed) || 0) + batch.processed
  const safetyLimitReached = batch.pending > 0 && batches >= ADMIN_FACTION_DIRECTORY_MAX_BATCHES
  const summary = {
    ...batch,
    processed,
    pending: batch.pending,
    batchSize: ADMIN_FACTION_DIRECTORY_BATCH_SIZE,
    batches,
    complete: batch.pending === 0,
    ...(safetyLimitReached ? { safetyLimitReached: true } : {}),
  }
  globalResults["faction-directory"] = summary
  const result: Record<string, unknown> = { ...rawResult, globalResults }

  if (batch.pending > 0 && !safetyLimitReached) {
    if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background queue is unavailable to continue the faction-directory refresh.")
    await db.prepare("UPDATE admin_jobs SET status = 'running', result_json = ?, error_message = NULL WHERE job_id = ? AND status = 'running'")
      .bind(asJson(result), jobId).run()
    await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_DIRECTOR_ADMIN_QUEUE_KIND, jobId }, { delaySeconds: ADMIN_FACTION_DIRECTORY_BATCH_DELAY_SECONDS })
    return
  }

  delete result.pendingFactionDirectoryJobId
  if (safetyLimitReached) {
    result.partialFailure = true
    const endpoints: Record<string, unknown> = isRecord(result.endpoints) ? { ...result.endpoints } : {}
    const stats: Record<string, unknown> = isRecord(endpoints["faction-directory"]) ? { ...endpoints["faction-directory"] } : { attempted: 1, succeeded: 1, failed: 0 }
    stats.succeeded = Math.max(0, Number(stats.succeeded ?? 1) - 1)
    stats.failed = Number(stats.failed ?? 0) + 1
    endpoints["faction-directory"] = stats
    result.endpoints = endpoints
    result.globalSuccesses = Math.max(0, Number(result.globalSuccesses ?? 0) - 1)
    result.globalFailures = Number(result.globalFailures ?? 0) + 1
    result.failedEndpointCalls = Number(result.failedEndpointCalls ?? 0) + 1
    result.successfulEndpointCalls = Math.max(0, Number(result.successfulEndpointCalls ?? 0) - 1)
    const failures = Array.isArray(result.failures) ? result.failures.slice() : []
    failures.push({ endpoint: "faction-directory", error: `Safety limit reached after ${ADMIN_FACTION_DIRECTORY_MAX_BATCHES} batches; ${batch.pending} members remain pending.` })
    result.failures = failures.slice(0, 30)
  }

  const update = await db.prepare("UPDATE admin_jobs SET status = 'completed', finished_at = ?, result_json = ?, error_message = NULL WHERE job_id = ? AND status = 'running'")
    .bind(new Date().toISOString(), asJson(result), jobId).run()
  if ((update.meta?.changes ?? 0) === 0) return

  const actor: Session = { player_id: ADMIN_PLAYER_ID, player_name: "SharpSplinter", is_admin: 1 }
  await writeAdminAudit(env, actor, "job.completed", "job", jobId, result.partialFailure === true ? "failed" : "succeeded",
    result.partialFailure === true
      ? "Administrative endpoint refresh completed with a partial faction-directory result."
      : "Administrative endpoint refresh completed, including all faction-directory batches.",
    { jobType: "endpoint-refresh", factionDirectoryBatches: batches, factionDirectoryPending: batch.pending })
}

async function handleGlobalRankingQueueBatch(batch: { messages: QueueMessage[]; queue?: string }, env: WorkerEnv): Promise<void> {
  if (batch.queue?.endsWith("-dlq")) {
    for (const message of batch.messages) {
      const body = isRecord(message.body) ? message.body : {}
      const runId = typeof body.runId === "string" ? body.runId : ""
      const halloweenJobId = typeof body.jobId === "string" ? body.jobId : ""
      const liveSnapshotJobId = typeof body.jobId === "string" ? body.jobId : ""
      if (body.kind === FACTION_DIRECTOR_WEEKLY_QUEUE_KIND && halloweenJobId) {
        await markScheduledWeeklyFactionDirectoryRefreshFailed(env, halloweenJobId, "scheduled weekly faction-directory refresh exhausted its background queue retries.")
        message.ack()
        continue
      }
      if (body.kind === FACTION_DIRECTOR_ADMIN_QUEUE_KIND && halloweenJobId) {
        await markAdminFactionDirectoryRefreshFailed(env, halloweenJobId, "Faction directory refresh exhausted its background queue retries.")
        message.ack()
        continue
      }
      if (body.kind === FACTION_TORNSTATS_QUEUE_KIND && runId) {
        await markFactionTornStatsRunFailed(env, runId, new Error("TornStats collection exhausted its queue retries."))
      } else if (body.kind === FACTION_STATS_QUEUE_KIND && runId) {
        await markFactionStatsRunFailed(env, runId, new Error("Faction stats collection exhausted its queue retries."))
      } else if (body.kind === FACTION_PERFORMANCE_QUEUE_KIND && runId) {
        await markFactionPerformanceRunFailed(env, runId, new Error("Faction performance collection exhausted its queue retries."))
      } else if (body.kind === FACTION_BATTLE_STATS_QUEUE_KIND && runId) {
        await markFactionBattleStatsRunFailed(env, runId, "TornStats boundary collection exhausted its background queue retries.")
      } else if (body.kind === "faction-weekly-finalize") {
        console.error("Weekly report finalization exhausted its queue retries.")
      } else if (body.kind === "halloween-live-snapshot" && liveSnapshotJobId) {
        await requireDb(env).prepare("UPDATE halloween_live_snapshot_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
          .bind("Live Halloween snapshot exhausted its queue retries.", new Date().toISOString(), liveSnapshotJobId).run()
      } else if (body.kind === "hourly-user-battle-stats-refresh" && typeof body.playerId === "string") {
        await requireDb(env).prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
          .bind("Hourly Battle Stats refresh exhausted its queue retries.", new Date().toISOString(), body.playerId).run()
      } else if (body.kind === "gym-training-log-collection" && halloweenJobId) {
        await requireDb(env).prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ? AND status NOT IN ('complete', 'cancelled')")
          .bind("Gym training history collection exhausted its background queue retries.", new Date().toISOString(), halloweenJobId).run()
      } else if (body.kind === "christmas-town-log-collection" && halloweenJobId) {
        await requireDb(env).prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ? AND status NOT IN ('complete', 'cancelled')")
          .bind("Christmas Town history collection exhausted its background queue retries.", new Date().toISOString(), halloweenJobId).run()
      } else if (body.kind === "halloween-log-collection" && halloweenJobId) {
        await requireDb(env).prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ? AND status NOT IN ('complete', 'cancelled')")
          .bind("Historical collection exhausted its queue retries. Check the saved key's User → Log access and retry.", new Date().toISOString(), halloweenJobId).run()
      } else if (body.kind === "halloween-attack-metrics" && halloweenJobId) {
        await requireDb(env).prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ? AND status NOT IN ('complete', 'cancelled')")
          .bind("Detailed attack collection exhausted its queue retries. Check User → Attacks access and retry.", new Date().toISOString(), halloweenJobId).run()
      } else if (body.kind === "manual-snapshot-recovery" && runId) {
        await markManualSnapshotRecoveryFailed(env, runId, "Manual snapshot recovery exhausted its queue retries.")
      } else if (body.kind === "manual-snapshot-recovery" && runId) {
        await markManualSnapshotRecoveryFailed(env, runId, "Manual snapshot recovery exhausted its queue retries.")
      } else if (runId) {
        await markGlobalRankingRunFailed(env, runId, new Error("Global-ranking refresh exhausted its queue retries. The last good cache was preserved."))
      }
      message.ack()
    }
    return
  }
  for (const message of batch.messages) {
    const body = isRecord(message.body) ? message.body : {}
    const runId = typeof body.runId === "string" ? body.runId : ""
    const halloweenJobId = typeof body.jobId === "string" ? body.jobId : ""
    const liveSnapshotJobId = typeof body.jobId === "string" ? body.jobId : ""
    if (body.kind === FACTION_DIRECTOR_WEEKLY_QUEUE_KIND && halloweenJobId) {
      try {
        await continueScheduledWeeklyFactionDirectoryRefresh(env, halloweenJobId)
        message.ack()
      } catch {
        // Let Cloudflare Queue retries and the DLQ record terminal failures.
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(120, attempts * 30) })
      }
      continue
    }
    if (body.kind === FACTION_DIRECTOR_ADMIN_QUEUE_KIND && halloweenJobId) {
      try {
        await continueAdminFactionDirectoryRefresh(env, halloweenJobId)
        message.ack()
      } catch {
        // Keep retry handling inside the queue; exhausted attempts reach the DLQ,
        // where the associated admin job is marked failed.
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(120, attempts * 30) })
      }
      continue
    }
    if (body.kind === FACTION_TORNSTATS_QUEUE_KIND && runId) {
      try {
        await runFactionTornStatsCollection(env, runId)
        message.ack()
      } catch (error) {
        const safe = tornStatsCollectionSafeError(error)
        console.error("TornStats collection attempt failed", { runId, summary: safe.summary, status: safe.status })
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(60, attempts * 10) })
      }
      continue
    }
    if (body.kind === FACTION_STATS_QUEUE_KIND && runId) {
      try {
        await runFactionStatsCollection(env, runId)
        message.ack()
      } catch (error) {
        const safe = factionCollectionSafeError(error)
        console.error("Faction stats collection attempt failed", { runId, summary: safe.summary, tornCode: safe.tornCode })
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(60, attempts * 10) })
      }
      continue
    }
    if (body.kind === FACTION_BATTLE_STATS_QUEUE_KIND && runId) {
      try {
        await runFactionBattleStatsCollection(env, runId)
        message.ack()
      } catch (error) {
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        const delaySeconds = error instanceof TornStatsApiError && error.status === 429 ? 60 : Math.min(90, attempts * 15)
        message.retry({ delaySeconds })
      }
      continue
    }
    if (body.kind === FACTION_PERFORMANCE_QUEUE_KIND && runId) {
      try {
        await runFactionPerformanceCollection(env, runId)
        message.ack()
      } catch (error) {
        // Emit only the classified, sanitized reason; never log the key,
        // request headers, raw upstream body, or arbitrary exception text.
        const safe = factionCollectionSafeError(error)
        console.error("Faction performance collection attempt failed", {
          runId,
          summary: safe.summary,
          tornCode: safe.tornCode,
        })
        // Leave retry exhaustion to Cloudflare Queues so the configured DLQ
        // receives the message and records the terminal collection failure.
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(60, attempts * 10) })
      }
      continue
    }
    if (body.kind === "faction-weekly-finalize") {
      const weekStartAt = typeof body.weekStartAt === "string" ? body.weekStartAt : ""
      const parsedStart = Date.parse(weekStartAt)
      if (!Number.isFinite(parsedStart) || !isWeeklyFactionBoundary(parsedStart) || new Date(parsedStart).toISOString() !== weekStartAt) {
        message.ack()
        continue
      }
      try {
        await finalizeFactionWeeklyReport(env, parsedStart)
        message.ack()
      } catch {
        const attempts = Math.max(1, Number(message.attempts ?? 1))
        message.retry({ delaySeconds: Math.min(60, attempts * 10) })
      }
      continue
    }
    if (body.kind === "halloween-live-snapshot" && liveSnapshotJobId) {
      try {
        await runHalloweenLiveSnapshotJob(env, liveSnapshotJobId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(60, attempts * 10) })
        else {
          await requireDb(env).prepare("UPDATE halloween_live_snapshot_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("Live Halloween snapshot failed after repeated Torn API errors.", new Date().toISOString(), liveSnapshotJobId).run()
          message.ack()
        }
      }
      continue
    }
    if (body.kind === "hourly-user-battle-stats-refresh" && typeof body.playerId === "string") {
      try {
        await runUserBattleStatsRefresh(env, body.playerId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(90, attempts * 15) })
        else {
          await requireDb(env).prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
            .bind("Hourly Battle Stats refresh failed after repeated Torn API errors.", new Date().toISOString(), body.playerId).run()
          message.ack()
        }
      }
      continue
    }
    if (body.kind === "gym-training-log-collection" && halloweenJobId) {
      try {
        await runGymTrainingCollectionPage(env, halloweenJobId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(30, attempts * 5) })
        else {
          await requireDb(env).prepare("UPDATE gym_training_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("Gym training history collection failed after repeated Torn API errors. Retry collection from Account Settings.", new Date().toISOString(), halloweenJobId).run()
          message.ack()
        }
      }
      continue
    }
    if (body.kind === "christmas-town-log-collection" && halloweenJobId) {
      try {
        await runChristmasTownLogCollectionPage(env, halloweenJobId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(30, attempts * 5) })
        else {
          await requireDb(env).prepare("UPDATE christmas_town_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("Christmas Town history collection failed after repeated Torn API errors. Retry collection from the Christmas Town page.", new Date().toISOString(), halloweenJobId).run()
          message.ack()
        }
      }
      continue
    }
    if (body.kind === "halloween-log-collection" && halloweenJobId) {
      try {
        await runHalloweenLogCollectionPage(env, halloweenJobId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(30, attempts * 5) })
        else {
          await requireDb(env).prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("Historical collection failed after repeated Torn API errors. Retry the collection from the Historical tab.", new Date().toISOString(), halloweenJobId).run()
          message.ack()
        }
      }
      continue
    }
    if (body.kind === "halloween-attack-metrics" && halloweenJobId) {
      try {
        await runHalloweenAttackMetricsPage(env, halloweenJobId)
        message.ack()
      } catch {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) message.retry({ delaySeconds: Math.min(30, attempts * 5) })
        else {
          await requireDb(env).prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("Detailed attack collection failed after repeated Torn API errors. Retry the collection from the Historical tab.", new Date().toISOString(), halloweenJobId).run()
          message.ack()
        }
      }
      continue
    }
    if (!runId) { message.ack(); continue }
    if (body.kind === "manual-snapshot-recovery") {
      const reportingDay = typeof body.reportingDay === "string" ? body.reportingDay : ""
      try {
        await runManualSnapshotRecovery(env, runId, reportingDay)
        message.ack()
      } catch (error) {
        const attempts = Number(message.attempts ?? 1)
        if (attempts < 4) {
          message.retry({ delaySeconds: Math.min(60, attempts * 15) })
        } else {
          await markManualSnapshotRecoveryFailed(env, runId, error instanceof Error ? error.message : "Manual snapshot recovery failed.")
          message.ack()
        }
      }
      continue
    }
    try {
      const result = await processGlobalRankingQueueMessage(env, runId)
      if (result === "busy") message.retry({ delaySeconds: 5 })
      else message.ack()
    } catch (error) {
      const attempts = Number(message.attempts ?? 1)
      if (attempts < 4) {
        message.retry({ delaySeconds: Math.min(30, attempts * 5) })
      } else {
        await markGlobalRankingRunFailed(env, runId, error)
        message.ack()
      }
    }
  }
}

function historicalAdvertisingBudget(profile: unknown): number | null {
  const keys = ["advertisement_budget", "advertising_budget", "advertising_budget_daily", "ad_budget", "daily_ad_budget", "advertising"]
  const visit = (value: unknown, depth = 0): number | null => {
    if (depth > 6) return null
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = visit(child, depth + 1)
        if (found !== null) return found
      }
      return null
    }
    if (!isRecord(value)) return null
    for (const key of keys) {
      const candidate = value[key]
      if (typeof candidate === "number" && Number.isFinite(candidate)) return Math.max(0, candidate)
    }
    for (const child of Object.values(value)) {
      const found = visit(child, depth + 1)
      if (found !== null) return found
    }
    return null
  }
  return visit(profile)
}

function historicalEmployeeWages(payload: unknown): number | null {
  // Reconstructed history may have a proven daily wage aggregate without a recoverable per-employee roster.
  // Accept it only when its source method is explicit and the accounting identity reconciles exactly.
  if (isRecord(payload) && payload.reconstructed === true && isRecord(payload.wage_reconstruction)) {
    const aggregate = payload.wage_reconstruction
    const totalWages = numericField(aggregate.total_wages)
    const dailyIncome = numericField(aggregate.daily_income)
    const dailyProfit = numericField(aggregate.daily_profit)
    const advertisingBudget = numericField(aggregate.advertising_budget)
    const stockOrderExpense = numericField(aggregate.stock_order_expense)
    const validSource = typeof aggregate.source === "string" && aggregate.source.trim().length > 0
    const validMethod = aggregate.method === "daily-income-minus-daily-profit-minus-advertising-budget-minus-stock-order-expense"
    if (totalWages !== null && totalWages >= 0 && Number.isInteger(totalWages) &&
      dailyIncome !== null && dailyProfit !== null && advertisingBudget !== null && stockOrderExpense !== null &&
      validSource && validMethod &&
      totalWages === dailyIncome - dailyProfit - advertisingBudget - stockOrderExpense) {
      return totalWages
    }
  }
  const hasEmployeeList = Array.isArray(payload) || (isRecord(payload) && (
    Array.isArray(payload.employees) ||
    (isRecord(payload.employees) && Array.isArray(payload.employees.employees))
  ))
  if (!hasEmployeeList) return null
  const employees = employeesFromPayload(payload)
  let total = 0
  for (const employee of employees) {
    const wage = numericField(employee.wage)
    if (wage === null || wage < 0) return null
    total += wage
  }
  return total
}

function historicalStockOrderExpense(stock: unknown): number | null {
  if (stock === null || stock === undefined || (!isRecord(stock) && !Array.isArray(stock))) return null
  const rows: Array<{ name: string; order: number | null; unitCost: number | null; rawCost: unknown }> = []
  const visit = (value: unknown, depth = 0, label = ""): void => {
    if (!value || typeof value !== "object" || depth > 7) return
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(child, depth + 1, String(index + 1)))
      return
    }
    if (!isRecord(value)) return
    const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(value, key)
    const unitCost = numericField(value.cost) ?? numericField(value.unit_cost) ?? numericField(value.cost_per_unit) ?? numericField(value.purchase_price)
    const hasCostField = ["cost", "unit_cost", "cost_per_unit", "purchase_price"].some(hasOwn)
    const hasOrderField = ["on_order", "onOrder"].some(hasOwn)
    const hasInventoryField = ["in_stock", "quantity", "amount", "price", "rrp"].some(hasOwn)
    if (hasOrderField || (hasCostField && hasInventoryField)) {
      rows.push({
        name: String(value.name ?? value.item_name ?? value.itemName ?? label ?? "Stock item"),
        order: numericField(value.on_order) ?? numericField(value.onOrder),
        unitCost,
        rawCost: value.cost
      })
      return
    }
    for (const [key, child] of Object.entries(value)) if (child && typeof child === "object") visit(child, depth + 1, key)
  }
  visit(stock)
  let total = 0
  for (const row of rows) {
    const nonOrderable = typeof row.rawCost === "string" && /cannot be ordered/i.test(row.rawCost)
    if (row.order === null) {
      if (nonOrderable || row.unitCost === 0) continue
      return null
    }
    const order = Math.max(0, row.order)
    if (order === 0) continue
    if (row.unitCost === null) return null
    total += order * Math.max(0, row.unitCost)
  }
  return total
}

function companyProfileRoot(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {}
  if (isRecord(payload.company)) return payload.company
  if (isRecord(payload.profile)) return isRecord(payload.profile.profile) ? payload.profile.profile : payload.profile
  return payload
}
function positiveId(value: unknown): string | null {
  if ((typeof value === "number" || typeof value === "string") && /^\d+$/.test(String(value)) && Number(value) > 0) return String(value)
  return null
}
async function persistFactionDirectorSnapshot(
  env: WorkerEnv,
  profile: unknown,
  stock: unknown = null,
  options: {
    kind: "initialization" | "lock-in"
    sourceTimestamp?: number | null
    schedule?: { cron: string; scheduledTime: number }
    factionId?: string
  },
): Promise<void> {
  if (!env.DB) return
  const root = companyProfileRoot(profile)
  const director = isRecord(root.director) ? root.director : {}
  const playerId = positiveId(director.id ?? director.player_id)
  const companyId = positiveId(root.id ?? root.company_id)
  if (!playerId || !companyId) return

  const type = isRecord(root.type) ? root.type : {}
  const name = typeof root.name === "string" ? root.name : `Company #${companyId}`
  const typeName = typeof type.name === "string" ? type.name : null
  const typeId = typeof type.id === "number" ? type.id : null
  const rating = typeof root.rating === "number" ? root.rating : null
  const income = isRecord(root.income) ? root.income : {}
  const dailyIncome = typeof income.daily === "number" ? income.daily : null
  const weeklyIncome = typeof income.weekly === "number" ? income.weekly : null
  const updatedAt = new Date().toISOString()
  const sourceMs = typeof options.sourceTimestamp === "number" && Number.isFinite(options.sourceTimestamp) && options.sourceTimestamp > 0
    ? options.sourceTimestamp * 1000
    : NaN
  const sourceAt = Number.isFinite(sourceMs) && !Number.isNaN(new Date(sourceMs).getTime()) ? new Date(sourceMs) : null
  const snapshotAt = options.kind === "lock-in"
    ? officialSnapshotSourceTime(options.sourceTimestamp, options.schedule)
    : sourceAt ?? new Date(updatedAt)
  if (!snapshotAt) return
  const fetchedAt = snapshotAt.toISOString()
  const day = new Date(snapshotAt.getTime() - 18 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const db = requireDb(env)
  const currentFaction = options.factionId
    ? { factionId: options.factionId }
    : await db.prepare("SELECT faction_id AS factionId FROM players WHERE player_id = ?").bind(playerId).first<{ factionId: string | null }>()
  const factionId = currentFaction?.factionId && /^[1-9]\d*$/.test(String(currentFaction.factionId))
    ? String(currentFaction.factionId) : null

  // Live directory fields reflect processing time, while historical rows retain
  // Torn's source timestamp whenever it is available.
  if (factionId) {
    await db.prepare("INSERT INTO faction_member_cache (player_id, player_name, faction_id, checked_at, is_director, company_id, company_name, company_type, company_type_id, company_rating, daily_income, weekly_income, profile_json, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET faction_id = excluded.faction_id, is_director = 1, company_id = excluded.company_id, company_name = excluded.company_name, company_type = excluded.company_type, company_type_id = excluded.company_type_id, company_rating = excluded.company_rating, daily_income = excluded.daily_income, weekly_income = excluded.weekly_income, profile_json = excluded.profile_json, updated_at = excluded.updated_at")
      .bind(playerId, typeof director.name === "string" ? director.name : `Player #${playerId}`, factionId, updatedAt, companyId, name, typeName, typeId, rating, dailyIncome, weeklyIncome, asJson(profile), updatedAt).run()
  }

  if (options.kind === "initialization") {
    // A legacy or existing initialization/lock-in row means this is not a new
    // baseline. Never manufacture an initialization snapshot on a later login.
    const existing = await db.prepare("SELECT snapshot_day FROM faction_director_snapshots WHERE player_id = ? AND company_id = ? AND snapshot_day = ? LIMIT 1")
      .bind(playerId, companyId, day).first<{ snapshot_day: string }>()
    if (existing) return
    await db.prepare("INSERT INTO faction_director_snapshots (player_id, company_id, snapshot_day, profile_json, stock_json, fetched_at, snapshot_kind, faction_id) VALUES (?, ?, ?, ?, ?, ?, 'initialization', ?) ON CONFLICT(player_id, company_id, snapshot_day) DO NOTHING")
      .bind(playerId, companyId, day, asJson(profile), stock === null || stock === undefined ? null : asJson(stock), fetchedAt, factionId).run()
    return
  }

  await db.prepare("INSERT INTO faction_director_snapshots (player_id, company_id, snapshot_day, profile_json, stock_json, fetched_at, snapshot_kind, faction_id) VALUES (?, ?, ?, ?, ?, ?, 'lock-in', ?) ON CONFLICT(player_id, company_id, snapshot_day) DO UPDATE SET profile_json = excluded.profile_json, stock_json = excluded.stock_json, fetched_at = excluded.fetched_at, snapshot_kind = excluded.snapshot_kind WHERE faction_director_snapshots.snapshot_kind IN ('legacy', 'initialization') AND (faction_director_snapshots.faction_id IS NULL OR faction_director_snapshots.faction_id = excluded.faction_id)")
    .bind(playerId, companyId, day, asJson(profile), stock === null || stock === undefined ? null : asJson(stock), fetchedAt, factionId).run()
}
async function persistCompleteFactionRankingSnapshot(db: D1Database, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<boolean> {
  const state = await db.prepare("SELECT checked_at AS checkedAt, pending_count AS pendingCount, invalid_member_count AS invalidMemberCount, complete FROM faction_directory_sync_state WHERE faction_id = ?").bind(factionId).first<{ checkedAt: string; pendingCount: number; invalidMemberCount: number; complete: number }>()
  const sourceFetchedAt = state?.checkedAt ?? ""
  if (!isFactionDirectorySnapshotEligible(state, sourceFetchedAt)) return false
  const sourceMs = Date.parse(sourceFetchedAt)
  if (!Number.isFinite(sourceMs)) return false
  const rows = await db.prepare("SELECT player_id AS playerId, player_name AS playerName, faction_id AS factionId, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, company_rating AS companyRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, checked_at AS memberCheckedAt, is_director AS isDirector FROM faction_member_cache WHERE faction_id = ? AND is_director = 1 AND company_id IS NOT NULL ORDER BY company_type ASC, weekly_income DESC, player_id ASC").bind(factionId).all<FactionDirectorRankingInput>()
  const metadata = { reportingDay: new Date(sourceMs - 18 * 60 * 60 * 1000).toISOString().slice(0, 10), sourceFetchedAt, capturedAt: new Date().toISOString(), source: "complete-faction-directory" }
  const snapshots = buildFactionCompanyRankSnapshots(rows.results ?? [], metadata)
  if (!snapshots.length) return false
  const tuples = snapshots.map((row) => [row.reportingDay, row.factionId, String(row.companyId), row.playerId, row.memberCheckedAt, row.directorName, row.companyName, row.companyType, row.companyTypeId === null ? null : Number(row.companyTypeId), row.factionRank, row.typeRank, row.starRating, row.weeklyIncome, row.dailyIncome, row.sourceFetchedAt, row.capturedAt, row.source])
  await db.prepare("INSERT OR IGNORE INTO faction_company_rank_snapshots (reporting_day, faction_id, company_id, player_id, member_checked_at, director_name, company_name, company_type, company_type_id, faction_rank, type_rank, star_rating, weekly_income, daily_income, source_fetched_at, captured_at, source) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'), json_extract(value, '$[12]'), json_extract(value, '$[13]'), json_extract(value, '$[14]'), json_extract(value, '$[15]'), json_extract(value, '$[16]') FROM json_each(?)").bind(asJson(tuples)).run()
  return true
}

function factionDirectoryFailureCategory(error: unknown): string {
  if (error instanceof TornApiClientError) {
    if (error.status === 429 || [5, 8, 14].includes(error.code ?? -1)) return "rate_limited"
    if (error.status === 401 || error.code === 2) return "invalid_key"
    if (error.status === 403 || [3, 7, 16, 18].includes(error.code ?? -1)) return "permission_denied"
    if (error.status >= 500 || [9, 15, 17].includes(error.code ?? -1)) return "upstream_error"
  }
  const message = error instanceof Error ? error.message : ""
  if (/too many subrequests/i.test(message)) return "worker_subrequest_limit"
  if (/timeout|timed out/i.test(message)) return "timeout"
  return "request_failed"
}

async function syncFactionDirectorDirectory(
  env: WorkerEnv,
  apiKey: string,
  limit = 20,
  forceRefresh = false,
  forceRefreshAll = false,
  deferCompletion = false,
  deferFailureRetry = false,
  targetPlayerIds?: string[],
  factionId = NAUGHTY_SOULS_FACTION_ID,
): Promise<{
  processed: number
  pending: number
  directors: Record<string, unknown>[]
  memberCount: number
  invalidMemberCount: number
  failedMemberCount: number
  complete: boolean
  processedPlayerIds: string[]
  failedPlayerIds: string[]
  retryablePlayerIds: string[]
  failureCategories: Record<string, number>
}> {
  const client = createTornApiClient(env, apiKey, "faction-directory-refresh")
  const memberPayload = await client.getFactionMembers()
  if (!(Array.isArray(memberPayload.members) || isRecord(memberPayload.members))) {
    throw new Error("Torn did not return a valid faction member roster.")
  }
  const rawMembers = Array.isArray(memberPayload.members) ? memberPayload.members : Object.values(memberPayload.members as Record<string, unknown>)
  const db = requireDb(env)
  const cachedRows = await db.prepare("SELECT player_id, checked_at FROM faction_member_cache WHERE faction_id = ?")
    .bind(factionId).all<{ player_id: string; checked_at: string | null }>()
  const checkedAtByPlayer = new Map<string, string | null>()
  for (const row of cachedRows.results ?? []) checkedAtByPlayer.set(row.player_id, row.checked_at)

  const requestedIds = targetPlayerIds ? new Set(targetPlayerIds) : null
  let invalidMemberCount = 0
  const allMembers = rawMembers.flatMap((item) => {
    if (!isRecord(item)) { invalidMemberCount += 1; return [] }
    const id = positiveId(item.id ?? item.user_id)
    if (!id) { invalidMemberCount += 1; return [] }
    return [{ item, id }]
  })
  const rosterIds = new Set(allMembers.map((member) => member.id))
  const members = requestedIds
    ? allMembers.filter((member) => requestedIds.has(member.id))
    : allMembers
  // A member who left the faction between the first pass and targeted retry is
  // no longer eligible for a director lookup, so mark that retry target terminal.
  const processedPlayerIds: string[] = requestedIds
    ? Array.from(requestedIds).filter((id) => !rosterIds.has(id))
    : []
  const checkedAtForPlayer = (id: string): number => {
    const checkedAt = checkedAtByPlayer.get(id)
    const timestamp = checkedAt ? Date.parse(checkedAt) : 0
    return Number.isFinite(timestamp) ? timestamp : 0
  }
  members.sort((left, right) => checkedAtForPlayer(left.id) - checkedAtForPlayer(right.id))

  const now = Date.now()
  const freshnessWindowMs = forceRefresh ? 15 * 60 * 1000 : 12 * 60 * 60 * 1000
  let processed = 0
  let pending = 0
  let failedMemberCount = 0
  const failedPlayerIds: string[] = []
  const retryablePlayerIds: string[] = []
  const failureCategories: Record<string, number> = {}

  for (const { item, id } of members) {
    const name = typeof item.name === "string" ? item.name : `Player #${id}`
    const checked = checkedAtForPlayer(id)
    if (!forceRefreshAll && checked && now - checked < freshnessWindowMs) continue
    if (processed >= limit) { pending += 1; continue }
    processed += 1
    processedPlayerIds.push(id)
    const checkedAt = new Date().toISOString()
    checkedAtByPlayer.set(id, checkedAt)
    try {
      const jobPayload = await client.getUserJobFor(id)
      const job = isRecord(jobPayload.job) ? jobPayload.job : {}
      const position = typeof job.position === "string" ? job.position.trim().toLowerCase() : ""
      const isDirector = position === "director" && Boolean(positiveId(job.id ?? job.company_id))
      if (!isDirector) {
        await db.prepare("INSERT INTO faction_member_cache (player_id, player_name, faction_id, checked_at, is_director, job_json, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, faction_id = excluded.faction_id, checked_at = excluded.checked_at, is_director = 0, company_id = NULL, company_name = NULL, company_type = NULL, company_type_id = NULL, company_rating = NULL, daily_income = NULL, weekly_income = NULL, job_json = excluded.job_json, profile_json = NULL, updated_at = excluded.updated_at")
          .bind(id, name, factionId, checkedAt, asJson(jobPayload), checkedAt).run()
        continue
      }

      const companyId = positiveId(job.id ?? job.company_id)!
      let profile: unknown = null
      try {
        profile = await client.getCompanyProfileById(companyId)
      } catch (error) {
        if (forceRefresh) throw error
        // Routine refreshes may retain job-derived identity when profile access is unavailable.
      }
      const root = companyProfileRoot(profile)
      if (forceRefresh && (typeof root.rating !== "number" || !Number.isFinite(root.rating))) {
        throw new Error("Torn did not provide a current company star rating for a faction director.")
      }
      const type = isRecord(root.type) ? root.type : {}
      const jobTypeId = typeof job.type_id === "number" ? job.type_id : null
      const companyName = typeof root.name === "string" ? root.name : typeof job.name === "string" ? job.name : `Company #${companyId}`
      const companyType = typeof type.name === "string" ? type.name : null
      const companyTypeId = typeof type.id === "number" ? type.id : jobTypeId
      const rating = typeof root.rating === "number" ? root.rating : null
      const income = isRecord(root.income) ? root.income : {}
      const dailyIncome = typeof income.daily === "number" ? income.daily : null
      const weeklyIncome = typeof income.weekly === "number" ? income.weekly : null
      await db.prepare("INSERT INTO faction_member_cache (player_id, player_name, faction_id, checked_at, is_director, company_id, company_name, company_type, company_type_id, company_rating, daily_income, weekly_income, job_json, profile_json, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, faction_id = excluded.faction_id, checked_at = excluded.checked_at, is_director = 1, company_id = excluded.company_id, company_name = excluded.company_name, company_type = excluded.company_type, company_type_id = excluded.company_type_id, company_rating = excluded.company_rating, daily_income = excluded.daily_income, weekly_income = excluded.weekly_income, job_json = excluded.job_json, profile_json = COALESCE(excluded.profile_json, faction_member_cache.profile_json), updated_at = excluded.updated_at")
        .bind(id, name, factionId, checkedAt, companyId, companyName, companyType, companyTypeId, rating, dailyIncome, weeklyIncome, asJson(jobPayload), profile === null ? null : asJson(profile), checkedAt).run()
    } catch (error) {
      failedMemberCount += 1
      failedPlayerIds.push(id)
      const category = factionDirectoryFailureCategory(error)
      failureCategories[category] = (failureCategories[category] ?? 0) + 1
      if (["rate_limited", "upstream_error", "timeout", "worker_subrequest_limit", "request_failed"].includes(category)) {
        retryablePlayerIds.push(id)
      }
      if (deferFailureRetry) {
        // Keep this attempt timestamp so the next roster batch advances; failed
        // IDs are collected and retried explicitly once the first pass completes.
        await db.prepare("INSERT INTO faction_member_cache (player_id, player_name, faction_id, checked_at, is_director, updated_at) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, faction_id = excluded.faction_id, checked_at = excluded.checked_at, updated_at = excluded.updated_at")
          .bind(id, name, factionId, checkedAt, checkedAt).run()
      } else {
        // Keep a failed member eligible for a later refresh without erasing an
        // existing director record (including its previously confirmed company).
        await db.prepare("INSERT INTO faction_member_cache (player_id, player_name, faction_id, checked_at, is_director, updated_at) VALUES (?, ?, ?, NULL, 0, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, faction_id = excluded.faction_id, updated_at = excluded.updated_at")
          .bind(id, name, factionId, checkedAt).run()
      }
    }
  }

  const pendingCount = Math.max(pending + failedMemberCount, 0)
  const memberCount = rawMembers.length - invalidMemberCount
  const complete = !deferCompletion && memberCount > 0 && pendingCount === 0 && invalidMemberCount === 0
  const completedAt = new Date().toISOString()
  if (memberCount > 0 && invalidMemberCount === 0) {
    const currentIds = rawMembers.flatMap((item) => isRecord(item) ? [positiveId(item.id ?? item.user_id)] : [])
      .filter((id): id is string => id !== null)
    await db.prepare("UPDATE faction_member_cache SET is_director = 0, company_id = NULL, company_name = NULL, company_type = NULL, company_type_id = NULL, company_rating = NULL, daily_income = NULL, weekly_income = NULL, profile_json = NULL WHERE faction_id = ? AND player_id NOT IN (SELECT value FROM json_each(?))")
      .bind(factionId, asJson(currentIds)).run()
  }
  await db.prepare("CREATE TABLE IF NOT EXISTS faction_directory_sync_state (faction_id TEXT PRIMARY KEY, checked_at TEXT NOT NULL, member_count INTEGER NOT NULL CHECK (member_count >= 0), processed_count INTEGER NOT NULL CHECK (processed_count >= 0), pending_count INTEGER NOT NULL CHECK (pending_count >= 0), invalid_member_count INTEGER NOT NULL DEFAULT 0 CHECK (invalid_member_count >= 0), complete INTEGER NOT NULL CHECK (complete IN (0, 1)))").run()
  await db.prepare("INSERT INTO faction_directory_sync_state (faction_id, checked_at, member_count, processed_count, pending_count, invalid_member_count, complete) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(faction_id) DO UPDATE SET checked_at = excluded.checked_at, member_count = excluded.member_count, processed_count = excluded.processed_count, pending_count = excluded.pending_count, invalid_member_count = excluded.invalid_member_count, complete = excluded.complete")
    .bind(factionId, completedAt, memberCount, processed, pendingCount, invalidMemberCount, complete ? 1 : 0).run()
  if (!deferCompletion) await persistCompleteFactionRankingSnapshot(db, factionId).catch(() => false)
  const rows = await db.prepare("SELECT player_id AS playerId, player_name AS directorName, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, company_rating AS starRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, updated_at AS fetchedAt FROM faction_member_cache WHERE faction_id = ? AND is_director = 1 ORDER BY company_type ASC, weekly_income DESC").bind(factionId).all()
  return {
    processed, pending: pendingCount, directors: rows.results ?? [], memberCount, invalidMemberCount,
    failedMemberCount, complete, processedPlayerIds, failedPlayerIds, retryablePlayerIds, failureCategories,
  }
}

async function captureWeeklyFactionStarCounts(env: WorkerEnv, capturedAt = new Date().toISOString(), factionId = NAUGHTY_SOULS_FACTION_ID): Promise<void> {
  if (!env.DB) throw new Error("The faction directory database is unavailable.")
  const db = requireDb(env)
  const weekKey = weeklyFactionReportingDay(capturedAt)
  const counts = await db.prepare("SELECT company_rating AS starRating, COUNT(DISTINCT company_id) AS companyCount FROM faction_member_cache WHERE faction_id = ? AND is_director = 1 AND company_id IS NOT NULL AND company_rating IS NOT NULL GROUP BY company_rating ORDER BY company_rating ASC").bind(factionId).all<{ starRating: number; companyCount: number }>()
  const validCounts = (counts.results ?? []).filter((row) =>
    Number.isInteger(row.starRating) && row.starRating >= 0 && Number.isInteger(row.companyCount) && row.companyCount > 0,
  )
  if (!validCounts.length) throw new Error("Weekly faction star counts were not captured because no rated director companies were available.")
  if (!db.batch) throw new Error("D1 batch support is required to publish a complete weekly faction star-count snapshot.")
  const statements = [
    db.prepare("DELETE FROM faction_star_weekly_counts WHERE faction_id = ? AND week_key = ?").bind(factionId, weekKey),
    ...validCounts.map((row) => db.prepare("INSERT INTO faction_star_weekly_counts (faction_id, week_key, star_rating, company_count, captured_at) VALUES (?, ?, ?, ?, ?)")
      .bind(factionId, weekKey, row.starRating, row.companyCount, capturedAt)),
  ]
  await db.batch(statements)
}
async function getWeeklyFactionStarCounts(env: WorkerEnv, factionId = NAUGHTY_SOULS_FACTION_ID): Promise<{ weeklyStarCounts: { starRating: number; companyCount: number }[]; weeklyStarCountsCapturedAt: string }> {
  const db = requireDb(env)
  const latest = await db.prepare("SELECT week_key AS weekKey, MAX(captured_at) AS capturedAt FROM faction_star_weekly_counts WHERE faction_id = ? GROUP BY week_key ORDER BY week_key DESC LIMIT 1").bind(factionId).first<{ weekKey: string; capturedAt: string }>()
  if (!latest) return { weeklyStarCounts: [], weeklyStarCountsCapturedAt: "" }
  const rows = await db.prepare("SELECT star_rating AS starRating, company_count AS companyCount FROM faction_star_weekly_counts WHERE faction_id = ? AND week_key = ? ORDER BY star_rating ASC").bind(factionId, latest.weekKey).all<{ starRating: number; companyCount: number }>()
  return { weeklyStarCounts: rows.results ?? [], weeklyStarCountsCapturedAt: latest.capturedAt }
}

async function getLatestGlobalStarIncomeBufferSnapshot(db: D1Database): Promise<{
  starIncomeBuffers: Array<GlobalStarIncomeBuffer & { sourceStartedAt: string; capturedAt: string }>
  starIncomeBufferSnapshot: { reportingDay: string; scheduledAt: string; sourceStartedAt: string; sourceCompletedAt: string; companyCount: number; benchmarkCompanyCount: number; companyTypeCount: number; capturedAt: string } | null
}> {
  const snapshot = await db.prepare("SELECT reporting_day AS reportingDay, scheduled_at AS scheduledAt, source_started_at AS sourceStartedAt, source_completed_at AS sourceCompletedAt, company_count AS companyCount, benchmark_company_count AS benchmarkCompanyCount, company_type_count AS companyTypeCount, captured_at AS capturedAt FROM global_star_income_buffer_snapshots ORDER BY reporting_day DESC LIMIT 1")
    .first<{ reportingDay: string; scheduledAt: string; sourceStartedAt: string; sourceCompletedAt: string; companyCount: number; benchmarkCompanyCount: number; companyTypeCount: number; capturedAt: string }>()
  if (!snapshot) return { starIncomeBuffers: [], starIncomeBufferSnapshot: null }
  const rows = await db.prepare("SELECT company_type_id AS companyTypeId, company_type AS companyType, star_rating AS starRating, min_weekly_income AS minWeeklyIncome, max_weekly_income AS maxWeeklyIncome, third_lowest_weekly_income AS thirdLowestWeeklyIncome, company_count AS companyCount, source_started_at AS sourceStartedAt, captured_at AS capturedAt FROM global_star_income_buffers WHERE reporting_day = ? ORDER BY company_type_id ASC, star_rating ASC")
    .bind(snapshot.reportingDay).all<GlobalStarIncomeBuffer & { sourceStartedAt: string; capturedAt: string }>()
  return { starIncomeBuffers: rows.results ?? [], starIncomeBufferSnapshot: snapshot }
}

async function refreshFactionDirectoryFromServiceKey(env: WorkerEnv, limit = 35, forceRefresh = false, forceRefreshAll = false): Promise<Awaited<ReturnType<typeof syncFactionDirectorDirectory>>> {
  if (!env.DB) throw new Error("The faction directory database is unavailable.")
  const apiKey = workerServiceTornApiKey(env)
  if (!apiKey) throw new Error("The Worker-owned Torn service API key is unavailable.")
  return syncFactionDirectorDirectory(env, apiKey, limit, forceRefresh, forceRefreshAll)
}

type ScheduledWeeklyFactionDirectoryPayload = {
  factionId: string
  automationRunId: string | null
  scheduledAt: string
  phase: "refresh" | "retry"
  refreshBatches: number
  pending: number
  memberCount: number
  invalidMemberCount: number
  failedPlayerIds: string[]
  retryablePlayerIds: string[]
  retryRemainingIds: string[]
  retryFailedPlayerIds: string[]
  failureCategories: Record<string, number>
}

function mergeFailureCategories(...categories: Array<Record<string, number> | undefined>): Record<string, number> {
  const merged: Record<string, number> = {}
  for (const group of categories) {
    for (const [key, count] of Object.entries(group ?? {})) {
      merged[key] = (merged[key] ?? 0) + Math.max(0, Number(count) || 0)
    }
  }
  return merged
}

function mergePlayerIds(...groups: string[][]): string[] {
  return Array.from(new Set(groups.flat().filter((id) => /^\d+$/.test(id))))
}

async function finishScheduledWeeklyFactionDirectoryRefresh(
  env: WorkerEnv,
  jobId: string | null,
  payload: ScheduledWeeklyFactionDirectoryPayload,
  failureReason?: string,
): Promise<void> {
  const db = requireDb(env)
  const now = new Date().toISOString()
  const failedCount = payload.failedPlayerIds.length
  const categorySummary = Object.entries(payload.failureCategories)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([category, count]) => `${category}=${count}`)
    .join(", ")
  const incomplete = Boolean(failureReason) || payload.invalidMemberCount > 0 || failedCount > 0 || payload.pending > 0
  if (incomplete) {
    const summary = failureReason
      ? `Weekly faction star-count capture skipped: ${failureReason}`
      : `Weekly faction star-count capture skipped: director refresh incomplete (members=${payload.memberCount}, pending=${payload.pending}, invalid=${payload.invalidMemberCount}, failed=${failedCount}${categorySummary ? `, categories=${categorySummary}` : ""}).`
    await db.prepare("UPDATE faction_directory_sync_state SET checked_at = ?, pending_count = ?, invalid_member_count = ?, complete = 0 WHERE faction_id = ?")
      .bind(now, Math.max(payload.pending, failedCount), payload.invalidMemberCount, payload.factionId).run()
    if (jobId) {
      await db.prepare("UPDATE admin_jobs SET status = 'failed', finished_at = ?, result_json = ?, error_message = ? WHERE job_id = ? AND status = 'running'")
        .bind(now, asJson(payload), summary.slice(0, 220), jobId).run()
    }
    if (payload.automationRunId) {
      await db.prepare("UPDATE automation_runs SET status = 'partial', finished_at = ?, error_summary = ? WHERE run_id = ?")
        .bind(now, summary.slice(0, 500), payload.automationRunId).run()
    }
    return
  }

  await db.prepare("UPDATE faction_directory_sync_state SET checked_at = ?, processed_count = member_count, pending_count = 0, invalid_member_count = 0, complete = 1 WHERE faction_id = ?")
    .bind(now, payload.factionId).run()
  await persistCompleteFactionRankingSnapshot(db, payload.factionId).catch(() => false)
  await captureWeeklyFactionStarCounts(env, payload.scheduledAt, payload.factionId)
  if (jobId) {
    await db.prepare("UPDATE admin_jobs SET status = 'completed', finished_at = ?, result_json = ?, error_message = NULL WHERE job_id = ? AND status = 'running'")
      .bind(now, asJson(payload), jobId).run()
  }
  if (payload.automationRunId) {
    const pending = await db.prepare(
      "SELECT COUNT(*) AS count FROM admin_jobs WHERE job_type = 'scheduled-faction-directory' AND status = 'running' AND json_extract(job_payload_json, '$.automationRunId') = ?",
    ).bind(payload.automationRunId).first<{ count: number }>()
    if (Number(pending?.count ?? 0) === 0) {
      await db.prepare("UPDATE automation_runs SET status = CASE WHEN status = 'partial' THEN 'partial' ELSE 'succeeded' END, finished_at = ?, error_summary = CASE WHEN status = 'partial' THEN error_summary ELSE NULL END WHERE run_id = ?")
        .bind(now, payload.automationRunId).run()
    }
  }
}

async function enqueueScheduledWeeklyFactionDirectoryRefresh(
  env: WorkerEnv,
  jobId: string,
  payload: ScheduledWeeklyFactionDirectoryPayload,
): Promise<void> {
  if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background queue is unavailable to continue the scheduled weekly faction-directory refresh.")
  const db = requireDb(env)
  await db.prepare("UPDATE admin_jobs SET job_payload_json = ?, result_json = ?, error_message = NULL WHERE job_id = ? AND status = 'running'")
    .bind(asJson(payload), asJson(payload), jobId).run()
  await env.GLOBAL_RANKINGS_QUEUE.send(
    { kind: FACTION_DIRECTOR_WEEKLY_QUEUE_KIND, jobId },
    { delaySeconds: WEEKLY_FACTION_DIRECTORY_BATCH_DELAY_SECONDS },
  )
}

async function startScheduledWeeklyFactionDirectoryRefresh(
  env: WorkerEnv,
  scheduledAt: string,
  automationRunId: string | null,
  factionId: string,
): Promise<{ queued: boolean; pending: number; processed: number; memberCount: number; failedMemberCount: number }> {
  if (!await isActiveOrganizationFaction(env, factionId)) throw new Error(`Faction ${factionId} is not an active organization faction.`)
  const apiKey = await loadFactionDirectoryApiKey(env, factionId)
  if (!apiKey) throw new Error(`No valid organization Torn credential is configured for faction ${factionId}.`)
  const batch = await syncFactionDirectorDirectory(
    env, apiKey, WEEKLY_FACTION_DIRECTORY_BATCH_SIZE, true, false, true, true, undefined, factionId,
  )
  const payload: ScheduledWeeklyFactionDirectoryPayload = {
    factionId,
    automationRunId,
    scheduledAt,
    phase: "refresh",
    refreshBatches: 1,
    pending: batch.pending,
    memberCount: batch.memberCount,
    invalidMemberCount: batch.invalidMemberCount,
    failedPlayerIds: batch.failedPlayerIds,
    retryablePlayerIds: batch.retryablePlayerIds,
    retryRemainingIds: [],
    retryFailedPlayerIds: [],
    failureCategories: batch.failureCategories,
  }

  if (batch.pending === 0 && batch.failedPlayerIds.length === 0 && batch.invalidMemberCount === 0) {
    await finishScheduledWeeklyFactionDirectoryRefresh(env, null, payload)
    return { queued: false, pending: 0, processed: batch.processed, memberCount: batch.memberCount, failedMemberCount: 0 }
  }

  const db = requireDb(env)
  const jobId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  await db.prepare("INSERT INTO admin_jobs (job_id, job_type, status, requested_by, created_at, job_payload_json, result_json) VALUES (?, 'scheduled-faction-directory', 'running', ?, ?, ?, ?)")
    .bind(jobId, ADMIN_PLAYER_ID, createdAt, asJson(payload), asJson(payload)).run()
  try {
    await enqueueScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
  } catch (error) {
    await finishScheduledWeeklyFactionDirectoryRefresh(
      env, jobId, payload,
      error instanceof Error ? `could not enqueue continuation (${factionDirectoryFailureCategory(error)}).` : "could not enqueue continuation.",
    )
    throw error
  }
  return {
    queued: true,
    pending: batch.pending,
    processed: batch.processed,
    memberCount: batch.memberCount,
    failedMemberCount: batch.failedMemberCount,
  }
}

async function markScheduledWeeklyFactionDirectoryRefreshFailed(env: WorkerEnv, jobId: string, reason: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_type, status, job_payload_json AS jobPayloadJson FROM admin_jobs WHERE job_id = ?")
    .bind(jobId).first<{ job_type: string; status: string; jobPayloadJson: string | null }>()
  if (!job || job.job_type !== "scheduled-faction-directory" || job.status !== "running") return
  const payload = parseStoredJson(job.jobPayloadJson)
  if (!isRecord(payload)) return
  await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload as unknown as ScheduledWeeklyFactionDirectoryPayload, reason)
}

async function continueScheduledWeeklyFactionDirectoryRefresh(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_type, status, job_payload_json AS jobPayloadJson FROM admin_jobs WHERE job_id = ?")
    .bind(jobId).first<{ job_type: string; status: string; jobPayloadJson: string | null }>()
  if (!job || job.job_type !== "scheduled-faction-directory" || job.status !== "running") return
  const rawPayload = parseStoredJson(job.jobPayloadJson)
  if (!isRecord(rawPayload) || typeof rawPayload.scheduledAt !== "string" ||
      (rawPayload.phase !== "refresh" && rawPayload.phase !== "retry")) {
    throw new Error("The scheduled weekly faction-directory job state is invalid.")
  }
  const payload = rawPayload as unknown as ScheduledWeeklyFactionDirectoryPayload
  if (typeof payload.factionId !== "string" || !/^[1-9]\d*$/.test(payload.factionId) ||
      !await isActiveOrganizationFaction(env, payload.factionId)) {
    throw new Error("The scheduled directory continuation faction is no longer active.")
  }
  const apiKey = await loadFactionDirectoryApiKey(env, payload.factionId)
  if (!apiKey) throw new Error(`No valid organization Torn credential is configured for faction ${payload.factionId}.`)

  if (payload.phase === "refresh") {
    const batch = await syncFactionDirectorDirectory(
      env, apiKey, WEEKLY_FACTION_DIRECTORY_BATCH_SIZE, true, false, true, true, undefined, payload.factionId,
    )
    payload.refreshBatches += 1
    payload.pending = batch.pending
    payload.memberCount = batch.memberCount
    payload.invalidMemberCount = batch.invalidMemberCount
    payload.failedPlayerIds = mergePlayerIds(payload.failedPlayerIds, batch.failedPlayerIds)
    payload.retryablePlayerIds = mergePlayerIds(payload.retryablePlayerIds, batch.retryablePlayerIds)
    payload.failureCategories = mergeFailureCategories(payload.failureCategories, batch.failureCategories)

    if (batch.pending > 0) {
      if (payload.refreshBatches >= WEEKLY_FACTION_DIRECTORY_MAX_REFRESH_BATCHES) {
        await finishScheduledWeeklyFactionDirectoryRefresh(
          env, jobId, payload,
          `refresh safety limit reached after ${payload.refreshBatches} batches.`,
        )
        return
      }
      await enqueueScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
      return
    }
    if (payload.invalidMemberCount > 0) {
      await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
      return
    }
    if (payload.retryablePlayerIds.length > 0) {
      payload.phase = "retry"
      payload.retryRemainingIds = payload.retryablePlayerIds.slice()
      payload.retryFailedPlayerIds = []
      await enqueueScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
      return
    }
    if (payload.failedPlayerIds.length > 0) {
      await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
      return
    }
    await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
    return
  }

  const retryChunk = payload.retryRemainingIds.slice(0, WEEKLY_FACTION_DIRECTORY_BATCH_SIZE)
  const batch = await syncFactionDirectorDirectory(
    env, apiKey, WEEKLY_FACTION_DIRECTORY_BATCH_SIZE, true, true, true, false, retryChunk, payload.factionId,
  )
  const attempted = new Set(batch.processedPlayerIds)
  payload.retryRemainingIds = payload.retryRemainingIds.filter((id) => !attempted.has(id))
  payload.retryFailedPlayerIds = mergePlayerIds(payload.retryFailedPlayerIds, batch.failedPlayerIds)
  payload.failureCategories = mergeFailureCategories(payload.failureCategories, batch.failureCategories)
  if (payload.retryRemainingIds.length > 0) {
    await enqueueScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
    return
  }
  if (payload.retryFailedPlayerIds.length > 0) {
    payload.pending = payload.retryFailedPlayerIds.length
    await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
    return
  }
  const permanentFailures = payload.failedPlayerIds.filter((id) => !payload.retryablePlayerIds.includes(id))
  payload.failedPlayerIds = mergePlayerIds(permanentFailures, payload.retryFailedPlayerIds)
  payload.pending = payload.failedPlayerIds.length
  await finishScheduledWeeklyFactionDirectoryRefresh(env, jobId, payload)
}

async function refreshRankingProfiles(env: WorkerEnv, captureHistory = false, snapshotSchedule?: { cron: string; scheduledTime: number }): Promise<{ companiesChecked: number; companiesFailed: number; snapshotsAdded: number; snapshotsSkipped: number; snapshotsRejected: number }> {
  if (!env.DB || !env.KEY_ENCRYPTION_SECRET) return { companiesChecked: 0, companiesFailed: 0, snapshotsAdded: 0, snapshotsSkipped: 0, snapshotsRejected: 0 }
  const db = requireDb(env)
  const perCompany = await db.prepare("SELECT player_id, company_id, ciphertext, iv FROM company_api_keys ORDER BY updated_at ASC").all<{ player_id: string; company_id: string; ciphertext: string; iv: string }>()
  const keys = perCompany.results ?? []
  const keyedPlayers = new Set(keys.map((row) => row.player_id))
  const legacy = await db.prepare("SELECT player_id, ciphertext, iv FROM company_keys ORDER BY updated_at ASC").all<{ player_id: string; ciphertext: string; iv: string }>()
  const work = [...keys, ...(legacy.results ?? []).filter((row) => !keyedPlayers.has(row.player_id)).map((row) => ({ ...row, company_id: "" }))]
  let companiesChecked = 0
  let companiesFailed = 0
  let snapshotsAdded = 0
  let snapshotsSkipped = 0
  let snapshotsRejected = 0
  const isManualSnapshotRecovery = captureHistory && snapshotSchedule?.cron === "manual-snapshot-recovery"
  for (const keyRow of work) {
    try {
      const apiKey = await decryptKey(env, keyRow.ciphertext, keyRow.iv)
      const client = createTornApiClient(env, apiKey, "scheduled-company-snapshot", keyRow.player_id)
      const { profile, employees: employeePayload, stock, timestamp: sourceTimestamp } = await client.getCompanySelections()
      const companyId = companyIdFromPayload(profile)
      if (!companyId || (keyRow.company_id && String(companyId) !== keyRow.company_id)) continue
      const root = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : isRecord(profile) ? profile : {}
      const type = isRecord(root.type) ? root.type : {}
      const existing = await db.prepare("SELECT employees_json FROM companies WHERE player_id = ? AND company_id = ?").bind(keyRow.player_id, String(companyId)).first<{ employees_json: string }>()
      const employees = employeePayload === null ? existing?.employees_json ?? "{}" : asJson(employeePayload)
      const now = new Date().toISOString()
      const sourceSnapshotAt = captureHistory ? officialSnapshotSourceTime(sourceTimestamp, snapshotSchedule) : null
      const manualRecoverySnapshotAt = isManualSnapshotRecovery
        ? manualRecoverySnapshotSourceTime(sourceTimestamp, snapshotSchedule!.scheduledTime, Date.now())
        : null
      await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at").bind(keyRow.player_id, String(companyId), String(root.name ?? `Company #${companyId}`), typeof type.name === "string" ? type.name : null, asJson(profile), employees, now).run()
      if (sourceSnapshotAt) {
        const fetchedAt = sourceSnapshotAt.toISOString()
        await db.prepare("INSERT INTO company_snapshots (player_id, company_id, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?)").bind(keyRow.player_id, String(companyId), asJson(profile), employees, fetchedAt).run()
      } else if (manualRecoverySnapshotAt) {
        // Manual recovery records the real Torn source time within today's reporting day.
        // One row per company/day makes queue retries idempotent.
        const fetchedAt = manualRecoverySnapshotAt.toISOString()
        const snapshotDay = new Date(manualRecoverySnapshotAt.getTime() - 18 * 60 * 60 * 1000).toISOString().slice(0, 10)
        const existingSnapshot = await db.prepare("SELECT snapshot_id FROM company_snapshots WHERE player_id = ? AND company_id = ? AND date(fetched_at, '-18 hours') = ? LIMIT 1")
          .bind(keyRow.player_id, String(companyId), snapshotDay).first<{ snapshot_id: number }>()
        if (!existingSnapshot) {
          await db.prepare("INSERT INTO company_snapshots (player_id, company_id, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?)")
            .bind(keyRow.player_id, String(companyId), asJson(profile), employees, fetchedAt).run()
          snapshotsAdded += 1
        } else {
          snapshotsSkipped += 1
        }
      } else if (isManualSnapshotRecovery) {
        snapshotsRejected += 1
      }
      await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at").bind(keyRow.player_id, String(companyId), asJson(stock), now).run()
      if (sourceSnapshotAt) {
        const fetchedAt = sourceSnapshotAt.toISOString()
        await db.prepare("INSERT INTO company_financial_snapshots (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?)").bind(keyRow.player_id, String(companyId), asJson(stock), fetchedAt).run()
        await persistFactionDirectorSnapshot(env, profile, stock, {
          kind: "lock-in",
          sourceTimestamp,
          schedule: snapshotSchedule,
        })
      } else if (manualRecoverySnapshotAt) {
        const fetchedAt = manualRecoverySnapshotAt.toISOString()
        const snapshotDay = new Date(manualRecoverySnapshotAt.getTime() - 18 * 60 * 60 * 1000).toISOString().slice(0, 10)
        const existingFinancialSnapshot = await db.prepare("SELECT snapshot_id FROM company_financial_snapshots WHERE player_id = ? AND company_id = ? AND date(fetched_at, '-18 hours') = ? LIMIT 1")
          .bind(keyRow.player_id, String(companyId), snapshotDay).first<{ snapshot_id: number }>()
        if (!existingFinancialSnapshot) {
          await db.prepare("INSERT INTO company_financial_snapshots (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?)")
            .bind(keyRow.player_id, String(companyId), asJson(stock), fetchedAt).run()
        }
        // Refresh live director fields, but do not classify this catch-up as an official lock-in.
        await persistFactionDirectorSnapshot(env, profile, stock, {
          kind: "lock-in",
          sourceTimestamp,
          schedule: snapshotSchedule,
        })
      }
      companiesChecked += 1
      await evaluateAutomationForCompany(env, keyRow.player_id, String(companyId)).catch(() => undefined)
    } catch (error) {
      companiesFailed += 1
      await emitRefreshFailureAlerts(env, keyRow.player_id, keyRow.company_id || null, error).catch(() => undefined)
      /* One stale key or Torn API error must not stop the remaining companies. */
    }
  }
  return { companiesChecked, companiesFailed, snapshotsAdded, snapshotsSkipped, snapshotsRejected }
}

async function runManualSnapshotRecovery(env: WorkerEnv, runId: string, reportingDay: string): Promise<void> {
  if (!env.DB || !env.KEY_ENCRYPTION_SECRET) throw new Error("Persistent storage or company-key decryption is not configured.")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportingDay)) throw new Error("A valid reporting day is required.")
  const startedAtMs = Date.now()
  const currentReportingDay = new Date(startedAtMs - 18 * 60 * 60 * 1000).toISOString().slice(0, 10)
  if (reportingDay !== currentReportingDay) throw new Error("Manual snapshot recovery is restricted to the current 18:00 UTC reporting day.")
  const db = requireDb(env)
  await ensureAutomationSchema(env)
  const previous = await db.prepare("SELECT status FROM automation_runs WHERE run_id = ?").bind(runId).first<{ status: string }>()
  if (previous?.status === "succeeded") return
  const startedAt = new Date(startedAtMs).toISOString()
  if (previous) {
    await db.prepare("UPDATE automation_runs SET trigger_name = ?, status = 'running', started_at = ?, finished_at = NULL, companies_checked = 0, companies_failed = 0, alerts_created = 0, error_summary = NULL WHERE run_id = ?")
      .bind("manual-snapshot-recovery", startedAt, runId).run()
  } else {
    await db.prepare("INSERT INTO automation_runs (run_id, trigger_name, status, started_at) VALUES (?, 'manual-snapshot-recovery', 'running', ?)")
      .bind(runId, startedAt).run()
  }

  const result = await refreshRankingProfiles(env, true, { cron: "manual-snapshot-recovery", scheduledTime: startedAtMs })
  const finishedAt = new Date().toISOString()
  const totalSavedOrAlreadyPresent = result.snapshotsAdded + result.snapshotsSkipped
  const status = totalSavedOrAlreadyPresent === 0 ? "failed"
    : result.companiesFailed > 0 || result.snapshotsRejected > 0 ? "partial" : "succeeded"
  const summary = ("Manual catch-up used actual Torn source timestamps. Snapshots added: " + result.snapshotsAdded
    + "; already present: " + result.snapshotsSkipped
    + "; source timestamps rejected: " + result.snapshotsRejected
    + "; company refreshes checked: " + result.companiesChecked
    + "; company refreshes failed: " + result.companiesFailed + ".").slice(0, 500)
  await db.prepare("UPDATE automation_runs SET status = ?, finished_at = ?, companies_checked = ?, companies_failed = ?, alerts_created = 0, error_summary = ? WHERE run_id = ?")
    .bind(status, finishedAt, result.companiesChecked, result.companiesFailed, summary, runId).run()
  if (status === "failed") throw new Error(summary)
}

async function markManualSnapshotRecoveryFailed(env: WorkerEnv, runId: string, error: string): Promise<void> {
  if (!env.DB) return
  try { await ensureAutomationSchema(env) } catch { return }
  await requireDb(env).prepare("UPDATE automation_runs SET status = 'failed', finished_at = ?, error_summary = ? WHERE run_id = ? AND status = 'running'")
    .bind(new Date().toISOString(), error.slice(0, 500), runId).run().catch(() => undefined)
}

type AdminAuditOutcome = "succeeded" | "failed" | "denied" | "pending"
type AdminJobStatus = "queued" | "running" | "completed" | "failed"

async function writeAdminAudit(env: WorkerEnv, actor: Session, action: string, targetType: string | null, targetId: string | null, outcome: AdminAuditOutcome, summary: string, details: Record<string, unknown> = {}): Promise<void> {
  try {
    await requireDb(env).prepare("INSERT INTO admin_audit_log (actor_player_id, actor_player_name, action, target_type, target_id, outcome, summary, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(actor.player_id, actor.player_name, action, targetType, targetId, outcome, summary.slice(0, 240), asJson(details), new Date().toISOString()).run()
  } catch { /* An audit write must not expose internals or roll back an otherwise completed maintenance action. */ }
}

function parseStoredJson(value: unknown): unknown {
  try { return JSON.parse(String(value)) as unknown } catch { return null }
}

type AlertRuleType = "income_drop" | "stale_data" | "refresh_failure" | "income_increase" | "rating_drop" | "roster_change"
type AlertRuleRow = { rule_id: string; owner_player_id: string; company_id: string | null; rule_type: AlertRuleType; enabled: number; threshold_percent: number; cooldown_hours: number; stale_after_hours: number; last_triggered_at: string | null; last_evaluated_at: string | null; created_at: string; updated_at: string }
type AlertEventInput = { severity: "info" | "warning" | "critical"; title: string; message: string; companyId?: string | null; previousValue?: number | null; currentValue?: number | null; changePercent?: number | null; sourceSnapshotAt?: string | null; dedupeSuffix: string }

const automationSchemaInitializations = new WeakMap<D1Database, Promise<void>>()

async function ensureAutomationSchema(env: WorkerEnv): Promise<void> {
  const db = requireDb(env)
  const existing = automationSchemaInitializations.get(db)
  if (existing) return existing

  // Share one bootstrap promise across concurrent requests in this Worker isolate.
  // If initialization fails, discard the rejected promise so a later request can retry.
  const initialization = createAutomationSchema(db)
  automationSchemaInitializations.set(db, initialization)
  try {
    await initialization
  } catch (error) {
    if (automationSchemaInitializations.get(db) === initialization) {
      automationSchemaInitializations.delete(db)
    }
    throw error
  }
}

async function createAutomationSchema(db: D1Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS alert_rules (
    rule_id TEXT PRIMARY KEY,
    owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
    company_id TEXT,
    rule_type TEXT NOT NULL CHECK (rule_type IN ('income_drop', 'stale_data', 'refresh_failure', 'income_increase', 'rating_drop', 'roster_change')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    threshold_percent REAL NOT NULL DEFAULT 15,
    cooldown_hours INTEGER NOT NULL DEFAULT 24,
    stale_after_hours INTEGER NOT NULL DEFAULT 30,
    last_triggered_at TEXT,
    last_evaluated_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS alert_events (
    event_id TEXT PRIMARY KEY,
    owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL REFERENCES alert_rules(rule_id) ON DELETE CASCADE,
    company_id TEXT,
    rule_type TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    previous_value REAL,
    current_value REAL,
    change_percent REAL,
    source_snapshot_at TEXT,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'acknowledged')),
    dedupe_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    acknowledged_at TEXT
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS automation_runs (
    run_id TEXT PRIMARY KEY,
    trigger_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    companies_checked INTEGER NOT NULL DEFAULT 0,
    companies_failed INTEGER NOT NULL DEFAULT 0,
    alerts_created INTEGER NOT NULL DEFAULT 0,
    error_summary TEXT
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS automation_preferences (
    owner_player_id TEXT PRIMARY KEY REFERENCES players(player_id) ON DELETE CASCADE,
    browser_notifications_enabled INTEGER NOT NULL DEFAULT 0 CHECK (browser_notifications_enabled IN (0, 1)),
    quiet_hours_enabled INTEGER NOT NULL DEFAULT 0 CHECK (quiet_hours_enabled IN (0, 1)),
    quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
    quiet_hours_end TEXT NOT NULL DEFAULT '08:00',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    minimum_severity TEXT NOT NULL DEFAULT 'info' CHECK (minimum_severity IN ('info', 'warning', 'critical')),
    digest_mode TEXT NOT NULL DEFAULT 'instant' CHECK (digest_mode IN ('instant', 'daily', 'both', 'off')),
    updated_at TEXT NOT NULL
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS automation_webhooks (
    owner_player_id TEXT PRIMARY KEY REFERENCES players(player_id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_delivered_at TEXT,
    last_error TEXT
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS discord_account_links (
    owner_player_id TEXT PRIMARY KEY REFERENCES players(player_id) ON DELETE CASCADE,
    discord_user_id TEXT NOT NULL UNIQUE,
    alerts_enabled INTEGER NOT NULL DEFAULT 0 CHECK (alerts_enabled IN (0, 1)),
    linked_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS discord_link_codes (
    code TEXT PRIMARY KEY,
    owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`).run()
  await db.prepare(`CREATE TABLE IF NOT EXISTS automation_delivery_log (
    delivery_id TEXT PRIMARY KEY,
    owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES alert_events(event_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('delivered', 'failed')),
    status_code INTEGER,
    detail TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT
  )`).run()
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_automation_delivery_owner_created ON automation_delivery_log(owner_player_id, created_at DESC)").run()
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_alert_rules_owner_enabled ON alert_rules(owner_player_id, enabled, rule_type)").run()
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_alert_events_owner_status_created ON alert_events(owner_player_id, status, created_at)").run()
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_automation_runs_started ON automation_runs(started_at DESC)").run()
}

function dailyIncomeFromProfile(payload: unknown): number | null {
  const root = companyProfileRoot(payload)
  const income = isRecord(root.income) ? root.income : null
  const value = income?.daily
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function ratingFromProfile(payload: unknown): number | null {
  const root = companyProfileRoot(payload)
  const value = root.rating ?? (isRecord(root.company) ? root.company.rating : undefined)
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function employeesFromPayload(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord)
  if (!isRecord(payload)) return []
  const nested = Array.isArray(payload.employees) ? payload.employees : isRecord(payload.employees) && Array.isArray(payload.employees.employees) ? payload.employees.employees : null
  return nested ? nested.filter(isRecord) : []
}

function rosterCount(payload: unknown): number {
  const listed = employeesFromPayload(payload).length
  if (listed > 0) return listed
  if (isRecord(payload) && payload.reconstructed === true) {
    const reconstructedCount = numericField(payload.employee_count)
    if (reconstructedCount !== null && reconstructedCount >= 0 && Number.isInteger(reconstructedCount)) return reconstructedCount
  }
  return listed
}

function numericField(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

type WebhookAlert = { eventId: string; ruleId: string; ruleType: string; severity: "info" | "warning" | "critical"; title: string; message: string; companyId?: string | null; createdAt: string }

function severityRank(value: unknown): number { return value === "critical" ? 3 : value === "warning" ? 2 : 1 }

function isWithinQuietHours(preferences: { quietHoursEnabled?: number; quietHoursStart?: string; quietHoursEnd?: string; timezone?: string } | null, at = new Date()): boolean {
  if (!preferences?.quietHoursEnabled) return false
  const timezone = typeof preferences.timezone === "string" && preferences.timezone ? preferences.timezone : "UTC"
  let parts: Record<string, string> = {}
  try { parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((part) => [part.type, part.value])) }
  catch { return false }
  const now = Number(parts.hour) * 60 + Number(parts.minute)
  const parse = (value: unknown, fallback: string) => { const match = /^(\d{2}):(\d{2})$/.exec(typeof value === "string" ? value : fallback); return match ? Number(match[1]) * 60 + Number(match[2]) : Number(fallback.slice(0, 2)) * 60 + Number(fallback.slice(3)) }
  const start = parse(preferences.quietHoursStart, "22:00"), end = parse(preferences.quietHoursEnd, "08:00")
  return start === end ? true : start < end ? now >= start && now < end : now >= start || now < end
}

function buildWebhookPayload(endpoint: string, payload: Record<string, unknown>): Record<string, unknown> {
  let url: URL
  try { url = new URL(endpoint) } catch { return payload }
  if (!((url.hostname === "discord.com" || url.hostname === "discordapp.com") && url.pathname.startsWith("/api/webhooks/"))) return payload
  const event = String(payload.event || "automation.alert")
  if (event === "automation.test") return { content: "✅ Naughty Company Dashboard webhook test succeeded. Discord is connected and ready for alerts and summaries.", allowed_mentions: { parse: [] } }
  const alert = isRecord(payload.alert) ? payload.alert as unknown as WebhookAlert : null
  const digest = isRecord(payload.digest) ? payload.digest : null
  const alerts = digest && Array.isArray(digest.alerts) ? digest.alerts.filter(isRecord) as unknown as WebhookAlert[] : []
  const toEmbed = (item: WebhookAlert) => ({ title: String(item.title || "Dashboard alert").slice(0, 256), description: String(item.message || "An automation event was detected.").slice(0, 4096), color: item.severity === "critical" ? 0xD92D20 : item.severity === "warning" ? 0xF79009 : 0x1570EF, fields: [{ name: "Severity", value: String(item.severity || "info").toUpperCase().slice(0, 1024), inline: true }, { name: "Rule", value: String(item.ruleType || "automation").replace(/_/g, " ").slice(0, 1024), inline: true }, ...(item.companyId ? [{ name: "Company ID", value: String(item.companyId).slice(0, 1024), inline: true }] : [])], ...(item.createdAt ? { timestamp: item.createdAt } : {}), footer: { text: "Naughty Company Dashboard" } })
  if (event === "automation.daily_digest") return { content: `📊 **Naughty Company Dashboard daily summary** · ${Number(digest?.eventCount || alerts.length)} alert(s)`, embeds: alerts.slice(0, 10).map(toEmbed), allowed_mentions: { parse: [] } }
  if (alert) return { content: "🔔 **Naughty Company Dashboard alert**", embeds: [toEmbed(alert)], allowed_mentions: { parse: [] } }
  return { content: "Naughty Company Dashboard notification", allowed_mentions: { parse: [] } }
}

async function sendWebhookTest(env: WorkerEnv, ownerPlayerId: string, kind: "connection" | "alert" | "summary" = "connection"): Promise<{ delivered: boolean; statusCode?: number; detail: string }> {
  const db = requireDb(env)
  try {
    const hook = await db.prepare("SELECT ciphertext, iv FROM automation_webhooks WHERE owner_player_id = ? AND enabled = 1").bind(ownerPlayerId).first<{ ciphertext: string; iv: string }>()
    if (!hook) return { delivered: false, detail: "Save a webhook URL before sending a test message." }
    const endpoint = await decryptKey(env, hook.ciphertext, hook.iv)
    if (isDiscordChannelWebhook(endpoint)) return { delivered: false, detail: "Discord channel webhooks are disabled for privacy. Link the Discord bot to receive private direct messages." }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    let statusCode: number | undefined
    let detail = ""
    try {
      const now = new Date().toISOString()
      const sampleAlert: WebhookAlert = { eventId: "test-alert", ruleId: "test-rule", ruleType: "income_drop", severity: "warning", title: "Sample automation alert", message: "This is a sample alert to verify that Naughty Company Dashboard alert formatting is reaching Discord correctly. No real alert was created.", companyId: "sample-company", createdAt: now }
      const source = { source: "Naughty Company Dashboard", event: kind === "alert" ? "automation.alert" : kind === "summary" ? "automation.daily_digest" : "automation.test" }
      const eventPayload = kind === "alert" ? { ...source, alert: sampleAlert } : kind === "summary" ? { ...source, digest: { generatedAt: now, eventCount: 2, alerts: [sampleAlert, { ...sampleAlert, eventId: "test-alert-2", severity: "critical", title: "Sample critical alert", message: "Second sample item included to preview how a daily summary groups multiple alerts." }] } } : source
      const payload = buildWebhookPayload(endpoint, eventPayload)
      const response = await fetch(endpoint, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", "user-agent": "Naughty-Company-Dashboard/1.0" }, body: JSON.stringify(payload), signal: controller.signal })
      statusCode = response.status
      const label = kind === "alert" ? "Sample alert" : kind === "summary" ? "Sample daily summary" : "Connection test"
      detail = response.ok ? `${label} delivered. Check your Discord channel.` : `Webhook endpoint returned HTTP ${response.status}.`
    } catch (error) { detail = error instanceof Error && error.name === "AbortError" ? "Webhook test timed out after 5 seconds." : "Webhook test failed. Check the saved endpoint and try again." }
    finally { clearTimeout(timeout) }
    const delivered = statusCode !== undefined && statusCode >= 200 && statusCode < 300
    const now = new Date().toISOString()
    await db.prepare("UPDATE automation_webhooks SET last_delivered_at = CASE WHEN ? = 1 THEN ? ELSE last_delivered_at END, last_error = ?, updated_at = ? WHERE owner_player_id = ?").bind(Number(delivered), now, delivered ? null : detail, now, ownerPlayerId).run()
    return { delivered, statusCode, detail }
  } catch { return { delivered: false, detail: "Webhook test could not be completed. Check the Worker encryption settings and saved endpoint." } }
}

async function deliverAutomationWebhook(env: WorkerEnv, ownerPlayerId: string, alert: WebhookAlert, options: { ignoreDigestMode?: boolean; ignoreQuietHours?: boolean } = {}): Promise<{ attempted: boolean; delivered: boolean; statusCode?: number; detail?: string }> {
  const db = requireDb(env)
  try {
    const [hook, preferences] = await Promise.all([
      db.prepare("SELECT ciphertext, iv FROM automation_webhooks WHERE owner_player_id = ? AND enabled = 1").bind(ownerPlayerId).first<{ ciphertext: string; iv: string }>(),
      db.prepare("SELECT minimum_severity AS minimumSeverity, digest_mode AS digestMode, quiet_hours_enabled AS quietHoursEnabled, quiet_hours_start AS quietHoursStart, quiet_hours_end AS quietHoursEnd, timezone FROM automation_preferences WHERE owner_player_id = ?").bind(ownerPlayerId).first<{ minimumSeverity: string; digestMode: string; quietHoursEnabled: number; quietHoursStart: string; quietHoursEnd: string; timezone: string }>(),
    ])
    if (!hook) return { attempted: false, delivered: false, detail: "No webhook is configured." }
    if (preferences?.minimumSeverity && severityRank(alert.severity) < severityRank(preferences.minimumSeverity)) return { attempted: false, delivered: false, detail: "Alert is below the configured minimum severity." }
    if (!options.ignoreDigestMode && preferences?.digestMode !== undefined && !["instant", "both"].includes(preferences.digestMode)) return { attempted: false, delivered: false, detail: preferences.digestMode === "off" ? "Webhook delivery is disabled by notification preferences." : "Alert is queued for daily digest delivery." }
    if (!options.ignoreQuietHours && isWithinQuietHours(preferences)) return { attempted: false, delivered: false, detail: "Alert is within configured quiet hours." }
    const endpoint = await decryptKey(env, hook.ciphertext, hook.iv)
    if (isDiscordChannelWebhook(endpoint)) return { attempted: true, delivered: false, detail: "Discord channel webhooks are disabled for privacy. Link the Discord bot to receive private direct messages." }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    let statusCode: number | undefined
    let detail = ""
    try {
      const response = await fetch(endpoint, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", "user-agent": "Naughty-Company-Dashboard/1.0" }, body: JSON.stringify(buildWebhookPayload(endpoint, { source: "Naughty Company Dashboard", event: "automation.alert", alert })), signal: controller.signal })
      statusCode = response.status
      if (!response.ok) detail = `Webhook endpoint returned HTTP ${response.status}.`
      else detail = "Webhook delivered successfully."
    } catch (error) { detail = error instanceof Error && error.name === "AbortError" ? "Webhook request timed out after 5 seconds." : "Webhook request failed. Check the endpoint and try again." }
    finally { clearTimeout(timeout) }
    const now = new Date().toISOString(), delivered = statusCode !== undefined && statusCode >= 200 && statusCode < 300
    await db.prepare("INSERT INTO automation_delivery_log (delivery_id, owner_player_id, event_id, status, status_code, detail, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), ownerPlayerId, alert.eventId, delivered ? "delivered" : "failed", statusCode ?? null, detail, now, delivered ? now : null).run()
    await db.prepare("UPDATE automation_webhooks SET last_delivered_at = CASE WHEN ? = 1 THEN ? ELSE last_delivered_at END, last_error = ?, updated_at = ? WHERE owner_player_id = ?").bind(Number(delivered), now, delivered ? null : detail, now, ownerPlayerId).run()
    return { attempted: true, delivered, statusCode, detail }
  } catch {
    const failedAt = new Date().toISOString()
    const detail = "Webhook delivery could not be completed. Check the configured endpoint and encryption settings."
    // Record failures that occur before the HTTP request, such as key decryption errors.
    // Best-effort logging must never mask the original delivery result.
    try {
      await db.prepare("INSERT INTO automation_delivery_log (delivery_id, owner_player_id, event_id, status, status_code, detail, created_at, delivered_at) VALUES (?, ?, ?, 'failed', NULL, ?, ?, NULL)")
        .bind(crypto.randomUUID(), ownerPlayerId, alert.eventId, detail, failedAt).run()
    } catch { /* The database itself may be unavailable. */ }
    try {
      await db.prepare("UPDATE automation_webhooks SET last_error = ?, updated_at = ? WHERE owner_player_id = ?")
        .bind(detail, failedAt, ownerPlayerId).run()
    } catch { /* Keep the caller resilient if status persistence is unavailable. */ }
    return { attempted: true, delivered: false, detail }
  }
}

async function deliverAutomationDigest(env: WorkerEnv, ownerPlayerId: string, alerts: WebhookAlert[]): Promise<boolean> {
  const db = requireDb(env)
  if (!alerts.length) return false
  try {
    const [hook, preferences] = await Promise.all([
      db.prepare("SELECT ciphertext, iv FROM automation_webhooks WHERE owner_player_id = ? AND enabled = 1").bind(ownerPlayerId).first<{ ciphertext: string; iv: string }>(),
      db.prepare("SELECT minimum_severity AS minimumSeverity FROM automation_preferences WHERE owner_player_id = ?").bind(ownerPlayerId).first<{ minimumSeverity: string }>(),
    ])
    if (!hook) return false
    const minimumRank = severityRank(preferences?.minimumSeverity ?? "info")
    const eligible = alerts.filter((alert) => severityRank(alert.severity) >= minimumRank)
    if (!eligible.length) return false
    const endpoint = await decryptKey(env, hook.ciphertext, hook.iv)
    let anyDelivered = false
    let anyFailed = false
    let lastFailure = ""
    const batchCount = Math.ceil(eligible.length / 10)
    for (let offset = 0; offset < eligible.length; offset += 10) {
      const batch = eligible.slice(offset, offset + 10)
      const now = new Date().toISOString()
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 5000)
      let statusCode: number | undefined
      let detail = ""
      try {
        const response = await fetch(endpoint, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", "user-agent": "Naughty-Company-Dashboard/1.0" }, body: JSON.stringify(buildWebhookPayload(endpoint, { source: "Naughty Company Dashboard", event: "automation.daily_digest", digest: { generatedAt: now, eventCount: batch.length, alerts: batch } })), signal: controller.signal })
        statusCode = response.status
        detail = response.ok ? `Daily digest batch ${Math.floor(offset / 10) + 1}/${batchCount} delivered with ${batch.length} alerts.` : `Webhook endpoint returned HTTP ${response.status} for daily digest batch ${Math.floor(offset / 10) + 1}/${batchCount}.`
      } catch (error) { detail = error instanceof Error && error.name === "AbortError" ? "Daily digest request timed out after 5 seconds." : "Daily digest request failed. Check the endpoint and try again." }
      finally { clearTimeout(timeout) }
      const delivered = statusCode !== undefined && statusCode >= 200 && statusCode < 300
      anyDelivered ||= delivered
      anyFailed ||= !delivered
      if (!delivered) lastFailure = detail
      for (const alert of batch) {
        await db.prepare("INSERT INTO automation_delivery_log (delivery_id, owner_player_id, event_id, status, status_code, detail, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), ownerPlayerId, alert.eventId, delivered ? "delivered" : "failed", statusCode ?? null, detail, now, delivered ? now : null).run()
      }
    }
    const finishedAt = new Date().toISOString()
    await db.prepare("UPDATE automation_webhooks SET last_delivered_at = CASE WHEN ? = 1 THEN ? ELSE last_delivered_at END, last_error = ?, updated_at = ? WHERE owner_player_id = ?").bind(Number(anyDelivered), finishedAt, anyFailed ? lastFailure : null, finishedAt, ownerPlayerId).run()
    return anyFailed
  } catch {
    // Keep failures visible even when decrypting the webhook or recording individual deliveries fails.
    // Avoid surfacing raw exception text because it may contain provider-specific endpoint details.
    try {
      const failedAt = new Date().toISOString()
      await db.prepare("UPDATE automation_webhooks SET last_error = ?, updated_at = ? WHERE owner_player_id = ?")
        .bind("Daily digest could not be completed. Check the configured endpoint and encryption settings.", failedAt, ownerPlayerId).run()
    } catch { /* The database itself may be unavailable; the next scheduled pass can retry. */ }
    return true
  }
}

async function deliverDailyAutomationDigests(env: WorkerEnv, now = new Date()): Promise<number> {
  const db = requireDb(env)
  const cutoff = new Date(now.getTime() - DAY * 1000).toISOString()
  const owners = await db.prepare("SELECT owner_player_id AS ownerPlayerId, timezone, quiet_hours_enabled AS quietHoursEnabled, quiet_hours_start AS quietHoursStart, quiet_hours_end AS quietHoursEnd, minimum_severity AS minimumSeverity FROM automation_preferences WHERE digest_mode IN ('daily', 'both')").all<{ ownerPlayerId: string; timezone: string; quietHoursEnabled: number; quietHoursStart: string; quietHoursEnd: string; minimumSeverity: string }>()
  let failedOwners = 0
  for (const owner of owners.results ?? []) {
    if (isWithinQuietHours(owner, now)) continue
    try {
      const minimumRank = severityRank(owner.minimumSeverity)
      const events = await db.prepare("SELECT e.event_id AS eventId, e.rule_id AS ruleId, e.rule_type AS ruleType, e.severity, e.title, e.message, e.company_id AS companyId, e.created_at AS createdAt FROM alert_events e WHERE e.owner_player_id = ? AND e.created_at <= ? AND CASE e.severity WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END >= ? AND NOT EXISTS (SELECT 1 FROM automation_delivery_log d WHERE d.owner_player_id = e.owner_player_id AND d.event_id = e.event_id AND d.status = 'delivered' AND d.detail LIKE 'Daily digest%') ORDER BY e.created_at ASC LIMIT 50").bind(owner.ownerPlayerId, cutoff, minimumRank).all<WebhookAlert>()
      if (await deliverAutomationDigest(env, owner.ownerPlayerId, events.results ?? [])) failedOwners += 1
    } catch { failedOwners += 1 }
  }
  return failedOwners
}

function isDiscordChannelWebhook(value: string): boolean {
  try { const url = new URL(value); return /(^|\.)discord(?:app)?\.com$/i.test(url.hostname) && url.pathname.startsWith("/api/webhooks/") } catch { return false }
}
function validateWebhookUrl(value: unknown): string | null { const url = normalizeWebhookUrl(value); return url && !isDiscordChannelWebhook(url) ? url : null }

async function createAlertEvent(env: WorkerEnv, rule: AlertRuleRow, input: AlertEventInput): Promise<boolean> {
  const db = requireDb(env)
  const now = new Date().toISOString()
  const lastTriggered = rule.last_triggered_at ? Date.parse(rule.last_triggered_at) : Number.NaN
  const cooldownHours = normalizeCooldownHours(rule.cooldown_hours)
  if (Number.isFinite(lastTriggered) && Date.now() - lastTriggered < cooldownHours * 3600000) return false
  const dedupeKey = `${rule.rule_id}:${input.dedupeSuffix}`
  const eventId = crypto.randomUUID()
  const companyId = input.companyId ?? rule.company_id
  const result = await db.prepare("INSERT OR IGNORE INTO alert_events (event_id, owner_player_id, rule_id, company_id, rule_type, severity, title, message, previous_value, current_value, change_percent, source_snapshot_at, status, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?)")
    .bind(eventId, rule.owner_player_id, rule.rule_id, companyId, rule.rule_type, input.severity, input.title.slice(0, 120), input.message.slice(0, 500), input.previousValue ?? null, input.currentValue ?? null, input.changePercent ?? null, input.sourceSnapshotAt ?? null, dedupeKey, now).run()
  const inserted = (result.meta?.changes ?? 0) > 0
  if (inserted) {
    await db.prepare("UPDATE alert_rules SET last_triggered_at = ?, updated_at = ? WHERE rule_id = ? AND owner_player_id = ?").bind(now, now, rule.rule_id, rule.owner_player_id).run()
    await deliverAutomationWebhook(env, rule.owner_player_id, { eventId, ruleId: rule.rule_id, ruleType: rule.rule_type, severity: input.severity, title: input.title.slice(0, 120), message: input.message.slice(0, 500), companyId, createdAt: now }).catch(() => undefined)
  }
  return inserted
}

async function evaluateAutomationForCompany(env: WorkerEnv, playerId: string, companyId: string): Promise<void> {
  await ensureAutomationSchema(env)
  const db = requireDb(env)
  const ruleResult = await db.prepare("SELECT * FROM alert_rules WHERE owner_player_id = ? AND enabled = 1 AND (company_id IS NULL OR company_id = ?)").bind(playerId, companyId).all<AlertRuleRow>()
  const rules = ruleResult.results ?? []
  if (!rules.length) return
  const snapshots = await db.prepare("SELECT profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM company_snapshots WHERE player_id = ? AND company_id = ? ORDER BY fetched_at DESC, snapshot_id DESC LIMIT 2").bind(playerId, companyId).all<{ profileJson: string; employeesJson: string; fetchedAt: string }>()
  const rows = snapshots.results ?? []
  const current = rows[0]
  const previous = rows[1]
  const currentIncome = current ? dailyIncomeFromProfile(parseStoredJson(current.profileJson)) : null
  const previousIncome = previous ? dailyIncomeFromProfile(parseStoredJson(previous.profileJson)) : null
  const now = new Date().toISOString()
  for (const rule of rules) {
    try {
      if (rule.rule_type === "income_drop" && current && previous) {
        const drop = evaluateIncomeDrop(previousIncome, currentIncome, rule.threshold_percent)
        if (drop) await createAlertEvent(env, rule, {
          severity: "warning", title: "Daily income dropped",
          message: `Daily income fell ${Math.abs(drop.changePercent).toFixed(1)}% since the previous successful company refresh.`,
          companyId, previousValue: previousIncome, currentValue: currentIncome, changePercent: drop.changePercent,
          sourceSnapshotAt: current.fetchedAt, dedupeSuffix: `income:${current.fetchedAt}`,
        })
      }
      if (rule.rule_type === "income_increase" && current && previous && currentIncome !== null && previousIncome !== null && previousIncome > 0) {
        const rise = evaluateIncomeIncrease(previousIncome, currentIncome, rule.threshold_percent)
        if (rise) await createAlertEvent(env, rule, {
          severity: "info", title: "Daily income increased",
          message: `Daily income increased ${rise.changePercent.toFixed(1)}% since the previous successful company refresh.`,
          companyId, previousValue: previousIncome, currentValue: currentIncome, changePercent: rise.changePercent,
          sourceSnapshotAt: current.fetchedAt, dedupeSuffix: `income-rise:${current.fetchedAt}`,
        })
      }
      if (rule.rule_type === "rating_drop" && current && previous) {
        const before = ratingFromProfile(parseStoredJson(previous.profileJson)), after = ratingFromProfile(parseStoredJson(current.profileJson))
        if (before !== null && after !== null && before > 0) {
          const drop = evaluatePercentageDrop(before, after, rule.threshold_percent)
          if (drop) await createAlertEvent(env, rule, {
            severity: "warning", title: "Company rating dropped",
            message: `Company rating decreased ${Math.abs(drop.changePercent).toFixed(1)}% between successful snapshots.`,
            companyId, previousValue: before, currentValue: after, changePercent: drop.changePercent,
            sourceSnapshotAt: current.fetchedAt, dedupeSuffix: `rating:${current.fetchedAt}`,
          })
        }
      }
      if (rule.rule_type === "roster_change" && current && previous) {
        const before = rosterCount(parseStoredJson(previous.employeesJson)), after = rosterCount(parseStoredJson(current.employeesJson))
        const change = evaluateRosterChange(before, after, rule.threshold_percent)
        if (change) await createAlertEvent(env, rule, {
          severity: after < before ? "warning" : "info", title: after < before ? "Employee roster contracted" : "Employee roster grew",
          message: `Roster size changed from ${before} to ${after} employees (${change.changePercent > 0 ? "+" : ""}${change.changePercent.toFixed(1)}%) between successful snapshots.`,
          companyId, previousValue: before, currentValue: after, changePercent: change.changePercent,
          sourceSnapshotAt: current.fetchedAt, dedupeSuffix: `roster:${current.fetchedAt}`,
        })
      }
      await db.prepare("UPDATE alert_rules SET last_evaluated_at = ? WHERE rule_id = ? AND owner_player_id = ?").bind(now, rule.rule_id, playerId).run()
    } catch { /* A malformed rule must not interrupt company refreshes. */ }
  }
}

async function emitRefreshFailureAlerts(env: WorkerEnv, playerId: string, companyId: string | null, error: unknown): Promise<void> {
  await ensureAutomationSchema(env)
  const db = requireDb(env)
  const rows = await db.prepare("SELECT * FROM alert_rules WHERE owner_player_id = ? AND enabled = 1 AND rule_type = 'refresh_failure' AND (company_id IS NULL OR (? IS NOT NULL AND company_id = ?))")
    .bind(playerId, companyId, companyId).all<AlertRuleRow>()
  const now = new Date().toISOString()
  const detail = error instanceof Error ? error.message : "The refresh failed unexpectedly."
  const safeDetail = detail.replace(/ApiKey\s+\S+/gi, "API key [redacted]").replace(/\b[a-f0-9]{32,}\b/gi, "[redacted]").slice(0, 180)
  for (const rule of rows.results ?? []) {
    await createAlertEvent(env, rule, {
      severity: "critical", title: "Company refresh failed",
      message: `The scheduled company refresh did not complete. ${safeDetail || "Check the saved connection and retry."}`,
      companyId, sourceSnapshotAt: now, dedupeSuffix: `refresh-failure:${now.slice(0, 10)}`,
    }).catch(() => false)
  }
}

async function evaluateStaleDataRules(env: WorkerEnv): Promise<number> {
  await ensureAutomationSchema(env)
  const db = requireDb(env)
  const result = await db.prepare("SELECT * FROM alert_rules WHERE enabled = 1 AND rule_type = 'stale_data'").all<AlertRuleRow>()
  const nowMs = Date.now()
  const now = new Date(nowMs).toISOString()
  let failedRules = 0
  for (const rule of result.results ?? []) {
    try {
      const latest = rule.company_id
        ? await db.prepare("SELECT company_id AS companyId, fetched_at AS fetchedAt FROM company_snapshots WHERE player_id = ? AND company_id = ? ORDER BY fetched_at DESC, snapshot_id DESC LIMIT 1").bind(rule.owner_player_id, rule.company_id).first<{ companyId: string; fetchedAt: string }>()
        : await db.prepare("SELECT company_id AS companyId, fetched_at AS fetchedAt FROM company_snapshots WHERE player_id = ? ORDER BY fetched_at DESC, snapshot_id DESC LIMIT 1").bind(rule.owner_player_id).first<{ companyId: string; fetchedAt: string }>()
      if (!latest) {
        await createAlertEvent(env, rule, { severity: "warning", title: "No company snapshot available", message: "No successful company snapshot is available for this rule yet. Check the company connection and refresh status.", companyId: rule.company_id, dedupeSuffix: `no-snapshot:${now.slice(0, 10)}` })
      } else if (isSnapshotStale(latest.fetchedAt, nowMs, rule.stale_after_hours)) {
        const ageHours = Math.max(0, Math.floor((nowMs - Date.parse(latest.fetchedAt)) / 3600000))
        await createAlertEvent(env, rule, { severity: "warning", title: "Company data is stale", message: `The last successful company snapshot is ${ageHours} hours old. The configured limit is ${rule.stale_after_hours} hours.`, companyId: latest.companyId, sourceSnapshotAt: latest.fetchedAt, dedupeSuffix: `stale:${now.slice(0, 10)}` })
      }
      await db.prepare("UPDATE alert_rules SET last_evaluated_at = ? WHERE rule_id = ? AND owner_player_id = ?").bind(now, rule.rule_id, rule.owner_player_id).run()
    } catch { failedRules += 1 /* Keep other rules running if a single stored rule is malformed. */ }
  }
  return failedRules
}

async function runScheduledAutomation(controller: { scheduledTime: number; cron: string }, env: WorkerEnv): Promise<void> {
  if (!env.DB) return
  const db = requireDb(env)
  const isDailyCompanyCaptureWindow = controller.cron.trim() === "10 18 * * *"
  // Torn publishes its global company CSV around midnight TCT; capture just after it.
  const isDailyGlobalCompanySnapshotWindow = controller.cron.trim() === "10 0 * * *"
  // Monday 00:10 UTC is Sunday 19:10 EST (UTC-5), for the faction directory/star-count lock-in.
  const isWeeklyFactionCaptureWindow = controller.cron.trim() === "10 0 * * 1"
  const startedAt = new Date(controller.scheduledTime).toISOString()
  const refreshDirectory = async () => {
    const factionIds = await loadActiveOrganizationFactionIds(env)
    const results = await Promise.allSettled(factionIds.map(async (factionId) => {
      const apiKey = await loadFactionDirectoryApiKey(env, factionId)
      if (!apiKey) throw new Error(`No valid organization Torn credential is configured for faction ${factionId}.`)
      return syncFactionDirectorDirectory(env, apiKey, 35, false, false, false, false, undefined, factionId)
    }))
    return { factionsChecked: factionIds.length, factionsFailed: results.filter((result) => result.status === "rejected").length }
  }
  const emptyCompanyRefresh = Promise.resolve({ companiesChecked: 0, companiesFailed: 0, snapshotsAdded: 0, snapshotsSkipped: 0, snapshotsRejected: 0 })

  try { await ensureAutomationSchema(env) } catch {
    const fallbackTasks: Promise<unknown>[] = [
      isDailyCompanyCaptureWindow ? refreshRankingProfiles(env, true, { cron: controller.cron, scheduledTime: controller.scheduledTime }) : emptyCompanyRefresh,
      isWeeklyFactionCaptureWindow
        ? Promise.allSettled((await loadActiveOrganizationFactionIds(env)).map((factionId) =>
            startScheduledWeeklyFactionDirectoryRefresh(env, startedAt, null, factionId)))
        : isDailyGlobalCompanySnapshotWindow ? Promise.resolve(null) : refreshDirectory(),
    ]
    if (isDailyGlobalCompanySnapshotWindow) fallbackTasks.push(captureDailyGlobalCompanySnapshot(env, startedAt))
    await Promise.allSettled(fallbackTasks)
    return
  }

  const runId = crypto.randomUUID()
  await db.prepare("INSERT INTO automation_runs (run_id, trigger_name, status, started_at) VALUES (?, ?, 'running', ?)")
    .bind(runId, controller.cron || "scheduled", startedAt).run()
  const tasks: Promise<unknown>[] = [
    isDailyCompanyCaptureWindow ? refreshRankingProfiles(env, true, { cron: controller.cron, scheduledTime: controller.scheduledTime }) : emptyCompanyRefresh,
    isWeeklyFactionCaptureWindow
      ? Promise.allSettled((await loadActiveOrganizationFactionIds(env)).map((factionId) =>
          startScheduledWeeklyFactionDirectoryRefresh(env, startedAt, runId, factionId)))
      : isDailyGlobalCompanySnapshotWindow ? Promise.resolve(null) : refreshDirectory(),
  ]
  if (isDailyGlobalCompanySnapshotWindow) tasks.push(captureDailyGlobalCompanySnapshot(env, startedAt))
  const results = await Promise.allSettled(tasks)
  let staleRuleFailures = 0
  let digestFailures = 0
  try { staleRuleFailures = await evaluateStaleDataRules(env) } catch { staleRuleFailures = 1 }
  try { digestFailures = await deliverDailyAutomationDigests(env) } catch { digestFailures = 1 }
  const refresh = results[0]
  const refreshSummary = refresh.status === "fulfilled" ? refresh.value as { companiesChecked?: number; companiesFailed?: number } : { companiesChecked: 0, companiesFailed: 0 }
  const directoryResult = results[1]
  const directorySummary = !isWeeklyFactionCaptureWindow && directoryResult?.status === "fulfilled" && isRecord(directoryResult.value)
    ? directoryResult.value as { factionsChecked?: number; factionsFailed?: number }
    : null
  const factionDirectoryFailures = Number(directorySummary?.factionsFailed ?? 0)
  const weeklyQueueResults = isWeeklyFactionCaptureWindow && results[1]?.status === "fulfilled" && Array.isArray(results[1].value)
    ? results[1].value as Array<PromiseSettledResult<unknown>>
    : []
  const weeklyQueued = weeklyQueueResults.some((entry) => entry.status === "fulfilled" && isRecord(entry.value) && entry.value.queued === true)
  const failures = results.filter((item) => item.status === "rejected")
    .map((item) => item.status === "rejected" ? (item.reason instanceof Error ? item.reason.message : "A scheduled task failed.") : "")
  for (const entry of weeklyQueueResults) if (entry.status === "rejected") failures.push(entry.reason instanceof Error ? entry.reason.message : "A weekly faction directory refresh failed.")
  const companiesChecked = Number(refreshSummary.companiesChecked ?? 0)
  const companiesFailed = Number(refreshSummary.companiesFailed ?? 0) + (refresh.status === "rejected" ? 1 : 0)
  const alerts = await db.prepare("SELECT COUNT(*) AS count FROM alert_events WHERE created_at >= ?")
    .bind(startedAt).first<{ count: number }>().catch(() => null)
  const allTasksFailed = results.every((item) => item.status === "rejected")
  const hasFailures = failures.length > 0 || companiesFailed > 0 || factionDirectoryFailures > 0 || staleRuleFailures > 0 || digestFailures > 0
  const status = allTasksFailed ? "failed" : (hasFailures ? "partial" : (weeklyQueued ? "running" : "succeeded"))
  const finishedAt = new Date().toISOString()
  const summary = [
    ...failures,
    ...(companiesFailed ? [`${companiesFailed} company refresh(es) failed.`] : []),
    ...(factionDirectoryFailures ? [`${factionDirectoryFailures} registered faction directory refresh(es) failed.`] : []),
    ...(weeklyQueued ? ["Weekly faction directory refresh continues in paced queue batches for one or more registered factions."] : []),
    ...(staleRuleFailures ? [`${staleRuleFailures} stale-data rule evaluation(s) failed.`] : []),
    ...(digestFailures ? [`${digestFailures} daily digest delivery group(s) failed.`] : []),
  ].join(" ").slice(0, 500) || null
  await db.prepare("UPDATE automation_runs SET status = ?, finished_at = ?, companies_checked = ?, companies_failed = ?, alerts_created = ?, error_summary = ? WHERE run_id = ?")
    .bind(status, finishedAt, companiesChecked, companiesFailed, Number(alerts?.count ?? 0), summary, runId).run()
}
type AdminRefreshEndpoint = "company-profile" | "company-employees" | "company-stock" | "faction-directory"
type AdminEndpointRefreshConfig = { endpoints: AdminRefreshEndpoint[]; scope: "all" | "selected"; targetPlayerIds: string[] }

const ADMIN_REFRESH_ENDPOINTS: AdminRefreshEndpoint[] = [
  "company-profile", "company-employees", "company-stock", "faction-directory",
]

async function ensureAdminJobPayloadSchema(env: WorkerEnv): Promise<void> {
  const db = requireDb(env)
  const columns = await db.prepare("PRAGMA table_info(admin_jobs)").all<{ name: string }>()
  if ((columns.results ?? []).some((column) => column.name === "job_payload_json")) return
  try {
    await db.prepare("ALTER TABLE admin_jobs ADD COLUMN job_payload_json TEXT").run()
  } catch (error) {
    const refreshed = await db.prepare("PRAGMA table_info(admin_jobs)").all<{ name: string }>()
    if (!(refreshed.results ?? []).some((column) => column.name === "job_payload_json")) throw error
  }
}

const adminRequestSchemaInitializations = new WeakMap<D1Database, Promise<void>>()

async function ensureAdminRequestSchema(env: WorkerEnv): Promise<void> {
  const db = requireDb(env)
  const existing = adminRequestSchemaInitializations.get(db)
  if (existing) return existing

  const initialization = (async () => {
    await ensureAdminJobPayloadSchema(env)
    await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
    await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
  })()
  adminRequestSchemaInitializations.set(db, initialization)
  try {
    await initialization
  } catch (error) {
    adminRequestSchemaInitializations.delete(db)
    throw error
  }
}

async function runAdminEndpointRefresh(env: WorkerEnv, config: AdminEndpointRefreshConfig, adminJobId?: string): Promise<Record<string, unknown>> {
  const db = requireDb(env)
  const userEndpoints = config.endpoints.filter((endpoint) => endpoint === "company-profile" || endpoint === "company-employees" || endpoint === "company-stock")
  const endpointStats: Record<string, { attempted: number; succeeded: number; failed: number }> = {}
  for (const endpoint of config.endpoints) endpointStats[endpoint] = { attempted: 0, succeeded: 0, failed: 0 }
  const failures: Array<{ endpoint: string; playerId?: string; companyId?: string; error: string }> = []
  const globalResults: Record<string, unknown> = {}
  let globalSuccesses = 0
  let globalFailures = 0
  let pendingFactionDirectoryJobId: string | null = null

  for (const endpoint of config.endpoints.filter((item) => item === "faction-directory")) {
    try {
      const apiKey = workerServiceTornApiKey(env)
      if (!apiKey) throw new Error("Worker TORN_API_KEY_SERVICE is not configured for faction-directory refresh.")
      const directoryBatch = await syncFactionDirectorDirectory(env, apiKey, ADMIN_FACTION_DIRECTORY_BATCH_SIZE, true)
      globalResults[endpoint] = { ...directoryBatch, batchSize: ADMIN_FACTION_DIRECTORY_BATCH_SIZE, batches: 1, complete: directoryBatch.pending === 0 }
      if (directoryBatch.pending > 0) {
        if (!adminJobId) throw new Error("The faction-directory refresh cannot continue without its administrator job ID.")
        if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background queue is unavailable to continue the faction-directory refresh.")
        pendingFactionDirectoryJobId = adminJobId
      }
      endpointStats[endpoint].attempted += 1
      endpointStats[endpoint].succeeded += 1
      globalSuccesses += 1
    } catch (error) {
      endpointStats[endpoint].attempted += 1
      endpointStats[endpoint].failed += 1
      globalFailures += 1
      failures.push({ endpoint, error: error instanceof Error ? error.message.slice(0, 180) : "Refresh failed." })
    }
  }

  const targetIds = config.scope === "selected" ? config.targetPlayerIds : []
  let keyQuery
  if (config.scope === "selected") {
    if (!targetIds.length && userEndpoints.length) throw new Error("Select at least one dashboard user for a selected-user refresh.")
    if (targetIds.length) {
      const placeholders = targetIds.map(() => "?").join(",")
      keyQuery = db.prepare("SELECT player_id, company_id, ciphertext, iv, company_name, company_type FROM company_api_keys WHERE player_id IN (" + placeholders + ") ORDER BY player_id, company_id").bind(...targetIds)
    } else {
      keyQuery = db.prepare("SELECT player_id, company_id, ciphertext, iv, company_name, company_type FROM company_api_keys WHERE 1 = 0")
    }
  } else {
    keyQuery = db.prepare("SELECT player_id, company_id, ciphertext, iv, company_name, company_type FROM company_api_keys ORDER BY player_id, company_id")
  }
  const keyRows = await keyQuery.all<{ player_id: string; company_id: string; ciphertext: string; iv: string; company_name: string | null; company_type: string | null }>()
  const connections = keyRows.results ?? []
  const usersWithConnections = new Set(connections.map((row) => row.player_id))
  const selectedWithoutConnection = config.scope === "selected" ? targetIds.filter((id) => !usersWithConnections.has(id)).length : 0

  for (const keyRow of connections) {
    let client: TornApiClient | null = null
    try {
      const apiKey = await decryptKey(env, keyRow.ciphertext, keyRow.iv)
      client = createTornApiClient(env, apiKey, "admin-company-endpoint-refresh", keyRow.player_id)
    } catch (error) {
      for (const endpoint of userEndpoints) {
        endpointStats[endpoint].attempted += 1
        endpointStats[endpoint].failed += 1
        failures.push({ endpoint, playerId: keyRow.player_id, companyId: keyRow.company_id, error: error instanceof Error ? error.message.slice(0, 180) : "Saved credential could not be read." })
      }
      continue
    }

    const existing = await db.prepare("SELECT company_name, company_type, profile_json, employees_json FROM companies WHERE player_id = ? AND company_id = ?")
      .bind(keyRow.player_id, keyRow.company_id)
      .first<{ company_name: string; company_type: string | null; profile_json: string; employees_json: string }>()
    let nextProfileJson = existing?.profile_json ?? "{}"
    let nextEmployeesJson = existing?.employees_json ?? "{}"
    let nextCompanyName = existing?.company_name || keyRow.company_name || ("Company #" + keyRow.company_id)
    let nextCompanyType: string | null = existing?.company_type ?? keyRow.company_type ?? null
    let liveProfileUpdated = false
    let liveEmployeesUpdated = false
    let liveStock: unknown = undefined

    for (const endpoint of userEndpoints) {
      endpointStats[endpoint].attempted += 1
      try {
        if (!client) throw new Error("A saved company credential is unavailable.")
        if (endpoint === "company-profile") {
          const profile = await client.getCompanyProfile()
          const returnedId = companyIdFromPayload(profile)
          if (!returnedId || String(returnedId) !== keyRow.company_id) {
            throw new Error("The saved company key returned a different or invalid company ID; no profile data was changed.")
          }
          const root = companyProfileRoot(profile)
          const type = isRecord(root.type) ? root.type : {}
          nextProfileJson = asJson(profile)
          nextCompanyName = typeof root.name === "string" && root.name.trim() ? root.name : nextCompanyName
          nextCompanyType = typeof type.name === "string" ? type.name : nextCompanyType
          liveProfileUpdated = true
        } else if (endpoint === "company-employees") {
          nextEmployeesJson = asJson(await client.getCompanyEmployees())
          liveEmployeesUpdated = true
        } else if (endpoint === "company-stock") {
          liveStock = await client.getCompanyStock()
        }
        endpointStats[endpoint].succeeded += 1
      } catch (error) {
        endpointStats[endpoint].failed += 1
        failures.push({ endpoint, playerId: keyRow.player_id, companyId: keyRow.company_id, error: error instanceof Error ? error.message.slice(0, 180) : "Endpoint refresh failed." })
      }
    }

    const fetchedAt = new Date().toISOString()
    if (liveProfileUpdated || liveEmployeesUpdated) {
      await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at")
        .bind(keyRow.player_id, keyRow.company_id, nextCompanyName, nextCompanyType, nextProfileJson, nextEmployeesJson, fetchedAt).run()
    }
    if (liveStock !== undefined) {
      await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at")
        .bind(keyRow.player_id, keyRow.company_id, asJson(liveStock), fetchedAt).run()
    }
    // Never append immutable history from these on-demand live refresh jobs.
  }

  const attemptedCalls = Object.values(endpointStats).reduce((sum, stats) => sum + stats.attempted, 0)
  const succeededCalls = Object.values(endpointStats).reduce((sum, stats) => sum + stats.succeeded, 0)
  const failedCalls = Object.values(endpointStats).reduce((sum, stats) => sum + stats.failed, 0)
  if (attemptedCalls === 0 || succeededCalls === 0 && failedCalls > 0) {
    const reason = connections.length === 0 && userEndpoints.length
      ? "No saved company API connections matched this user scope."
      : "Every selected refresh endpoint failed."
    throw new Error((reason + " " + failures.slice(0, 3).map((failure) => failure.endpoint + ": " + failure.error).join(" ")).slice(0, 220))
  }
  return {
    scope: config.scope,
    selectedUsers: config.scope === "selected" ? targetIds.length : null,
    companyConnectionsFound: connections.length,
    selectedUsersWithoutCompanyKey: selectedWithoutConnection,
    endpoints: endpointStats,
    successfulEndpointCalls: succeededCalls,
    failedEndpointCalls: failedCalls,
    globalResults,
    failures: failures.slice(0, 30),
    partialFailure: failedCalls > 0 || globalFailures > 0 || (userEndpoints.length > 0 && connections.length === 0) || selectedWithoutConnection > 0,
    globalSuccesses,
    ...(pendingFactionDirectoryJobId ? { pendingFactionDirectoryJobId } : {}),
  }
}

async function runAdminJob(env: WorkerEnv, jobId: string): Promise<void> {
  const db = requireDb(env)
  const job = await db.prepare("SELECT job_type, target_player_id, target_company_id, job_payload_json FROM admin_jobs WHERE job_id = ?").bind(jobId).first<{ job_type: string; target_player_id: string | null; target_company_id: string | null; job_payload_json: string | null }>()
  if (!job) return
  const started = new Date().toISOString()
  await db.prepare("UPDATE admin_jobs SET status = 'running', started_at = ? WHERE job_id = ? AND status = 'queued'").bind(started, jobId).run()
  try {
    let result: Record<string, unknown>
    if (job.job_type === "company-refresh") {
      if (!job.target_player_id || !job.target_company_id) throw new Error("Refresh job is missing its company target.")
      let apiKey = await savedCompanyApiKey(env, job.target_player_id, job.target_company_id)
      if (!apiKey) apiKey = await savedCompanyKey(env, job.target_player_id)
      if (!apiKey) apiKey = await savedKey(env, job.target_player_id)
      if (!apiKey) throw new Error("No saved credential is available for this company.")
      const validated = await validateCompanyKey(env, apiKey, job.target_player_id)
      if (String(validated.companyId) !== job.target_company_id) throw new Error("The saved credential returned a different company ID. No data was changed.")
      await persistCompanyConnection(env, job.target_player_id, apiKey, validated, false)
      const root = companyProfileRoot(validated.profile)
      result = { companyId: String(validated.companyId), companyName: typeof root.name === "string" ? root.name : `Company #${validated.companyId}` }
    } else if (job.job_type === "global-refresh") {
      const rankings = await refreshRankingProfiles(env, false)
      await refreshFactionDirectoryFromServiceKey(env, 35, true)
      result = { ...rankings, message: "Live connected-company profile data and a faction-directory batch refreshed without appending historical snapshots. Global star-income thresholds remain captured by the weekly Sunday-evening schedule." }
    } else if (job.job_type === "endpoint-refresh") {
      const rawConfig = parseStoredJson(job.job_payload_json)
      if (!isRecord(rawConfig) || !Array.isArray(rawConfig.endpoints) || (rawConfig.scope !== "all" && rawConfig.scope !== "selected")) {
        throw new Error("Endpoint refresh job is missing a valid saved configuration.")
      }
      const endpoints = Array.from(new Set(rawConfig.endpoints.filter((item): item is AdminRefreshEndpoint => typeof item === "string" && ADMIN_REFRESH_ENDPOINTS.includes(item as AdminRefreshEndpoint))))
      if (!endpoints.length) throw new Error("Endpoint refresh job has no supported endpoints.")
      const targetPlayerIds = Array.isArray(rawConfig.targetPlayerIds)
        ? Array.from(new Set(rawConfig.targetPlayerIds.filter((item): item is string => typeof item === "string" && /^\d+$/.test(item))))
        : []
      result = await runAdminEndpointRefresh(env, { endpoints, scope: rawConfig.scope, targetPlayerIds }, jobId)
      const pendingFactionDirectoryJobId = typeof result.pendingFactionDirectoryJobId === "string" ? result.pendingFactionDirectoryJobId : null
      if (pendingFactionDirectoryJobId) {
        await db.prepare("UPDATE admin_jobs SET status = 'running', result_json = ?, error_message = NULL WHERE job_id = ?")
          .bind(asJson(result), jobId).run()
        if (!env.GLOBAL_RANKINGS_QUEUE) throw new Error("The background queue is unavailable to continue the faction-directory refresh.")
        await env.GLOBAL_RANKINGS_QUEUE.send(
          { kind: FACTION_DIRECTOR_ADMIN_QUEUE_KIND, jobId: pendingFactionDirectoryJobId },
          { delaySeconds: ADMIN_FACTION_DIRECTORY_BATCH_DELAY_SECONDS },
        )
        return
      }
    } else {
      throw new Error("Unsupported administrative job type.")
    }
    await db.prepare("UPDATE admin_jobs SET status = 'completed', finished_at = ?, result_json = ?, error_message = NULL WHERE job_id = ?").bind(new Date().toISOString(), asJson(result), jobId).run()
    const actor: Session = { player_id: "351311", player_name: "SharpSplinter", is_admin: 1 }
    await writeAdminAudit(env, actor, "job.completed", "job", jobId, "succeeded", `Administrative job ${job.job_type} completed.`, { jobType: job.job_type, targetPlayerId: job.target_player_id, targetCompanyId: job.target_company_id })
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 220) : "The operation failed unexpectedly."
    await db.prepare("UPDATE admin_jobs SET status = 'failed', finished_at = ?, error_message = ? WHERE job_id = ?").bind(new Date().toISOString(), message, jobId).run()
    const actor: Session = { player_id: "351311", player_name: "SharpSplinter", is_admin: 1 }
    await writeAdminAudit(env, actor, "job.failed", "job", jobId, "failed", `Administrative job ${job.job_type} failed.`, { jobType: job.job_type, targetPlayerId: job.target_player_id, targetCompanyId: job.target_company_id, error: message })
  }
}

async function adminBackupForPlayer(env: WorkerEnv, playerId: string): Promise<Record<string, unknown>> {
  const db = requireDb(env)
  await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
  await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
  const player = await db.prepare("SELECT player_id, player_name FROM players WHERE player_id = ?").bind(playerId).first<{ player_id: string; player_name: string }>()
  if (!player) throw new Error("That dashboard member does not exist.")
  const [companyRows, financialRows, snapshots, directorSnapshots, pageRows, sharingRows] = await Promise.all([
    db.prepare("SELECT company_id AS companyId, company_name AS companyName, company_type AS companyType, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM companies WHERE player_id = ? ORDER BY fetched_at DESC").bind(playerId).all<Record<string, unknown>>(),
    db.prepare("SELECT company_id AS companyId, stock_json AS stockJson, fetched_at AS fetchedAt FROM company_financials WHERE player_id = ? ORDER BY fetched_at DESC").bind(playerId).all<Record<string, unknown>>(),
    db.prepare("SELECT company_id AS companyId, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM company_snapshots WHERE player_id = ? ORDER BY fetched_at ASC").bind(playerId).all<Record<string, unknown>>(),
    db.prepare("SELECT company_id AS companyId, snapshot_day AS snapshotDay, profile_json AS profileJson, stock_json AS stockJson, fetched_at AS fetchedAt FROM faction_director_snapshots WHERE player_id = ? ORDER BY snapshot_day ASC").bind(playerId).all<Record<string, unknown>>(),
    db.prepare("SELECT page_key AS pageKey, data_json AS dataJson, updated_at AS updatedAt FROM user_page_data WHERE player_id = ?").bind(playerId).all<Record<string, unknown>>(),
    db.prepare("SELECT recipient_player_id AS recipientId, share_financial_data AS shareFinancialData, share_employee_data AS shareEmployeeData, share_trend_data AS shareTrendData, updated_at AS updatedAt FROM company_sharing_recipients WHERE owner_player_id = ? ORDER BY recipient_player_id").bind(playerId).all<Record<string, unknown>>(),
  ])
  const companies = (companyRows.results ?? []).map((row) => ({ companyId: String(row.companyId), companyName: row.companyName ?? null, companyType: row.companyType ?? null, profile: parseStoredJson(row.profileJson), employees: parseStoredJson(row.employeesJson), fetchedAt: String(row.fetchedAt ?? "") }))
  const financials = (financialRows.results ?? []).map((row) => ({ companyId: String(row.companyId), stock: parseStoredJson(row.stockJson), fetchedAt: String(row.fetchedAt ?? "") }))
  const companySnapshots = (snapshots.results ?? []).map((row) => ({ companyId: String(row.companyId), profile: parseStoredJson(row.profileJson), employees: parseStoredJson(row.employeesJson), fetchedAt: String(row.fetchedAt ?? "") }))
  const directorSnapshotData = (directorSnapshots.results ?? []).map((row) => ({ playerId, companyId: String(row.companyId), snapshotDay: String(row.snapshotDay), profile: parseStoredJson(row.profileJson), stock: parseStoredJson(row.stockJson), fetchedAt: String(row.fetchedAt ?? "") }))
  const pageData = (pageRows.results ?? []).map((row) => ({ pageKey: String(row.pageKey), data: parseStoredJson(row.dataJson), updatedAt: String(row.updatedAt ?? "") }))
  const sharingPreferences = (sharingRows.results ?? []).map((row) => ({ recipientId: String(row.recipientId), shareFinancialData: row.shareFinancialData === 1, shareEmployeeData: row.shareEmployeeData === 1, shareTrendData: row.shareTrendData === 1, updatedAt: String(row.updatedAt ?? "") }))
  return { format: "naughty-company-dashboard-admin-backup", version: 1, exportedAt: new Date().toISOString(), player: { id: player.player_id, name: player.player_name }, storage: { companies, financials, companySnapshots, directorSnapshots: directorSnapshotData, pageData, sharingPreferences }, excluded: ["API credentials, session tokens, and administrator settings are never exported."] }
}

function adminBackupCounts(storage: Record<string, unknown>): Record<string, number> {
  const count = (key: string) => Array.isArray(storage[key]) ? (storage[key] as unknown[]).length : 0
  return { companies: count("companies"), financials: count("financials"), companySnapshots: count("companySnapshots"), directorSnapshots: count("directorSnapshots"), pageData: count("pageData"), sharingPreferences: count("sharingPreferences") }
}

async function restoreAdminBackup(env: WorkerEnv, targetPlayerId: string, parsed: Record<string, unknown>): Promise<Record<string, number>> {
  const db = requireDb(env)
  const storage = parsed.storage as Record<string, unknown>
  await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
  await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
  const pageAllowlist = new Set(["company", "employees", "charts", "rankings", "references", "settings", "dashboard-layout", "training-calibration"])
  const backupPageData = Array.isArray(storage.pageData) ? storage.pageData : []
  const calibrationPageEntry = backupPageData.find((item) => isRecord(item) && item.pageKey === "training-calibration")
  const validatedCalibration = isRecord(calibrationPageEntry)
    ? validateTrainingCalibrationProfile(calibrationPageEntry.data)
    : null
  if (validatedCalibration && !validatedCalibration.profile) {
    throw new Error("The member backup contains invalid Training Calculator calibration: " + (validatedCalibration.error || "invalid profile"))
  }
  const counts = adminBackupCounts(storage)
  for (const item of (Array.isArray(storage.companies) ? storage.companies : []).slice(0, 100)) {
    if (!isRecord(item)) continue
    const companyId = positiveId(item.companyId ?? item.company_id)
    if (!companyId || item.profile === undefined) continue
    const existing = await db.prepare("SELECT employees_json AS employeesJson, company_name AS companyName, company_type AS companyType, fetched_at AS fetchedAt FROM companies WHERE player_id = ? AND company_id = ?").bind(targetPlayerId, companyId).first<Record<string, unknown>>()
    const profileRoot = companyProfileRoot(item.profile)
    const companyName = typeof item.companyName === "string" ? item.companyName : typeof profileRoot.name === "string" ? profileRoot.name : String(existing?.companyName ?? `Company #${companyId}`)
    const type = isRecord(profileRoot.type) ? profileRoot.type : {}
    const companyType = typeof item.companyType === "string" ? item.companyType : typeof type.name === "string" ? type.name : existing?.companyType ?? null
    const employees = item.employees !== undefined ? item.employees : existing ? parseStoredJson(existing.employeesJson) : []
    const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : String(existing?.fetchedAt ?? new Date().toISOString())
    await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at").bind(targetPlayerId, String(companyId), companyName, companyType == null ? null : String(companyType), asJson(item.profile), asJson(employees), fetchedAt).run()
  }
  for (const item of (Array.isArray(storage.financials) ? storage.financials : []).slice(0, 100)) {
    if (!isRecord(item)) continue
    const companyId = positiveId(item.companyId)
    if (!companyId || item.stock === undefined) continue
    const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
    await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at").bind(targetPlayerId, String(companyId), asJson(item.stock), fetchedAt).run()
  }
  for (const item of (Array.isArray(storage.companySnapshots) ? storage.companySnapshots : []).slice(0, 10000)) {
    if (!isRecord(item)) continue
    const companyId = positiveId(item.companyId)
    if (!companyId || item.profile === undefined) continue
    const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
    const existing = await db.prepare("SELECT snapshot_id FROM company_snapshots WHERE player_id = ? AND company_id = ? AND fetched_at = ? LIMIT 1").bind(targetPlayerId, String(companyId), fetchedAt).first<{ snapshot_id: number }>()
    if (!existing) await db.prepare("INSERT INTO company_snapshots (player_id, company_id, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?)").bind(targetPlayerId, String(companyId), asJson(item.profile), asJson(item.employees ?? []), fetchedAt).run()
  }
  for (const item of (Array.isArray(storage.directorSnapshots) ? storage.directorSnapshots : []).slice(0, 10000)) {
    if (!isRecord(item)) continue
    const companyId = positiveId(item.companyId)
    const day = typeof item.snapshotDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.snapshotDay) ? item.snapshotDay : null
    if (!companyId || !day || item.profile === undefined) continue
    const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
    await db.prepare("INSERT OR IGNORE INTO faction_director_snapshots (player_id, company_id, snapshot_day, profile_json, stock_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?)").bind(targetPlayerId, String(companyId), day, asJson(item.profile), item.stock == null ? null : asJson(item.stock), fetchedAt).run()
  }
  for (const item of backupPageData.slice(0, 20)) {
    if (!isRecord(item) || typeof item.pageKey !== "string" || !pageAllowlist.has(item.pageKey) || item.pageKey === "training-calibration") continue
    await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at").bind(targetPlayerId, item.pageKey, asJson(item.data), new Date().toISOString()).run()
  }
  if (validatedCalibration?.profile) {
    await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at")
      .bind(targetPlayerId, "training-calibration", asJson(validatedCalibration.profile), new Date().toISOString()).run()
  }
  for (const item of (Array.isArray(storage.sharingPreferences) ? storage.sharingPreferences : []).slice(0, 1000)) {
    if (!isRecord(item)) continue
    const recipientId = positiveId(item.recipientId ?? item.recipient_id ?? item.playerId)
    if (!recipientId || recipientId === targetPlayerId) continue
    const recipient = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(recipientId).first<{ player_id: string }>()
    if (!recipient) continue
    await db.prepare("INSERT INTO company_sharing_recipients (owner_player_id, recipient_player_id, share_financial_data, share_employee_data, share_trend_data, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_player_id, recipient_player_id) DO UPDATE SET share_financial_data = excluded.share_financial_data, share_employee_data = excluded.share_employee_data, share_trend_data = excluded.share_trend_data, updated_at = excluded.updated_at").bind(targetPlayerId, String(recipientId), Number(item.shareFinancialData === true || item.share_financial_data === 1), Number(item.shareEmployeeData === true || item.share_employee_data === 1), Number(item.shareTrendData === true || item.share_trend_data === 1), new Date().toISOString()).run()
  }
  return counts
}

async function handleAutomationRequest(request: Request, env: WorkerEnv, origin: string): Promise<Response | null> {
  const url = new URL(request.url)
  const rulesPath = url.pathname === "/api/me/alert-rules" || url.pathname.startsWith("/api/me/alert-rules/")
  const alertsPath = url.pathname === "/api/me/alerts" || url.pathname.startsWith("/api/me/alerts/")
  const preferencesPath = url.pathname === "/api/me/automation-preferences"
  const webhookPath = url.pathname === "/api/me/automation-webhook"
  const webhookTestPath = url.pathname === "/api/me/automation-webhook/test"
  const deliveriesPath = url.pathname === "/api/me/automation-webhook/deliveries"
  const discordLinkPath = url.pathname === "/api/me/discord-link"
  const discordLinkCodePath = url.pathname === "/api/me/discord-link-code"
  const discordRedeemPath = url.pathname === "/api/discord/link/redeem"
  const retryMatch = url.pathname.match(/^\/api\/me\/automation-webhook\/retry\/([a-f0-9-]{36})$/i)
  if (!rulesPath && !alertsPath && !preferencesPath && !webhookPath && !webhookTestPath && !deliveriesPath && !retryMatch && !discordLinkPath && !discordLinkCodePath && !discordRedeemPath) return null
  if (discordRedeemPath && request.method === "POST") {
    await ensureAutomationSchema(env)
    const db = requireDb(env)
    const body: unknown = await request.json().catch(() => null)
    const code = isRecord(body) && typeof body.code === "string" ? body.code.trim().toLowerCase() : ""
    const discordUserId = isRecord(body) && typeof body.discordUserId === "string" ? body.discordUserId.trim() : ""
    if (!/^[a-f0-9]{48}$/.test(code) || !/^\d{17,20}$/.test(discordUserId)) return jsonResponse({ error: "Enter a valid dashboard link code from the dashboard." }, 400, origin)
    const now = new Date().toISOString()
    const row = await db.prepare("SELECT owner_player_id AS ownerPlayerId, ciphertext, iv, expires_at AS expiresAt, used_at AS usedAt FROM discord_link_codes WHERE code = ?").bind(code).first<{ ownerPlayerId: string; ciphertext: string; iv: string; expiresAt: string; usedAt: string | null }>()
    if (!row || row.usedAt || row.expiresAt <= now) return jsonResponse({ error: "That dashboard link code has expired or was already used. Generate a new code in the dashboard." }, 400, origin)
    const otherOwner = await db.prepare("SELECT owner_player_id AS ownerPlayerId FROM discord_account_links WHERE discord_user_id = ? AND owner_player_id <> ?").bind(discordUserId, row.ownerPlayerId).first<{ ownerPlayerId: string }>()
    if (otherOwner) return jsonResponse({ error: "That Discord account is already linked to another dashboard account." }, 409, origin)
    const consumed = await db.prepare("UPDATE discord_link_codes SET used_at = ? WHERE code = ? AND used_at IS NULL AND expires_at > ?").bind(now, code, now).run()
    if (!(consumed.meta?.changes ?? 0)) return jsonResponse({ error: "That dashboard link code has already been used. Generate a new code in the dashboard." }, 409, origin)
    try {
      const token = await decryptKey(env, row.ciphertext, row.iv)
      await db.prepare("INSERT INTO discord_account_links (owner_player_id, discord_user_id, alerts_enabled, linked_at, updated_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(owner_player_id) DO UPDATE SET discord_user_id = excluded.discord_user_id, linked_at = excluded.linked_at, updated_at = excluded.updated_at").bind(row.ownerPlayerId, discordUserId, now, now).run()
      return jsonResponse({ token, playerId: row.ownerPlayerId }, 200, origin)
    } catch { return jsonResponse({ error: "The dashboard link could not be completed. Generate a new code and try again." }, 503, origin) }
  }
  const session = await authenticate(request, env)
  if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
  // Read-only account-link and preference checks do not need schema bootstrap writes.
  const skipAutomationSchemaBootstrap =
    (discordLinkPath && request.method === "GET") ||
    (preferencesPath && request.method === "GET")
  if (!skipAutomationSchemaBootstrap) await ensureAutomationSchema(env)
  const db = requireDb(env)
  if (discordLinkPath && request.method === "GET") {
    const row = await db.prepare("SELECT discord_user_id AS discordUserId, alerts_enabled AS alertsEnabled, linked_at AS linkedAt FROM discord_account_links WHERE owner_player_id = ?").bind(session.player_id).first<{ discordUserId: string; alertsEnabled: number; linkedAt: string }>()
    return jsonResponse({ linked: Boolean(row), alertsEnabled: Boolean(row?.alertsEnabled), linkedAt: row?.linkedAt ?? null }, 200, origin)
  }
  if (discordLinkPath && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body)) return jsonResponse({ error: "Provide Discord link settings." }, 400, origin)
    const existing = await db.prepare("SELECT discord_user_id AS discordUserId FROM discord_account_links WHERE owner_player_id = ?").bind(session.player_id).first<{ discordUserId: string }>()
    if (typeof body.alertsEnabled === "boolean") {
      if (!existing) return jsonResponse({ error: "Link your Discord account before enabling private alerts." }, 409, origin)
      await db.prepare("UPDATE discord_account_links SET alerts_enabled = ?, updated_at = ? WHERE owner_player_id = ?").bind(Number(body.alertsEnabled), new Date().toISOString(), session.player_id).run()
      return jsonResponse({ linked: true, alertsEnabled: body.alertsEnabled }, 200, origin)
    }
    const discordUserId = typeof body.discordUserId === "string" ? body.discordUserId.trim() : ""
    if (!/^\d{17,20}$/.test(discordUserId)) return jsonResponse({ error: "A valid Discord user ID is required." }, 400, origin)
    const otherOwner = await db.prepare("SELECT owner_player_id AS ownerPlayerId FROM discord_account_links WHERE discord_user_id = ? AND owner_player_id <> ?").bind(discordUserId, session.player_id).first<{ ownerPlayerId: string }>()
    if (otherOwner) return jsonResponse({ error: "That Discord account is already linked to another dashboard account." }, 409, origin)
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO discord_account_links (owner_player_id, discord_user_id, alerts_enabled, linked_at, updated_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(owner_player_id) DO UPDATE SET discord_user_id = excluded.discord_user_id, linked_at = excluded.linked_at, updated_at = excluded.updated_at").bind(session.player_id, discordUserId, now, now).run()
    return jsonResponse({ linked: true, alertsEnabled: false, linkedAt: now }, 200, origin)
  }
  if (discordLinkPath && request.method === "DELETE") {
    await db.prepare("DELETE FROM discord_account_links WHERE owner_player_id = ?").bind(session.player_id).run()
    await db.prepare("DELETE FROM discord_link_codes WHERE owner_player_id = ?").bind(session.player_id).run()
    return jsonResponse({ linked: false, alertsEnabled: false }, 200, origin)
  }
  if (discordLinkCodePath && request.method === "POST") {
    const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
    if (!token) return jsonResponse({ error: "Sign in again before generating a Discord link code." }, 401, origin)
    const bytes = crypto.getRandomValues(new Uint8Array(24))
    const code = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("")
    let encrypted: { ciphertext: string; iv: string }
    try { encrypted = await encryptKey(env, token) } catch { return jsonResponse({ error: "Secure link-code storage is not configured." }, 503, origin) }
    const now = new Date(), expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString()
    await db.prepare("DELETE FROM discord_link_codes WHERE expires_at <= ? OR used_at IS NOT NULL").bind(now.toISOString()).run()
    await db.prepare("INSERT INTO discord_link_codes (code, owner_player_id, ciphertext, iv, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)").bind(code, session.player_id, encrypted.ciphertext, encrypted.iv, expiresAt).run()
    return jsonResponse({ code, expiresAt, expiresInSeconds: 300 }, 200, origin)
  }
  if (preferencesPath && request.method === "GET") {
    const preferences = await readAutomationPreferences(db, session.player_id)
    return jsonResponse({ preferences }, 200, origin)
  }
  if (webhookPath && request.method === "GET") {
    const row = await db.prepare("SELECT enabled, created_at AS createdAt, updated_at AS updatedAt, last_delivered_at AS lastDeliveredAt, last_error AS lastError FROM automation_webhooks WHERE owner_player_id = ?").bind(session.player_id).first<Record<string, unknown>>()
    return jsonResponse({ configured: Boolean(row), webhook: row ? { enabled: Boolean(row.enabled), createdAt: row.createdAt, updatedAt: row.updatedAt, lastDeliveredAt: row.lastDeliveredAt, lastError: row.lastError } : null }, 200, origin)
  }
  if (webhookPath && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const endpoint = isRecord(body) ? validateWebhookUrl(body.url) : null
    if (!endpoint) return jsonResponse({ error: "Use a public HTTPS webhook URL without credentials, local hostnames, or private IP addresses." }, 400, origin)
    let encrypted: { ciphertext: string; iv: string }
    try { encrypted = await encryptKey(env, endpoint) } catch { return jsonResponse({ error: "Webhook encryption is not configured on this Worker." }, 503, origin) }
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO automation_webhooks (owner_player_id, ciphertext, iv, enabled, created_at, updated_at, last_delivered_at, last_error) VALUES (?, ?, ?, 1, ?, ?, NULL, NULL) ON CONFLICT(owner_player_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, enabled = 1, updated_at = excluded.updated_at, last_error = NULL").bind(session.player_id, encrypted.ciphertext, encrypted.iv, now, now).run()
    return jsonResponse({ configured: true, saved: true, updatedAt: now }, 200, origin)
  }
  if (webhookTestPath && request.method === "POST") {
    const body: unknown = await request.json().catch(() => ({}))
    const requestedKind = isRecord(body) ? body.kind : undefined
    const kind: "connection" | "alert" | "summary" = requestedKind === "alert" || requestedKind === "summary" ? requestedKind : "connection"
    const result = await sendWebhookTest(env, session.player_id, kind)
    return jsonResponse({ delivery: result }, 200, origin)
  }
  if (webhookPath && request.method === "DELETE") {
    await db.prepare("DELETE FROM automation_webhooks WHERE owner_player_id = ?").bind(session.player_id).run()
    return jsonResponse({ configured: false, deleted: true }, 200, origin)
  }
  if (deliveriesPath && request.method === "GET") {
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20))
    const rows = await db.prepare("SELECT delivery_id AS deliveryId, event_id AS eventId, status, status_code AS statusCode, detail, created_at AS createdAt, delivered_at AS deliveredAt FROM automation_delivery_log WHERE owner_player_id = ? ORDER BY created_at DESC LIMIT ?").bind(session.player_id, limit).all<Record<string, unknown>>()
    return jsonResponse({ deliveries: rows.results ?? [] }, 200, origin)
  }
  if (retryMatch && request.method === "POST") {
    const event = await db.prepare("SELECT event_id AS eventId, rule_id AS ruleId, rule_type AS ruleType, severity, title, message, company_id AS companyId, created_at AS createdAt FROM alert_events WHERE event_id = ? AND owner_player_id = ?").bind(retryMatch[1], session.player_id).first<WebhookAlert>()
    if (!event) return jsonResponse({ error: "Alert not found." }, 404, origin)
    const result = await deliverAutomationWebhook(env, session.player_id, event)
    return jsonResponse({ delivery: result }, result.attempted && !result.delivered ? 502 : 200, origin)
  }
  if (preferencesPath && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body)) return jsonResponse({ error: "Provide automation notification preferences." }, 400, origin)
    const existing = await db.prepare("SELECT * FROM automation_preferences WHERE owner_player_id = ?").bind(session.player_id).first<Record<string, unknown>>()
    const validTime = (value: unknown, fallback: string) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback
    const validZone = (value: unknown, fallback: string) => { if (typeof value !== "string" || value.length > 80) return fallback; try { new Intl.DateTimeFormat("en", { timeZone: value }); return value } catch { return fallback } }
    const severity = ["info", "warning", "critical"].includes(String(body.minimumSeverity)) ? String(body.minimumSeverity) : String(existing?.minimum_severity ?? "info")
    const digest = ["instant", "daily", "both", "off"].includes(String(body.digestMode)) ? String(body.digestMode) : String(existing?.digest_mode ?? "instant")
    const prefs = { browserNotificationsEnabled: Number(typeof body.browserNotificationsEnabled === "boolean" ? body.browserNotificationsEnabled : Boolean(existing?.browser_notifications_enabled)), quietHoursEnabled: Number(typeof body.quietHoursEnabled === "boolean" ? body.quietHoursEnabled : Boolean(existing?.quiet_hours_enabled)), quietHoursStart: validTime(body.quietHoursStart, String(existing?.quiet_hours_start ?? "22:00")), quietHoursEnd: validTime(body.quietHoursEnd, String(existing?.quiet_hours_end ?? "08:00")), timezone: validZone(body.timezone, String(existing?.timezone ?? "UTC")), minimumSeverity: severity, digestMode: digest }
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO automation_preferences (owner_player_id, browser_notifications_enabled, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone, minimum_severity, digest_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_player_id) DO UPDATE SET browser_notifications_enabled = excluded.browser_notifications_enabled, quiet_hours_enabled = excluded.quiet_hours_enabled, quiet_hours_start = excluded.quiet_hours_start, quiet_hours_end = excluded.quiet_hours_end, timezone = excluded.timezone, minimum_severity = excluded.minimum_severity, digest_mode = excluded.digest_mode, updated_at = excluded.updated_at").bind(session.player_id, prefs.browserNotificationsEnabled, prefs.quietHoursEnabled, prefs.quietHoursStart, prefs.quietHoursEnd, prefs.timezone, prefs.minimumSeverity, prefs.digestMode, now).run()
    return jsonResponse({ preferences: { ...prefs, updatedAt: now }, saved: true }, 200, origin)
  }
  if (url.pathname === "/api/me/alert-rules" && request.method === "GET") {
    const rows = await db.prepare("SELECT r.rule_id AS ruleId, r.company_id AS companyId, r.rule_type AS ruleType, r.enabled AS enabled, r.threshold_percent AS thresholdPercent, r.cooldown_hours AS cooldownHours, r.stale_after_hours AS staleAfterHours, r.last_triggered_at AS lastTriggeredAt, r.last_evaluated_at AS lastEvaluatedAt, r.created_at AS createdAt, c.company_name AS companyName FROM alert_rules r LEFT JOIN companies c ON c.player_id = r.owner_player_id AND c.company_id = r.company_id WHERE r.owner_player_id = ? ORDER BY r.created_at DESC LIMIT 100").bind(session.player_id).all<Record<string, unknown>>()
    return jsonResponse({ rules: rows.results ?? [] }, 200, origin)
  }
  if (url.pathname === "/api/me/alert-rules" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const type = isRecord(body) && typeof body.ruleType === "string" ? body.ruleType : ""
    if (!["income_drop", "stale_data", "refresh_failure", "income_increase", "rating_drop", "roster_change"].includes(type)) return jsonResponse({ error: "Choose a supported alert type." }, 400, origin)
    const rawCompanyId = isRecord(body) ? body.companyId : null
    const companyId = rawCompanyId == null || rawCompanyId === "" ? null : positiveId(rawCompanyId)
    if (rawCompanyId != null && rawCompanyId !== "" && !companyId) return jsonResponse({ error: "Choose a valid company." }, 400, origin)
    if (companyId) {
      const owned = await db.prepare("SELECT company_id FROM companies WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, companyId).first<{ company_id: string }>()
      if (!owned) return jsonResponse({ error: "That company is not connected to your account." }, 403, origin)
    }
    const ruleId = crypto.randomUUID()
    const now = new Date().toISOString()
    const threshold = normalizeAlertThreshold(isRecord(body) ? body.thresholdPercent : undefined)
    const cooldown = normalizeCooldownHours(isRecord(body) ? body.cooldownHours : undefined)
    const staleAfter = normalizeCooldownHours(isRecord(body) ? body.staleAfterHours : undefined, 30)
    await db.prepare("INSERT INTO alert_rules (rule_id, owner_player_id, company_id, rule_type, enabled, threshold_percent, cooldown_hours, stale_after_hours, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)").bind(ruleId, session.player_id, companyId, type, threshold, cooldown, staleAfter, now, now).run()
    return jsonResponse({ ruleId, created: true }, 201, origin)
  }
  const ruleMatch = url.pathname.match(/^\/api\/me\/alert-rules\/([a-f0-9-]{36})$/i)
  if (ruleMatch && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const rule = await db.prepare("SELECT * FROM alert_rules WHERE rule_id = ? AND owner_player_id = ?").bind(ruleMatch[1], session.player_id).first<AlertRuleRow>()
    if (!rule) return jsonResponse({ error: "Alert rule not found." }, 404, origin)
    const enabled = isRecord(body) && typeof body.enabled === "boolean" ? Number(body.enabled) : rule.enabled
    const threshold = isRecord(body) && body.thresholdPercent !== undefined ? normalizeAlertThreshold(body.thresholdPercent) : rule.threshold_percent
    const cooldown = isRecord(body) && body.cooldownHours !== undefined ? normalizeCooldownHours(body.cooldownHours) : rule.cooldown_hours
    const staleAfter = isRecord(body) && body.staleAfterHours !== undefined ? normalizeCooldownHours(body.staleAfterHours, 30) : rule.stale_after_hours
    const now = new Date().toISOString()
    await db.prepare("UPDATE alert_rules SET enabled = ?, threshold_percent = ?, cooldown_hours = ?, stale_after_hours = ?, updated_at = ? WHERE rule_id = ? AND owner_player_id = ?").bind(enabled, threshold, cooldown, staleAfter, now, rule.rule_id, session.player_id).run()
    return jsonResponse({ updated: true }, 200, origin)
  }
  if (ruleMatch && request.method === "DELETE") {
    const result = await db.prepare("DELETE FROM alert_rules WHERE rule_id = ? AND owner_player_id = ?").bind(ruleMatch[1], session.player_id).run()
    if (!(result.meta?.changes ?? 0)) return jsonResponse({ error: "Alert rule not found." }, 404, origin)
    return jsonResponse({ deleted: true }, 200, origin)
  }
  if (url.pathname === "/api/me/alerts" && request.method === "GET") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50) || 50))
    const hasCursor = url.searchParams.has("after")
    const after = url.searchParams.get("after") ?? ""
    const afterEventId = url.searchParams.get("afterEventId") ?? ""
    if (hasCursor && (!after || after.length > 40 || !Number.isFinite(Date.parse(after)))) return jsonResponse({ error: "Invalid alert cursor." }, 400, origin)
    if (afterEventId && !/^[a-f0-9-]{36}$/i.test(afterEventId)) return jsonResponse({ error: "Invalid alert cursor." }, 400, origin)
    if (!hasCursor && afterEventId) return jsonResponse({ error: "Invalid alert cursor." }, 400, origin)
    const eventSelect = "SELECT e.event_id AS eventId, e.rule_id AS ruleId, e.company_id AS companyId, e.rule_type AS ruleType, e.severity, e.title, e.message, e.previous_value AS previousValue, e.current_value AS currentValue, e.change_percent AS changePercent, e.source_snapshot_at AS sourceSnapshotAt, e.status, e.created_at AS createdAt, e.acknowledged_at AS acknowledgedAt, c.company_name AS companyName FROM alert_events e LEFT JOIN companies c ON c.player_id = e.owner_player_id AND c.company_id = e.company_id "
    const eventRows = hasCursor
      ? (afterEventId
        ? db.prepare(eventSelect + "WHERE e.owner_player_id = ? AND (e.created_at > ? OR (e.created_at = ? AND e.event_id > ?)) ORDER BY e.created_at ASC, e.event_id ASC LIMIT ?").bind(session.player_id, after, after, afterEventId, limit)
        : db.prepare(eventSelect + "WHERE e.owner_player_id = ? AND e.created_at > ? ORDER BY e.created_at ASC, e.event_id ASC LIMIT ?").bind(session.player_id, after, limit))
      : db.prepare(eventSelect + "WHERE e.owner_player_id = ? ORDER BY e.created_at DESC LIMIT ?").bind(session.player_id, limit)
    const [rows, unread, latestRun] = await Promise.all([
      eventRows.all<Record<string, unknown>>(),
      db.prepare("SELECT COUNT(*) AS count FROM alert_events WHERE owner_player_id = ? AND status = 'unread'").bind(session.player_id).first<{ count: number }>(),
      db.prepare("SELECT trigger_name AS triggerName, status, started_at AS startedAt, finished_at AS finishedAt, companies_checked AS companiesChecked, companies_failed AS companiesFailed, alerts_created AS alertsCreated, error_summary AS errorSummary FROM automation_runs ORDER BY started_at DESC LIMIT 1").first<Record<string, unknown>>(),
    ])
    return jsonResponse({ events: rows.results ?? [], unreadCount: Number(unread?.count ?? 0), latestRun: latestRun ?? null }, 200, origin)
  }
  const acknowledgeMatch = url.pathname.match(/^\/api\/me\/alerts\/([a-f0-9-]{36})\/acknowledge$/i)
  if (acknowledgeMatch && request.method === "POST") {
    const now = new Date().toISOString()
    const result = await db.prepare("UPDATE alert_events SET status = 'acknowledged', acknowledged_at = ? WHERE event_id = ? AND owner_player_id = ? AND status = 'unread'").bind(now, acknowledgeMatch[1], session.player_id).run()
    if (!(result.meta?.changes ?? 0)) {
      const existing = await db.prepare("SELECT event_id FROM alert_events WHERE event_id = ? AND owner_player_id = ?").bind(acknowledgeMatch[1], session.player_id).first<{ event_id: string }>()
      if (!existing) return jsonResponse({ error: "Alert not found." }, 404, origin)
    }
    return jsonResponse({ acknowledged: true }, 200, origin)
  }
  return jsonResponse({ error: "Automation route not found." }, 404, origin)
}

async function handleUserInsightsRequest(request: Request, env: WorkerEnv, origin: string): Promise<Response | null> {
  const url = new URL(request.url)
  const healthPath = url.pathname === "/api/me/health"
  const historyMatch = url.pathname.match(/^\/api\/me\/companies\/(\d+)\/history$/)
  const rosterPath = url.pathname === "/api/me/member-insights"
  const layoutPath = url.pathname === "/api/me/dashboard-layout"
  const insightStatesPath = url.pathname === "/api/me/insight-states"
  const trainingCalibrationPath = url.pathname === "/api/me/training-calibration"
  if (!healthPath && !historyMatch && !rosterPath && !layoutPath && !insightStatesPath && !trainingCalibrationPath) return null
  const session = await authenticate(request, env)
  if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
  const db = requireDb(env)

  if (trainingCalibrationPath && (request.method === "GET" || request.method === "POST")) {
    const key = "training-calibration"
    await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
    if (request.method === "GET") {
      const row = await db.prepare("SELECT data_json AS dataJson, updated_at AS updatedAt FROM user_page_data WHERE player_id = ? AND page_key = ?")
        .bind(session.player_id, key).first<{ dataJson: string; updatedAt: string }>()
      let profile: unknown = { version: 1, samples: {} }
      try { profile = row?.dataJson ? JSON.parse(row.dataJson) : profile } catch { /* A corrupt private profile falls back to an empty calibration. */ }
      return jsonResponse({ profile, updatedAt: row?.updatedAt ?? null }, 200, origin, { "cache-control": "private, no-store" })
    }

    const rawBody = await request.text()
    if (rawBody.length > 48_000) return jsonResponse({ error: "Training calibration data is too large." }, 413, origin)
    let body: unknown
    try { body = JSON.parse(rawBody) as unknown } catch { return jsonResponse({ error: "Provide a valid training calibration profile." }, 400, origin) }
    const validated = validateTrainingCalibrationProfile(body)
    if (!validated.profile) return jsonResponse({ error: validated.error || "Training calibration profile is invalid." }, 400, origin)
    const profile = validated.profile
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at")
      .bind(session.player_id, key, asJson(profile), now).run()
    return jsonResponse({ saved: true, profile, updatedAt: now }, 200, origin, { "cache-control": "private, no-store" })
  }

  if (healthPath && request.method === "GET") {
    const probeStartedAt = Date.now()
    const checkedAt = new Date().toISOString()
    try {
      const databaseStartedAt = Date.now()
      const nowUtc = new Date()
      const staleBeforeDate = new Date(Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), nowUtc.getUTCDate(), 18, 10, 0, 0))
      if (nowUtc.getTime() < staleBeforeDate.getTime()) staleBeforeDate.setUTCDate(staleBeforeDate.getUTCDate() - 1)
      const staleBefore = staleBeforeDate.toISOString()
      const [summary, rows] = await Promise.all([
        db.prepare("WITH connected AS (SELECT company_id AS companyId FROM companies WHERE player_id = ? UNION SELECT company_id AS companyId FROM company_api_keys WHERE player_id = ?), freshness AS (SELECT c.companyId, MAX(s.fetched_at) AS fetchedAt FROM connected c LEFT JOIN company_snapshots s ON s.player_id = ? AND s.company_id = c.companyId GROUP BY c.companyId) SELECT (SELECT COUNT(*) FROM connected) AS companyCount, (SELECT COUNT(*) FROM company_snapshots WHERE player_id = ?) AS snapshotCount, (SELECT MAX(fetched_at) FROM company_snapshots WHERE player_id = ?) AS latestSnapshotAt, (SELECT COUNT(*) FROM freshness WHERE fetchedAt IS NULL OR fetchedAt < ?) AS staleCompanies").bind(session.player_id, session.player_id, session.player_id, session.player_id, session.player_id, staleBefore).first<Record<string, unknown>>(),
        db.prepare("WITH connected AS (SELECT c.company_id AS companyId, c.company_name AS companyName, c.company_type AS companyType FROM companies c WHERE c.player_id = ? UNION ALL SELECT k.company_id AS companyId, k.company_name AS companyName, k.company_type AS companyType FROM company_api_keys k WHERE k.player_id = ? AND NOT EXISTS (SELECT 1 FROM companies c WHERE c.player_id = k.player_id AND c.company_id = k.company_id)), snapshot_stats AS (SELECT company_id AS companyId, MAX(fetched_at) AS fetchedAt, COUNT(*) AS snapshotCount FROM company_snapshots WHERE player_id = ? GROUP BY company_id) SELECT c.companyId, c.companyName, c.companyType, s.fetchedAt, COALESCE(s.snapshotCount, 0) AS snapshotCount FROM connected c LEFT JOIN snapshot_stats s ON s.companyId = c.companyId ORDER BY s.fetchedAt DESC LIMIT 100").bind(session.player_id, session.player_id, session.player_id).all<Record<string, unknown>>(),
      ])
      const databaseLatencyMs = Date.now() - databaseStartedAt
      const now = Date.now()
      const companies = (rows.results ?? []).map((row) => {
        const timestamp = row.fetchedAt == null ? Number.NaN : Date.parse(String(row.fetchedAt))
        const preciseAgeHours = Number.isFinite(timestamp) ? Math.max(0, (now - timestamp) / 3600000) : null
        const ageHours = preciseAgeHours === null ? null : Math.round(preciseAgeHours * 10) / 10
        return { ...row, ageHours, freshness: preciseAgeHours === null ? "never" : timestamp < Date.parse(staleBefore) ? "stale" : "fresh" }
      })
      return jsonResponse({ checkedAt, worker: { status: "ok", checkedAt, latencyMs: Date.now() - probeStartedAt }, database: { status: "ok", latencyMs: databaseLatencyMs }, summary: { companyCount: Number(summary?.companyCount ?? 0), snapshotCount: Number(summary?.snapshotCount ?? 0), latestSnapshotAt: summary?.latestSnapshotAt ?? null, staleCompanies: Number(summary?.staleCompanies ?? 0) }, companies }, 200, origin)
    } catch {
      return jsonResponse({ checkedAt, worker: { status: "ok", checkedAt, latencyMs: Date.now() - probeStartedAt }, database: { status: "error", latencyMs: Date.now() - probeStartedAt }, summary: { companyCount: 0, snapshotCount: 0, latestSnapshotAt: null, staleCompanies: 0 }, companies: [], error: "The health check could not query dashboard storage." }, 200, origin)
    }
  }

  if (historyMatch && request.method === "GET") {
    const companyId = historyMatch[1]
    const owned = await db.prepare("SELECT company_id AS companyId, company_name AS companyName, company_type AS companyType FROM companies WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, companyId).first<Record<string, unknown>>()
      ?? await db.prepare("SELECT company_id AS companyId, company_name AS companyName, company_type AS companyType FROM company_api_keys WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, companyId).first<Record<string, unknown>>()
    if (!owned) return jsonResponse({ error: "That company is not connected to your account." }, 404, origin)
    const requested = url.searchParams.get("days") || "90"
    const range = ["7", "30", "90", "365", "all"].includes(requested) ? requested : "90"
    const cutoff = range === "all" ? null : new Date(Date.now() - Number(range) * DAY * 1000).toISOString()
    const cutoffSql = cutoff ? " AND fetched_at >= ?" : ""
    // Company reporting dates roll over at 18:00 UTC. Align profile snapshots to the same reporting day used by faction_director_snapshots.
    const historyQuery = db.prepare(`SELECT snapshotId, profileJson, employeesJson, fetchedAt FROM (SELECT snapshot_id AS snapshotId, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt, ROW_NUMBER() OVER (PARTITION BY date(fetched_at, '-18 hours') ORDER BY fetched_at DESC, snapshot_id DESC) AS dayRank FROM company_snapshots WHERE player_id = ? AND company_id = ?${cutoffSql}) WHERE dayRank = 1 ORDER BY fetchedAt ASC LIMIT 2000`)
    const raw = await (cutoff ? historyQuery.bind(session.player_id, companyId, cutoff) : historyQuery.bind(session.player_id, companyId)).all<Record<string, unknown>>()
    const byDay = new Map<string, Record<string, unknown>>()
    for (const row of raw.results ?? []) {
      const profile = parseStoredJson(row.profileJson)
      const employees = parseStoredJson(row.employeesJson)
      const root = companyProfileRoot(profile)
      const income = isRecord(root.income) ? root.income : {}
      const profit = isRecord(root.profit) ? root.profit : {}
      const fetchedAtMs = Date.parse(String(row.fetchedAt ?? ""))
      const day = Number.isFinite(fetchedAtMs) ? new Date(fetchedAtMs - 18 * 60 * 60 * 1000).toISOString().slice(0, 10) : ""
      if (!day) continue
      const reportedDailyProfit = numericField(profit.daily ?? root.daily_profit ?? root.dailyProfit)
      const reportedWeeklyProfit = numericField(profit.weekly ?? root.weekly_profit ?? root.weeklyProfit ?? root.profit_weekly)
      byDay.set(day, { day, fetchedAt: row.fetchedAt, snapshotId: row.snapshotId, dailyIncome: dailyIncomeFromProfile(profile), dailyProfit: reportedDailyProfit, dailyProfitSource: reportedDailyProfit === null ? "incomplete" : "reported", calculatedDailyProfit: null, profitReconciliationDelta: null, weeklyIncome: numericField(income.weekly), reportedWeeklyProfit, rating: ratingFromProfile(profile), employeeCount: rosterCount(employees), employeeCapacity: isRecord(root.employees) ? numericField(root.employees.capacity) : null, advertisingBudget: historicalAdvertisingBudget(profile), employeeWages: historicalEmployeeWages(employees), stockOrderExpense: null, stockQuantity: null })
    }
    const stockCutoffDay = cutoff ? cutoff.slice(0, 10) : null
    const stockQuery = db.prepare(`SELECT snapshot_day AS day, stock_json AS stockJson, snapshot_kind AS snapshotKind, fetched_at AS fetchedAt FROM faction_director_snapshots WHERE player_id = ? AND company_id = ?${stockCutoffDay ? " AND snapshot_day >= ?" : ""} ORDER BY snapshot_day ASC`)
    const stockRaw = await (stockCutoffDay ? stockQuery.bind(session.player_id, companyId, stockCutoffDay) : stockQuery.bind(session.player_id, companyId)).all<{ day: string; stockJson: string | null; snapshotKind: string | null; fetchedAt: string | null }>()
    const stockByDay = new Map<string, number>()
    const stockSourceByDay = new Map<string, { snapshotKind: string | null; fetchedAt: string | null }>()
    for (const row of stockRaw.results ?? []) {
      // Preserve canonical snapshot provenance separately from quantity completeness.
      // A present lock-in with incomplete stock still proves the source but not a total.
      stockSourceByDay.set(row.day, {
        snapshotKind: typeof row.snapshotKind === "string" ? row.snapshotKind : null,
        fetchedAt: typeof row.fetchedAt === "string" ? row.fetchedAt : null,
      })
      if (!row.stockJson) continue
      const stock = parseStoredJson(row.stockJson)
      const stockRows = Array.isArray(stock) ? stock : isRecord(stock) && Array.isArray(stock.stock) ? stock.stock : []
      if (!stockRows.length) continue
      const quantities = stockRows.map((item) => {
        if (!isRecord(item)) return null
        return [item.in_stock, item.quantity, item.amount]
          .find((candidate): candidate is number => typeof candidate === "number" && Number.isFinite(candidate)) ?? null
      })
      // Preserve uncertainty: a partial/restricted stock payload cannot support a reliable total.
      if (quantities.some((quantity) => quantity === null)) continue
      stockByDay.set(row.day, (quantities as number[]).reduce((sum, quantity) => sum + quantity, 0))
    }
    const financialStockQuery = db.prepare(`SELECT day, stockJson FROM (SELECT date(fetched_at, '-18 hours') AS day, stock_json AS stockJson, fetched_at AS fetchedAt, snapshot_id AS snapshotId, ROW_NUMBER() OVER (PARTITION BY date(fetched_at, '-18 hours') ORDER BY fetched_at DESC, snapshot_id DESC) AS dayRank FROM company_financial_snapshots WHERE player_id = ? AND company_id = ?${cutoffSql}) WHERE dayRank = 1 ORDER BY fetchedAt ASC LIMIT 2000`)
    const financialStockRaw = await (cutoff ? financialStockQuery.bind(session.player_id, companyId, cutoff) : financialStockQuery.bind(session.player_id, companyId)).all<{ day: string; stockJson: string | null }>()
    const stockExpensesByDay = new Map<string, number | null>()
    const financialStockQuantityByDay = new Map<string, number>()
    for (const row of financialStockRaw.results ?? []) {
      const stock = parseStoredJson(row.stockJson)
      const stockRows = Array.isArray(stock) ? stock : isRecord(stock) && Array.isArray(stock.stock) ? stock.stock : []
      if (stockRows.length) {
        const quantities = stockRows.map((item) => {
          if (!isRecord(item)) return null
          return [item.in_stock, item.quantity, item.amount]
            .find((candidate): candidate is number => typeof candidate === "number" && Number.isFinite(candidate)) ?? null
        })
        // Use financial history as a fallback only when every stock item has a known quantity.
        if (!quantities.some((quantity) => quantity === null)) {
          financialStockQuantityByDay.set(row.day, (quantities as number[]).reduce((sum, quantity) => sum + quantity, 0))
        }
      }
      stockExpensesByDay.set(row.day, historicalStockOrderExpense(stock))
    }
    for (const point of byDay.values()) {
      const stockSource = stockSourceByDay.get(String(point.day))
      point.stockQuantity = stockByDay.get(String(point.day)) ?? financialStockQuantityByDay.get(String(point.day)) ?? null
      point.stockSnapshotKind = stockSource?.snapshotKind ?? null
      point.stockSnapshotFetchedAt = stockSource?.fetchedAt ?? null
      point.stockOrderExpense = stockExpensesByDay.get(String(point.day)) ?? null
      const hasCompleteProfitInputs = [point.dailyIncome, point.advertisingBudget, point.employeeWages, point.stockOrderExpense]
        .every((value) => typeof value === "number" && Number.isFinite(value))
      if (hasCompleteProfitInputs) {
        const costBasedProfit = Number(point.dailyIncome) - Number(point.advertisingBudget) -
          Number(point.employeeWages) - Number(point.stockOrderExpense)
        point.calculatedDailyProfit = costBasedProfit
        if (typeof point.dailyProfit === "number") {
          if (point.dailyProfitSource === "reported") point.profitReconciliationDelta = point.dailyProfit - costBasedProfit
        } else {
          point.dailyProfit = costBasedProfit
          point.dailyProfitSource = "reconstructed"
        }
      } else if (typeof point.dailyProfit !== "number") {
        point.dailyProfitSource = "incomplete"
      }
    }
    const orderedHistory = Array.from(byDay.values()).sort((a, b) => String(a.day).localeCompare(String(b.day)))
    const rankingCutoffDay = cutoff ? new Date(Date.parse(cutoff) - 18 * 60 * 60 * 1000).toISOString().slice(0, 10) : null
    const factionRankSql = "SELECT reporting_day AS day, faction_id AS factionId, faction_rank AS factionRank, type_rank AS typeRank FROM faction_company_rank_snapshots WHERE player_id = ? AND company_id = ?" + (rankingCutoffDay ? " AND reporting_day >= ?" : "") + " ORDER BY reporting_day ASC"
    const factionRankQuery = db.prepare(factionRankSql)
    const factionRankRows = await (rankingCutoffDay ? factionRankQuery.bind(session.player_id, companyId, rankingCutoffDay) : factionRankQuery.bind(session.player_id, companyId)).all<{ day: string; factionId: string; factionRank: number; typeRank: number }>()
    const factionRanksByDay = new Map((factionRankRows.results ?? []).map((row) => [row.day, row]))
    for (const point of orderedHistory) {
      const factionRank = factionRanksByDay.get(String(point.day))
      if (factionRank) { point.factionRank = factionRank.factionRank; point.factionTypeRank = factionRank.typeRank; point.factionRankSource = "persisted-daily-faction-ranking" }
    }
    const history = withRollingWeeklyProfit(orderedHistory as Array<Record<string, unknown> & DailyProfitHistoryPoint>)
    const first = history[0] ?? null, latest = history.at(-1) ?? null
    const delta = (key: string) => first && latest && typeof first[key] === "number" && typeof latest[key] === "number" ? Number(latest[key]) - Number(first[key]) : null
    const percent = (key: string) => first && latest && typeof first[key] === "number" && typeof latest[key] === "number" && Number(first[key]) !== 0 ? Math.round((Number(latest[key]) - Number(first[key])) / Number(first[key]) * 1000) / 10 : null
    return jsonResponse({ company: owned, range, history, summary: { snapshotCount: history.length, firstSnapshotAt: first?.fetchedAt ?? null, latestSnapshotAt: latest?.fetchedAt ?? null, dailyIncomeChange: delta("dailyIncome"), dailyIncomeChangePercent: percent("dailyIncome"), weeklyIncomeChange: delta("weeklyIncome"), ratingChange: delta("rating"), employeeCountChange: delta("employeeCount") } }, 200, origin)
  }

  if (rosterPath && request.method === "GET") {
    const requestedCompany = url.searchParams.get("companyId") || ""
    const requestedOwner = url.searchParams.get("ownerPlayerId") || ""
    const ownedCompany = requestedOwner ? null : requestedCompany
      ? await db.prepare("SELECT player_id AS playerId, company_id AS companyId, company_name AS companyName, company_type AS companyType, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt, 1 AS shareTrendData FROM companies WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, requestedCompany).first<Record<string, unknown>>()
      : await db.prepare("SELECT player_id AS playerId, company_id AS companyId, company_name AS companyName, company_type AS companyType, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt, 1 AS shareTrendData FROM companies WHERE player_id = ? ORDER BY fetched_at DESC LIMIT 1").bind(session.player_id).first<Record<string, unknown>>()
    const company = ownedCompany ?? (requestedOwner
      ? await db.prepare("SELECT c.player_id AS playerId, c.company_id AS companyId, c.company_name AS companyName, c.company_type AS companyType, c.profile_json AS profileJson, c.employees_json AS employeesJson, c.fetched_at AS fetchedAt, s.share_trend_data AS shareTrendData FROM companies c JOIN company_sharing_recipients s ON s.owner_player_id = c.player_id WHERE s.recipient_player_id = ? AND s.owner_player_id = ? AND c.company_id = ? AND s.share_employee_data = 1 LIMIT 1").bind(session.player_id, requestedOwner, requestedCompany).first<Record<string, unknown>>()
      : requestedCompany
        ? await db.prepare("SELECT c.player_id AS playerId, c.company_id AS companyId, c.company_name AS companyName, c.company_type AS companyType, c.profile_json AS profileJson, c.employees_json AS employeesJson, c.fetched_at AS fetchedAt, s.share_trend_data AS shareTrendData FROM companies c JOIN company_sharing_recipients s ON s.owner_player_id = c.player_id WHERE s.recipient_player_id = ? AND c.company_id = ? AND s.share_employee_data = 1 LIMIT 1").bind(session.player_id, requestedCompany).first<Record<string, unknown>>()
        : await db.prepare("SELECT c.player_id AS playerId, c.company_id AS companyId, c.company_name AS companyName, c.company_type AS companyType, c.profile_json AS profileJson, c.employees_json AS employeesJson, c.fetched_at AS fetchedAt, s.share_trend_data AS shareTrendData FROM companies c JOIN company_sharing_recipients s ON s.owner_player_id = c.player_id WHERE s.recipient_player_id = ? AND s.share_employee_data = 1 ORDER BY c.fetched_at DESC LIMIT 1").bind(session.player_id).first<Record<string, unknown>>())
    if (!company) return jsonResponse({ company: null, roster: [], summary: null, message: requestedCompany ? "Roster data is unavailable or has not been shared with your account." : "Connect a company or ask its director to share employee data to see roster insights." }, 200, origin)
    const canReadHistory = String(company.playerId ?? session.player_id) === session.player_id || Number(company.shareTrendData) === 1
    const profile = parseStoredJson(company.profileJson), rawEmployees = employeesFromPayload(parseStoredJson(company.employeesJson))
    const root = companyProfileRoot(profile), profileEmployees = isRecord(root.employees) ? root.employees : {}
    const roster = rawEmployees.map((employee) => {
      const position = isRecord(employee.position) ? employee.position : {}
      const stats = isRecord(employee.stats) ? employee.stats : {}
      const effectiveness = isRecord(employee.effectiveness) ? employee.effectiveness : {}
      const status = isRecord(employee.status) ? employee.status : {}
      const lastAction = isRecord(employee.last_action) ? employee.last_action : {}
      return { id: String(employee.id ?? ""), name: typeof employee.name === "string" ? employee.name : "Unknown employee", position: typeof position.name === "string" ? position.name : "Unknown position", daysInCompany: numericField(employee.days_in_company), manualLabor: numericField(stats.manual_labor ?? stats.MAN), intelligence: numericField(stats.intelligence ?? stats.INT), endurance: numericField(stats.endurance ?? stats.END), wage: numericField(employee.wage), effectiveness: numericField(effectiveness.total), addictionEffectiveness: numericField(effectiveness.addiction), inactivityEffectiveness: numericField(effectiveness.inactivity), status: typeof status.description === "string" ? status.description : typeof status.state === "string" ? status.state : null, lastAction: typeof lastAction.relative === "string" ? lastAction.relative : typeof lastAction.status === "string" ? lastAction.status : null }
    }).sort((a, b) => a.position.localeCompare(b.position) || a.name.localeCompare(b.name))
    const average = (key: "manualLabor" | "intelligence" | "endurance" | "effectiveness") => { const values = roster.map((item) => item[key]).filter((value): value is number => typeof value === "number" && Number.isFinite(value)); return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null }
    const wages = roster.map((item) => item.wage).filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    const snapshots = canReadHistory ? await db.prepare("SELECT COUNT(*) AS count, MIN(fetched_at) AS firstAt, MAX(fetched_at) AS latestAt FROM company_snapshots WHERE player_id = ? AND company_id = ?").bind(String(company.playerId ?? session.player_id), String(company.companyId)).first<Record<string, unknown>>() : null
    const positions = new Map<string, number>(); for (const employee of roster) positions.set(employee.position, (positions.get(employee.position) ?? 0) + 1)
    return jsonResponse({ company: { companyId: company.companyId, companyName: company.companyName, companyType: company.companyType, fetchedAt: company.fetchedAt, employeesHired: numericField(profileEmployees.hired), employeeCapacity: numericField(profileEmployees.capacity) }, roster, summary: { rosterCount: roster.length, employeeCapacity: numericField(profileEmployees.capacity), averageManualLabor: average("manualLabor"), averageIntelligence: average("intelligence"), averageEndurance: average("endurance"), averageEffectiveness: average("effectiveness"), knownStatsCount: roster.filter((item) => item.manualLabor !== null && item.intelligence !== null && item.endurance !== null).length, knownWageCount: wages.length, totalKnownWages: wages.reduce((sum, value) => sum + value, 0), positions: Array.from(positions, ([position, count]) => ({ position, count })).sort((a, b) => b.count - a.count || a.position.localeCompare(b.position)), snapshotCount: Number(snapshots?.count ?? 0), firstSnapshotAt: snapshots?.firstAt ?? null, latestSnapshotAt: snapshots?.latestAt ?? null } }, 200, origin)
  }

  if (insightStatesPath && (request.method === "GET" || request.method === "POST")) {
    const companyId = positiveId(url.searchParams.get("companyId"))
    if (!companyId) return jsonResponse({ error: "Provide a valid connected company ID." }, 400, origin)
    const owned = await db.prepare("SELECT company_id AS companyId FROM companies WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, companyId).first<Record<string, unknown>>()
      ?? await db.prepare("SELECT company_id AS companyId FROM company_api_keys WHERE player_id = ? AND company_id = ? LIMIT 1").bind(session.player_id, companyId).first<Record<string, unknown>>()
    if (!owned) return jsonResponse({ error: "That company is not connected to your account." }, 404, origin)
    await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
    const key = `insight-states:${companyId}`
    if (request.method === "GET") {
      const row = await db.prepare("SELECT data_json AS dataJson, updated_at AS updatedAt FROM user_page_data WHERE player_id = ? AND page_key = ?").bind(session.player_id, key).first<Record<string, unknown>>()
      let states: unknown = {}; try { states = row?.dataJson ? JSON.parse(String(row.dataJson)) : {} } catch { states = {} }
      return jsonResponse({ states: isRecord(states) ? states : {}, updatedAt: row?.updatedAt ?? null }, 200, origin, { "cache-control": "no-store" })
    }
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body) || !isRecord(body.states)) return jsonResponse({ error: "Provide a valid insight state object." }, 400, origin)
    const entries = Object.entries(body.states)
    if (entries.length > 100) return jsonResponse({ error: "Too many insight states. Limit is 100 per company." }, 400, origin)
    const states: Record<string, { status: string; updatedAt: string }> = {}
    const allowedStatuses = new Set(["open", "monitoring", "resolved", "dismissed"])
    for (const [id, value] of entries) {
      if (!id || id.length > 500 || !isRecord(value) || typeof value.status !== "string" || !allowedStatuses.has(value.status)) return jsonResponse({ error: "An insight state has an invalid ID or status." }, 400, origin)
      const updatedAt = typeof value.updatedAt === "string" && !Number.isNaN(Date.parse(value.updatedAt)) ? value.updatedAt : new Date().toISOString()
      states[id] = { status: value.status, updatedAt }
    }
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at").bind(session.player_id, key, asJson(states), now).run()
    return jsonResponse({ saved: true, states, updatedAt: now }, 200, origin, { "cache-control": "no-store" })
  }

  if (layoutPath && (request.method === "GET" || request.method === "POST")) {
    await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
    const key = "dashboard-layout"
    const allowed = new Set(["company-health", "income-performance", "roster-overview", "recent-trends", "actionable-insights", "automation-status", "alerts", "rankings"])
    if (request.method === "GET") {
      const row = await db.prepare("SELECT data_json AS dataJson, updated_at AS updatedAt FROM user_page_data WHERE player_id = ? AND page_key = ?").bind(session.player_id, key).first<Record<string, unknown>>()
      let layout: unknown = null; try { layout = row?.dataJson ? JSON.parse(String(row.dataJson)) : null } catch { layout = null }
      return jsonResponse({ layout, updatedAt: row?.updatedAt ?? null }, 200, origin)
    }
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body) || !Array.isArray(body.widgets) || body.widgets.length > 8) return jsonResponse({ error: "Provide a valid dashboard widget layout." }, 400, origin)
    const rawPreferences = isRecord(body.dashboardPreferences) ? body.dashboardPreferences : {}
    const dashboardPreferences = {
      density: rawPreferences.density === "compact" ? "compact" : "comfortable",
      contentWidth: rawPreferences.contentWidth === "wide" ? "wide" : "standard",
    }
    const seen = new Set<string>(), widgets: { id: string; visible: boolean; order: number }[] = []
    for (const [index, value] of body.widgets.entries()) {
      if (!isRecord(value) || typeof value.id !== "string" || !allowed.has(value.id) || seen.has(value.id)) return jsonResponse({ error: "The layout contains an unknown or duplicate widget." }, 400, origin)
      seen.add(value.id); widgets.push({ id: value.id, visible: value.visible !== false, order: index })
    }
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at").bind(session.player_id, key, asJson({ widgets, dashboardPreferences }), now).run()
    return jsonResponse({ saved: true, layout: { widgets, dashboardPreferences }, updatedAt: now }, 200, origin)
  }
  return jsonResponse({ error: "Insights route not found." }, 404, origin)
}

function organizationRoleIsAdmin(value: unknown): value is "owner" | "admin" {
  return value === "owner" || value === "admin"
}

async function loadOrganizationScope(
  env: WorkerEnv,
  factionId: string,
): Promise<{
  organizationId: string
  organizationName: string
  organizationType: string
  factionId: string
  factionName: string
} | null> {
  return requireDb(env).prepare(
    "SELECT o.organization_id AS organizationId, o.organization_name AS organizationName, o.organization_type AS organizationType, f.faction_id AS factionId, f.faction_name AS factionName FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id WHERE f.faction_id = ? AND f.status = 'active' AND o.status = 'active' LIMIT 1",
  ).bind(factionId).first<{
    organizationId: string
    organizationName: string
    organizationType: string
    factionId: string
    factionName: string
  }>()
}

async function handleOrganizationRequest(
  request: Request,
  env: WorkerEnv,
  origin: string,
  verifiedSession?: Session | null,
): Promise<Response | null> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith("/api/organization/")) return null
  const session = verifiedSession === undefined ? await authenticate(request, env) : verifiedSession
  if (!session) return jsonResponse({ error: "An active dashboard session is required." }, 401, origin)
  const factionId = String(session.faction_id ?? "")
  if (!/^[1-9]\d*$/.test(factionId)) return jsonResponse({ error: "Your Torn faction membership could not be verified." }, 403, origin)
  const db = requireDb(env)
  const scope = await loadOrganizationScope(env, factionId)
  const actorIsGlobalAdmin = Number(session.is_admin) === 1
  const role = session.organization_role === "owner" || session.organization_role === "admin"
    ? session.organization_role
    : null
  const actorCanManage = actorIsGlobalAdmin || role !== null
  const currentFactionPosition = typeof session.faction_position === "string" ? session.faction_position : null
  const actorCanExportFaction = hasRecentlyVerifiedFactionExportPosition(currentFactionPosition, session.faction_position_verified_at)
  const actorCanExportOrganization = actorCanManage || actorCanExportFaction

  const contextPayload = async () => {
    if (!scope) {
      const player = await db.prepare(
        "SELECT player_name AS playerName FROM players WHERE player_id = ?",
      ).bind(session.player_id).first<{ playerName: string }>()
      return {
        setupRequired: true,
        currentFaction: {
          factionId,
          factionName: session.faction_name || ("Faction #" + factionId),
          signedInPlayerId: session.player_id,
          signedInPlayerName: player?.playerName || session.player_name,
        },
        organization: null,
        role: null,
        canManage: false,
        canExportData: false,
        exportScope: null,
        factions: [],
        administrators: [],
      }
    }
    const [factions, administrators, counts] = await Promise.all([
      db.prepare(
        "SELECT f.faction_id AS factionId, f.faction_name AS factionName, f.relationship, f.status, f.added_at AS addedAt, p.player_name AS addedByName, (SELECT COUNT(*) FROM faction_membership_intervals mi WHERE mi.faction_id = f.faction_id AND mi.left_observed_at IS NULL) AS rosterMembers, (SELECT COUNT(*) FROM faction_tornstats_snapshots ts WHERE ts.faction_id = f.faction_id AND ts.status = 'completed') AS tornStatsSnapshots FROM organization_factions f LEFT JOIN players p ON p.player_id = f.added_by WHERE f.organization_id = ? AND f.status != 'removed' ORDER BY CASE WHEN f.relationship = 'primary' THEN 0 ELSE 1 END, f.faction_name COLLATE NOCASE",
      ).bind(scope.organizationId).all<Record<string, unknown>>(),
      db.prepare(
        "SELECT m.player_id AS playerId, p.player_name AS playerName, m.organization_role AS role, m.granted_at AS grantedAt, grantor.player_name AS grantedByName FROM organization_members m JOIN players p ON p.player_id = m.player_id LEFT JOIN players grantor ON grantor.player_id = m.granted_by WHERE m.organization_id = ? AND m.revoked_at IS NULL ORDER BY CASE WHEN m.organization_role = 'owner' THEN 0 ELSE 1 END, p.player_name COLLATE NOCASE",
      ).bind(scope.organizationId).all<Record<string, unknown>>(),
      db.prepare(
        "SELECT (SELECT COUNT(*) FROM faction_tornstats_snapshots WHERE faction_id = ? AND status = 'completed') AS tornStatsSnapshots, (SELECT MAX(captured_at) FROM faction_tornstats_snapshots WHERE faction_id = ? AND status = 'completed') AS lastTornStatsAt",
      ).bind(factionId, factionId).first<Record<string, unknown>>(),
    ])
    return {
      setupRequired: false,
      currentFaction: { factionId: scope.factionId, factionName: scope.factionName },
      organization: {
        organizationId: scope.organizationId,
        organizationName: scope.organizationName,
        organizationType: scope.organizationType,
      },
      role: role || (actorIsGlobalAdmin ? "global_admin" : null),
      canManage: actorCanManage,
      canExportData: actorCanExportOrganization || actorCanExportFaction,
      exportScope: actorCanExportOrganization ? "organization" : actorCanExportFaction ? "faction" : null,
      factionPosition: currentFactionPosition,
      factions: actorCanExportOrganization ? factions.results ?? [] : (factions.results ?? []).filter((faction) => String(faction.factionId) === factionId),
      administrators: actorCanManage ? administrators.results ?? [] : [],
      featureHealth: {
        factionWeekly: {
          available: factionId === NAUGHTY_SOULS_FACTION_ID,
          note: factionId === NAUGHTY_SOULS_FACTION_ID
            ? "Legacy public counters and archived weekly reports are active for Naughty Souls. TornStats snapshots are also stored by faction."
            : "TornStats CORE snapshots are faction-scoped. Legacy public counters and finalized weekly report history are still limited to Naughty Souls.",
        },
        factionCompanyRankings: {
          available: factionId === NAUGHTY_SOULS_FACTION_ID,
          note: factionId === NAUGHTY_SOULS_FACTION_ID
            ? "Daily company directory and global type rankings are active for Naughty Souls."
            : "Legacy faction company directory and global type rankings are still limited to Naughty Souls.",
        },
        companyWorkspace: { available: true, note: "Company connections remain member-owned and are isolated by Torn player ID." },
        trainingCalculator: { available: true, note: "The Training Calculator is available in the member portal; its inputs and personal calculations are not faction-shared." },
        halloween: {
          available: true,
          note: "The Halloween workspace is member-private; each member sees only their own event records.",
        },
        christmasTown: {
          available: true,
          note: "The Christmas Town workspace is member-private; each member sees only their own event records.",
        },
        gymTraining: {
          available: true,
          note: "Gym training history is member-private and is never aggregated or exposed to organization administrators.",
        },
        tornStats: {
          configured: Boolean(await loadOrganizationCredential(env, factionId, "tornstats").catch(() => null)
            || (factionId === NAUGHTY_SOULS_FACTION_ID && env.TORNSTATS_API_KEY?.trim())),
          snapshots: Number(counts?.tornStatsSnapshots ?? 0),
          lastCapturedAt: counts?.lastTornStatsAt ?? null,
        },
      },
    }
  }

  if (url.pathname === "/api/organization/context" && request.method === "GET") {
    return jsonResponse(await contextPayload(), 200, origin, { "cache-control": "private, no-store" })
  }

  if (url.pathname === "/api/organization/export" && request.method === "GET") {
    if (!scope) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
    if (!actorCanExportOrganization && !actorCanExportFaction) {
      await writeAdminAudit(env, session, "organization.data_export_denied", "organization", scope.organizationId, "denied", "A faction member without a leadership or staff position attempted to export faction data.")
      return jsonResponse({ error: "Faction leader, admin, or staff access is required to export faction data." }, 403, origin)
    }
    const format = (url.searchParams.get("format") || "json").trim().toLowerCase()
    if (format !== "json" && format !== "csv") return jsonResponse({ error: "Choose CSV or JSON export format." }, 400, origin)
    try {
      const exportScope = actorCanExportOrganization ? "organization" as const : "faction" as const
      const factionRows = actorCanExportOrganization
        ? await db.prepare("SELECT faction_id AS factionId, faction_name AS factionName, relationship FROM organization_factions WHERE organization_id = ? AND status = 'active' ORDER BY CASE WHEN relationship = 'primary' THEN 0 ELSE 1 END, faction_name COLLATE NOCASE").bind(scope.organizationId).all<{ factionId: string; factionName: string; relationship: string }>()
        : { results: [{ factionId: scope.factionId, factionName: scope.factionName, relationship: "current" }] }
      const factionMetadata = factionRows.results ?? []
      const exportFactionIds = factionMetadata.map((row) => String(row.factionId)).filter((id) => /^[1-9]\d*$/.test(id))
      if (!exportFactionIds.length) return jsonResponse({ error: "No active factions are available for this export." }, 404, origin)
      // Query the active organization faction set directly instead of binding one
      // placeholder per sister faction. Alliances may have more factions than a
      // provider's SQL parameter limit without losing export coverage.
      const activeOrganizationFactionFilter = "(SELECT faction_id FROM organization_factions WHERE organization_id = ? AND status = 'active')"
      const [
        membershipRows, rosterRows, rosterMemberRows, weeklyReportRows, weeklyResultRows,
        directoryRows, liveStatusRows, performanceStateRows, tornStatsStateRows,
        companyRankingRows, directorySyncRows, factionStatsRows, factionStatsStateRows,
        weeklyStarCountRows, memberStatRows, gymEnergyRows, battleStatRows, rankedWarRows,
        weeklyBoundaryRows,
      ] = await Promise.all([
        db.prepare("SELECT faction_id AS factionId, interval_id AS intervalId, user_id AS userId, member_name AS memberName, position, level, days_in_faction AS daysInFaction, estimated_joined_at AS estimatedJoinedAt, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, first_seen_at, user_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT snapshot_id AS snapshotId, run_id AS runId, faction_id AS factionId, captured_at AS capturedAt, scheduled_at AS scheduledAt, member_count AS memberCount, response_version AS responseVersion, ROW_NUMBER() OVER (PARTITION BY faction_id ORDER BY captured_at DESC, run_id DESC) AS sampleRank FROM faction_roster_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT snapshotId, runId, factionId, capturedAt, scheduledAt, memberCount, responseVersion FROM ranked WHERE sampleRank <= 180 ORDER BY factionId, capturedAt DESC").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT faction_id AS factionId, run_id AS runId, ROW_NUMBER() OVER (PARTITION BY faction_id ORDER BY captured_at DESC, run_id DESC) AS sampleRank FROM faction_roster_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT m.snapshot_id AS snapshotId, m.run_id AS runId, m.faction_id AS factionId, m.user_id AS userId, m.captured_at AS capturedAt, m.name, m.position, m.level, m.days_in_faction AS daysInFaction, m.last_action_status AS lastActionStatus, m.last_action_timestamp AS lastActionTimestamp, m.last_action_relative AS lastActionRelative, m.status_description AS statusDescription, m.status_details AS statusDetails, m.status_state AS statusState, m.status_until AS statusUntil, m.status_color AS statusColor, m.is_revivable AS isRevivable, m.revive_setting AS reviveSetting, m.is_on_wall AS isOnWall, m.is_in_oc AS isInOc, m.has_early_discharge AS hasEarlyDischarge FROM faction_member_roster_snapshots m JOIN ranked r ON r.factionId = m.faction_id AND r.runId = m.run_id WHERE r.sampleRank <= 180 ORDER BY m.faction_id, m.captured_at DESC, m.user_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, week_start_at AS weekStartAt, week_end_at AS weekEndAt, report_status AS status, stats_start_captured_at AS statsStartCapturedAt, stats_end_captured_at AS statsEndCapturedAt, gym_start_captured_at AS gymStartCapturedAt, gym_end_captured_at AS gymEndCapturedAt, member_count AS memberCount, complete_member_count AS completeMemberCount, summary_json AS summaryJson, finalized_at AS finalizedAt, created_at AS createdAt FROM faction_weekly_reports WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, week_start_at DESC").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, week_start_at AS weekStartAt, user_id AS userId, member_name AS memberName, position, level, participation, result_status AS status, metrics_json AS metricsJson, starting_networth AS startingNetworth, ending_networth AS endingNetworth, gym_energy AS gymEnergy, known_metric_count AS knownMetricCount, anomaly_metrics_json AS anomalyMetricsJson, baseline_captured_at AS baselineCapturedAt, ending_captured_at AS endingCapturedAt, ending_is_boundary AS endingIsBoundary, gym_baseline_captured_at AS gymBaselineCapturedAt, gym_ending_captured_at AS gymEndingCapturedAt, gym_ending_is_boundary AS gymEndingIsBoundary FROM faction_weekly_member_results WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, week_start_at DESC, member_name COLLATE NOCASE, user_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT player_id AS playerId, player_name AS playerName, faction_id AS factionId, checked_at AS checkedAt, is_director AS isDirector, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, company_rating AS companyRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, updated_at AS updatedAt FROM faction_member_cache WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, is_director DESC, weekly_income DESC, player_name COLLATE NOCASE").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, captured_at AS capturedAt, member_count AS memberCount, members_json AS membersJson FROM faction_live_member_status_cache WHERE faction_id IN " + activeOrganizationFactionFilter + "").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, collection_kind AS collectionKind, last_success_at AS lastSuccessAt, last_run_id AS lastRunId, updated_at AS updatedAt FROM faction_performance_collection_state WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, collection_kind").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, last_success_at AS lastSuccessAt, last_run_id AS lastRunId, updated_at AS updatedAt FROM faction_tornstats_collection_state WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT reporting_day AS reportingDay, faction_id AS factionId, company_id AS companyId, player_id AS playerId, member_checked_at AS memberCheckedAt, director_name AS directorName, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, faction_rank AS factionRank, type_rank AS typeRank, star_rating AS starRating, weekly_income AS weeklyIncome, daily_income AS dailyIncome, source_fetched_at AS sourceFetchedAt, captured_at AS capturedAt, source FROM faction_company_rank_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + " AND reporting_day >= date('now', '-365 days') ORDER BY faction_id, reporting_day DESC, faction_rank").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, checked_at AS checkedAt, member_count AS memberCount, processed_count AS processedCount, pending_count AS pendingCount, invalid_member_count AS invalidMemberCount, complete FROM faction_directory_sync_state WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT snapshot_id AS snapshotId, run_id AS runId, faction_id AS factionId, captured_at AS capturedAt, scheduled_at AS scheduledAt, stats_json AS statsJson, missing_stat_names_json AS missingStatNamesJson, unexpected_stat_names_json AS unexpectedStatNamesJson, returned_stat_count AS returnedStatCount, response_version AS responseVersion, ROW_NUMBER() OVER (PARTITION BY faction_id ORDER BY captured_at DESC, snapshot_id DESC) AS sampleRank FROM faction_stats_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT snapshotId, runId, factionId, capturedAt, scheduledAt, statsJson, missingStatNamesJson, unexpectedStatNamesJson, returnedStatCount, responseVersion FROM ranked WHERE sampleRank <= 365 ORDER BY factionId, capturedAt DESC").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, last_success_at AS lastSuccessAt, last_run_id AS lastRunId, last_error AS lastError, updated_at AS updatedAt FROM faction_stats_collection_state WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, week_key AS weekKey, star_rating AS starRating, company_count AS companyCount, captured_at AS capturedAt FROM faction_star_weekly_counts WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, week_key DESC, star_rating").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT snapshot_id AS snapshotId, run_id AS runId, faction_id AS factionId, user_id AS userId, captured_at AS capturedAt, scheduled_at AS scheduledAt, response_variant AS responseVariant, collection_status AS collectionStatus, xantaken, lsdtaken, drugsused, overdosed, alcoholused, boostersused, energydrinkused, refills, statenhancersused, networth, cantaken, exttaken, kettaken, opitaken, shrtaken, spetaken, pcptaken, victaken, missing_metrics_json AS missingMetricsJson, torn_error_code AS tornErrorCode, ROW_NUMBER() OVER (PARTITION BY faction_id, user_id ORDER BY captured_at DESC, snapshot_id DESC) AS sampleRank FROM faction_member_stat_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT snapshotId, runId, factionId, userId, capturedAt, scheduledAt, responseVariant, collectionStatus, xantaken, lsdtaken, drugsused, overdosed, alcoholused, boostersused, energydrinkused, refills, statenhancersused, networth, cantaken, exttaken, kettaken, opitaken, shrtaken, spetaken, pcptaken, victaken, missingMetricsJson, tornErrorCode FROM ranked WHERE sampleRank <= 180 ORDER BY factionId, capturedAt DESC, userId").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT snapshot_id AS snapshotId, run_id AS runId, faction_id AS factionId, user_id AS userId, captured_at AS capturedAt, gym_energy_total AS gymEnergyTotal, in_faction AS inFaction, collection_status AS collectionStatus, ROW_NUMBER() OVER (PARTITION BY faction_id, user_id ORDER BY captured_at DESC, snapshot_id DESC) AS sampleRank FROM faction_gym_energy_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT snapshotId, runId, factionId, userId, capturedAt, gymEnergyTotal, inFaction, collectionStatus FROM ranked WHERE sampleRank <= 180 ORDER BY factionId, capturedAt DESC, userId").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("WITH ranked AS (SELECT snapshot_id AS snapshotId, run_id AS runId, faction_id AS factionId, boundary_at AS boundaryAt, user_id AS userId, member_name AS memberName, strength, defense, speed, dexterity, total, spy_type AS spyType, spy_difference AS spyDifference, spy_timestamp_seconds AS spyTimestampSeconds, spy_age_seconds AS spyAgeSeconds, personal_stats_timestamp_seconds AS personalStatsTimestampSeconds, personal_stats_count AS personalStatsCount, collected_at AS collectedAt, collection_status AS collectionStatus, error_status AS errorStatus, ROW_NUMBER() OVER (PARTITION BY faction_id, user_id ORDER BY boundary_at DESC, snapshot_id DESC) AS sampleRank FROM faction_battle_stat_snapshots WHERE faction_id IN " + activeOrganizationFactionFilter + ") SELECT snapshotId, runId, factionId, boundaryAt, userId, memberName, strength, defense, speed, dexterity, total, spyType, spyDifference, spyTimestampSeconds, spyAgeSeconds, personalStatsTimestampSeconds, personalStatsCount, collectedAt, collectionStatus, errorStatus FROM ranked WHERE sampleRank <= 52 ORDER BY factionId, boundaryAt DESC, userId").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, wars_json AS warsJson, member_count AS memberCount, war_count AS warCount, captured_at AS capturedAt, cache_status AS cacheStatus, last_error AS lastError FROM faction_ranked_war_cache WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id").bind(scope.organizationId).all<OrganizationExportRecord>(),
        db.prepare("SELECT faction_id AS factionId, boundary_at AS boundaryAt, stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId, battle_stats_run_id AS battleStatsRunId, created_at AS createdAt FROM faction_weekly_boundary_runs WHERE faction_id IN " + activeOrganizationFactionFilter + " ORDER BY faction_id, boundary_at DESC").bind(scope.organizationId).all<OrganizationExportRecord>(),
      ])

      const factionsById = new Map<string, OrganizationDataExportFaction>(factionMetadata.map((row) => [String(row.factionId), {
        factionId: String(row.factionId), factionName: String(row.factionName), relationship: String(row.relationship),
        membershipIntervals: [], rosterSnapshots: [], rosterMembers: [], weeklyReports: [], weeklyMemberResults: [],
        companyDirectory: [], companyRankingSnapshots: [], companyDirectorySyncState: [], factionStatsSnapshots: [],
        factionStatsCollectionState: [], weeklyStarCounts: [], memberStatSnapshots: [], gymEnergySnapshots: [],
        battleStatsSnapshots: [], rankedWarCache: null, weeklyBoundaryRuns: [], liveMemberStatus: null,
        performanceCollectionState: [], tornStatsCollectionState: [],
      }]))
      const addRows = (rows: OrganizationExportRecord[] | undefined, key: "membershipIntervals" | "rosterSnapshots" | "rosterMembers" | "weeklyReports" | "weeklyMemberResults" | "companyDirectory" | "companyRankingSnapshots" | "companyDirectorySyncState" | "factionStatsSnapshots" | "factionStatsCollectionState" | "weeklyStarCounts" | "memberStatSnapshots" | "gymEnergySnapshots" | "battleStatsSnapshots" | "weeklyBoundaryRuns" | "performanceCollectionState" | "tornStatsCollectionState") => {
        for (const row of rows ?? []) {
          const faction = factionsById.get(String(row.factionId ?? ""))
          if (faction) faction[key].push(row)
        }
      }
      addRows(membershipRows.results, "membershipIntervals")
      addRows(rosterRows.results, "rosterSnapshots")
      addRows(rosterMemberRows.results, "rosterMembers")
      addRows(weeklyReportRows.results, "weeklyReports")
      addRows(weeklyResultRows.results, "weeklyMemberResults")
      addRows(directoryRows.results, "companyDirectory")
      addRows(companyRankingRows.results, "companyRankingSnapshots")
      addRows(directorySyncRows.results, "companyDirectorySyncState")
      addRows(factionStatsStateRows.results, "factionStatsCollectionState")
      addRows(weeklyStarCountRows.results, "weeklyStarCounts")
      addRows(memberStatRows.results, "memberStatSnapshots")
      addRows(gymEnergyRows.results, "gymEnergySnapshots")
      addRows(battleStatRows.results, "battleStatsSnapshots")
      addRows(performanceStateRows.results, "performanceCollectionState")
      addRows(tornStatsStateRows.results, "tornStatsCollectionState")
      for (const row of factionStatsRows.results ?? []) {
        const faction = factionsById.get(String(row.factionId ?? ""))
        if (!faction) continue
        let stats: unknown = null
        let missingStatNames: unknown = []
        let unexpectedStatNames: unknown = []
        try { stats = JSON.parse(String(row.statsJson ?? "null")) as unknown } catch { /* Keep the aggregate row even if an optional JSON field is corrupt. */ }
        try { missingStatNames = JSON.parse(String(row.missingStatNamesJson ?? "[]")) as unknown } catch { /* Leave empty fallback. */ }
        try { unexpectedStatNames = JSON.parse(String(row.unexpectedStatNamesJson ?? "[]")) as unknown } catch { /* Leave empty fallback. */ }
        faction.factionStatsSnapshots.push({ ...row, stats, missingStatNames, unexpectedStatNames })
      }
      for (const row of rankedWarRows.results ?? []) {
        const faction = factionsById.get(String(row.factionId ?? ""))
        if (!faction) continue
        let wars: unknown = []
        try { wars = JSON.parse(String(row.warsJson ?? "[]")) as unknown } catch { /* Preserve status/timestamp if the cached matrix is corrupt. */ }
        faction.rankedWarCache = {
          memberCount: row.memberCount, warCount: row.warCount, capturedAt: row.capturedAt,
          cacheStatus: row.cacheStatus, lastError: row.lastError, wars,
        }
      }
      addRows(weeklyBoundaryRows.results, "weeklyBoundaryRuns")
      for (const row of liveStatusRows.results ?? []) {
        const faction = factionsById.get(String(row.factionId ?? ""))
        if (!faction) continue
        let members: unknown[] = []
        try {
          const parsed = JSON.parse(String(row.membersJson ?? "[]")) as unknown
          if (Array.isArray(parsed)) members = parsed
        } catch { /* A corrupt live cache must not prevent the rest of the export. */ }
        faction.liveMemberStatus = {
          capturedAt: typeof row.capturedAt === "string" ? row.capturedAt : null,
          memberCount: Number(row.memberCount ?? members.length),
          members,
        }
      }

      const exportedAt = new Date().toISOString()
      const payload = {
        format: "nfp-organization-data-export" as const,
        version: 1 as const,
        exportedAt,
        exportScope,
        organization: {
          id: scope.organizationId,
          name: scope.organizationName,
          type: scope.organizationType === "alliance" ? "alliance" as const : "faction" as const,
        },
        exportedBy: {
          playerId: session.player_id,
          playerName: session.player_name,
          factionId,
          factionPosition: currentFactionPosition,
          organizationRole: role || (actorIsGlobalAdmin ? "global_admin" : null),
        },
        factions: Array.from(factionsById.values()),
        exclusions: [
          "Torn and TornStats API credentials, encrypted credential material, member API keys, and dashboard sessions.",
          "Private live bars, cooldowns, detailed networth, and other member-private live snapshots.",
          "Member-owned company stock, employee records, and private company history snapshots.",
          "Member-private Halloween, Christmas Town, and gym-training event/log histories.",
        ],
        historyNotes: [
          "Faction Activity roster history contains the latest 180 completed roster snapshots per faction, matching the portal's bounded history window.",
          "Completed weekly report metadata and member results include all retained faction-scoped rows.",
          "Faction company ranking history covers the latest 365 reporting days; company directory rows contain summary fields only.",
          "Faction member-stat and gym-energy snapshots contain the latest 180 observations per member; normalized battle-stat estimates contain the latest 52 weekly boundaries per member. Raw member personal-stat spy payloads are excluded.",
          "Faction aggregate counters, weekly star distributions, Ranked War matrix, directory sync state, and weekly boundary provenance are included where available.",
          "Private company profile, employee, stock, and member-owned history payloads are excluded."
        ],
      }
      const safeOrganizationName = scope.organizationName.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "organization"
      const filename = `nfp-${safeOrganizationName}-${exportScope}-data-${exportedAt.slice(0, 10)}.${format}`
      const body = format === "csv" ? buildOrganizationDataCsv(payload) : JSON.stringify(payload, null, 2)
      await writeAdminAudit(env, session, "organization.data_exported", "organization", scope.organizationId, "succeeded", "Exported faction-scoped organization data.", {
        format,
        exportScope,
        factionIds: exportFactionIds,
        membershipIntervals: membershipRows.results?.length ?? 0,
        rosterSnapshots: rosterRows.results?.length ?? 0,
        rosterMembers: rosterMemberRows.results?.length ?? 0,
        weeklyReports: weeklyReportRows.results?.length ?? 0,
        weeklyMemberResults: weeklyResultRows.results?.length ?? 0,
        companyDirectory: directoryRows.results?.length ?? 0,
        companyRankSnapshots: companyRankingRows.results?.length ?? 0,
        factionStatsSnapshots: factionStatsRows.results?.length ?? 0,
        memberStatSnapshots: memberStatRows.results?.length ?? 0,
        gymEnergySnapshots: gymEnergyRows.results?.length ?? 0,
        battleStatsSnapshots: battleStatRows.results?.length ?? 0,
      })
      return new Response(body, {
        status: 200,
        headers: {
          ...jsonHeaders,
          "content-type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${filename}"`,
          "cache-control": "private, no-store",
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type, X-Admin-Confirm-Restore",
          "access-control-expose-headers": "Content-Disposition, Content-Type",
          vary: "Origin",
        },
      })
    } catch {
      await writeAdminAudit(env, session, "organization.data_export_failed", "organization", scope.organizationId, "failed", "A faction-scoped organization data export failed.")
      return jsonResponse({ error: "Faction data export failed. Refresh the organization context and try again." }, 503, origin)
    }
  }

  if (url.pathname === "/api/organization/bootstrap" && request.method === "POST") {
    if (scope) return jsonResponse({ error: "This faction already belongs to an organization." }, 409, origin)
    const body: unknown = await request.json().catch(() => null)
    const organizationName = isRecord(body) && typeof body.organizationName === "string"
      ? body.organizationName.trim().slice(0, 80)
      : ""
    const organizationType = isRecord(body) && body.organizationType === "alliance" ? "alliance" : "faction"
    if (!organizationName) return jsonResponse({ error: "Enter a name for your faction or alliance workspace." }, 400, origin)
    const apiKey = await savedKey(env, session.player_id).catch(() => null)
    if (!apiKey) return jsonResponse({ error: "Sign in with your own Torn API key before initializing an organization." }, 409, origin)
    try {
      const verifiedMember = await verifyFactionApiKeyAccess(env, apiKey, factionId)
      const existing = await db.prepare(
        "SELECT organization_id AS organizationId, status FROM organization_factions WHERE faction_id = ?",
      ).bind(factionId).first<{ organizationId: string; status: string }>()
      if (existing && existing.status !== "removed") {
        return jsonResponse({ error: "This faction already belongs to an active or reserved organization." }, 409, origin)
      }
      const organizationId = "org-" + crypto.randomUUID()
      const now = new Date().toISOString()
      // Removed sister factions may establish a new primary workspace. The
      // conditional organization insert and guarded registry update make the
      // re-link race-safe; active and suspended registrations remain reserved.
      const registerOrganization = db.prepare(
        "INSERT INTO organizations (organization_id, organization_name, organization_type, owner_player_id, status, created_at, updated_at) SELECT ?, ?, ?, ?, 'active', ?, ? WHERE NOT EXISTS (SELECT 1 FROM organization_factions WHERE faction_id = ? AND status != 'removed')",
      ).bind(organizationId, organizationName, organizationType, session.player_id, now, now, factionId)
      const registerFaction = existing
        ? db.prepare(
          "UPDATE organization_factions SET organization_id = ?, faction_name = ?, relationship = 'primary', status = 'active', added_by = ?, added_at = ?, updated_at = ? WHERE faction_id = ? AND status = 'removed'",
        ).bind(organizationId, verifiedMember.factionName, session.player_id, now, now, factionId)
        : db.prepare(
          "INSERT INTO organization_factions (faction_id, organization_id, faction_name, relationship, status, added_by, added_at, updated_at) VALUES (?, ?, ?, 'primary', 'active', ?, ?, ?)",
        ).bind(factionId, organizationId, verifiedMember.factionName, session.player_id, now, now)
      const registrationStatements = [
        registerOrganization,
        ...(existing ? [db.prepare(
          "DELETE FROM organization_credentials WHERE organization_id = ? AND faction_id = ?",
        ).bind(existing.organizationId, factionId)] : []),
        registerFaction,
      ]
      const registrationResults = db.batch
        ? await db.batch(registrationStatements)
        : await (async () => {
          const results = []
          for (const statement of registrationStatements) results.push(await statement.run())
          return results
        })()
      const factionRegistrationResult = registrationResults[registrationStatements.length - 1] as { meta?: { changes?: number } } | undefined
      if (Number(factionRegistrationResult?.meta?.changes ?? 0) < 1) {
        await db.prepare("DELETE FROM organizations WHERE organization_id = ?").bind(organizationId).run()
        return jsonResponse({ error: "This faction was linked to another organization while setup was in progress. Refresh the page." }, 409, origin)
      }
      const ownerStatements = [
        db.prepare(
          "INSERT INTO organization_members (organization_id, player_id, organization_role, granted_by, granted_at) VALUES (?, ?, 'owner', ?, ?)",
        ).bind(organizationId, session.player_id, session.player_id, now),
        db.prepare(
          "UPDATE players SET player_name = ?, faction_id = ?, faction_verified_at = ?, updated_at = ? WHERE player_id = ?",
        ).bind(verifiedMember.playerName, factionId, now, now, session.player_id),
      ]
      if (db.batch) await db.batch(ownerStatements)
      else for (const statement of ownerStatements) await statement.run()
      await writeAdminAudit(env, session, "organization.initialized", "organization", organizationId, "succeeded",
        "Initialized an organization after Torn confirmed the member's faction API permissions and current membership.", {
          organizationName, organizationType, factionId, actorPlayerId: session.player_id,
        })
      return jsonResponse({ created: true, ...await (async () => {
        const currentScope = await loadOrganizationScope(env, factionId)
        return currentScope ? {
          organization: { organizationId, organizationName, organizationType },
          currentFaction: { factionId, factionName: currentScope.factionName },
          role: "owner",
          canManage: true,
          factions: [{ factionId, factionName: currentScope.factionName, relationship: "primary", status: "active" }],
          administrators: [{ playerId: session.player_id, playerName: verifiedMember.playerName, role: "owner" }],
          featureHealth: {},
        } : { setupRequired: true }
      })() }, 201, origin, { "cache-control": "no-store" })
    } catch (error) {
      await writeAdminAudit(env, session, "organization.initialization_failed", "faction", factionId, "failed",
        "Organization initialization failed during faction API permission or membership validation.", {})
      return jsonResponse({ error: error instanceof Error ? error.message : "Could not initialize this organization." }, 403, origin)
    }
  }

  if (!scope) return jsonResponse({ error: "Initialize your faction workspace first. A current faction member with verified faction API permissions can do this." }, 409, origin)
  if (!actorCanManage) {
    await writeAdminAudit(env, session, "organization.authorization_denied", "route", url.pathname, "denied",
      "A faction member without an organization admin role attempted to change organization settings.")
    return jsonResponse({ error: "Faction or alliance administrator privileges are required." }, 403, origin)
  }

  if (url.pathname === "/api/organization/factions" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const targetFactionId = isRecord(body) && (typeof body.factionId === "string" || typeof body.factionId === "number")
      ? String(body.factionId).trim()
      : ""
    const apiKey = isRecord(body) && typeof body.tornApiKey === "string" ? body.tornApiKey.trim() : ""
    if (!/^[1-9]\d*$/.test(targetFactionId)) return jsonResponse({ error: "Enter a valid sister-faction ID." }, 400, origin)
    if (!apiKey) return jsonResponse({ error: "A Torn API key owned by a current member of the sister faction with faction API access and the Faction Members selection is required." }, 400, origin)
    if (targetFactionId === factionId) return jsonResponse({ error: "This is already your current faction." }, 409, origin)
    try {
      const verifiedMember = await verifyFactionApiKeyAccess(env, apiKey, targetFactionId)
      const existing = await db.prepare(
        "SELECT organization_id AS organizationId, status FROM organization_factions WHERE faction_id = ?",
      ).bind(targetFactionId).first<{ organizationId: string; status: string }>()
      if (existing && existing.status !== "removed") return jsonResponse({ error: existing.organizationId === scope.organizationId
        ? "This faction is already linked to your organization."
        : "This faction already belongs to another organization. An organization cannot claim a faction already registered elsewhere." }, 409, origin)
      const now = new Date().toISOString()
      // A removed faction can be linked to a new alliance, but only after its
      // previous encrypted credentials are purged and its tombstone is claimed.
      const registerFaction = existing
        ? db.prepare(
          "UPDATE organization_factions SET organization_id = ?, faction_name = ?, relationship = 'sister', status = 'active', added_by = ?, added_at = ?, updated_at = ? WHERE faction_id = ? AND status = 'removed'",
        ).bind(scope.organizationId, verifiedMember.factionName, session.player_id, now, now, targetFactionId)
        : db.prepare(
          "INSERT INTO organization_factions (faction_id, organization_id, faction_name, relationship, status, added_by, added_at, updated_at) VALUES (?, ?, ?, 'sister', 'active', ?, ?, ?)",
        ).bind(targetFactionId, scope.organizationId, verifiedMember.factionName, session.player_id, now, now)
      const registrationStatements = [
        ...(existing ? [db.prepare(
          "DELETE FROM organization_credentials WHERE organization_id = ? AND faction_id = ?",
        ).bind(existing.organizationId, targetFactionId)] : []),
        registerFaction,
      ]
      const registrationResults = db.batch
        ? await db.batch(registrationStatements)
        : await Promise.all(registrationStatements.map((statement) => statement.run()))
      const factionRegistrationResult = registrationResults[registrationStatements.length - 1] as { meta?: { changes?: number } } | undefined
      if (Number(factionRegistrationResult?.meta?.changes ?? 0) < 1) {
        return jsonResponse({ error: "This faction was linked to another organization while the request was in progress. Refresh and try again." }, 409, origin)
      }
      const statements = [
        db.prepare(
          "INSERT INTO players (player_id, player_name, created_at, updated_at, faction_id, faction_verified_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, updated_at = excluded.updated_at, faction_id = excluded.faction_id, faction_verified_at = excluded.faction_verified_at",
        ).bind(verifiedMember.playerId, verifiedMember.playerName, now, now, targetFactionId, now),
        db.prepare(
          "UPDATE organizations SET organization_type = 'alliance', updated_at = ? WHERE organization_id = ?",
        ).bind(now, scope.organizationId),
        db.prepare(
          "INSERT INTO organization_members (organization_id, player_id, organization_role, granted_by, granted_at) VALUES (?, ?, 'admin', ?, ?) ON CONFLICT(organization_id, player_id) DO UPDATE SET organization_role = CASE WHEN organization_members.revoked_at IS NOT NULL THEN 'admin' ELSE organization_members.organization_role END, granted_by = CASE WHEN organization_members.revoked_at IS NOT NULL THEN excluded.granted_by ELSE organization_members.granted_by END, granted_at = CASE WHEN organization_members.revoked_at IS NOT NULL THEN excluded.granted_at ELSE organization_members.granted_at END, revoked_by = NULL, revoked_at = NULL",
        ).bind(scope.organizationId, verifiedMember.playerId, session.player_id, now),
      ]
      if (db.batch) await db.batch(statements)
      else for (const statement of statements) await statement.run()
      await saveOrganizationCredential(env, {
        organizationId: scope.organizationId,
        factionId: targetFactionId,
        provider: "torn",
        apiKey,
        playerId: session.player_id,
      })
      await writeAdminAudit(env, session, "organization.faction_added", "faction", targetFactionId, "succeeded",
        "Linked a sister faction after its Torn API key owner passed faction API permission and current membership validation.", {
          organizationId: scope.organizationId, factionName: verifiedMember.factionName, leaderPlayerId: verifiedMember.playerId,
        })
      return jsonResponse({ added: true, factionId: targetFactionId, factionName: verifiedMember.factionName, leaderPlayerId: verifiedMember.playerId }, 201, origin)
    } catch (error) {
      await writeAdminAudit(env, session, "organization.faction_add_failed", "faction", targetFactionId, "failed",
        "Sister-faction linking failed during Torn faction API permission validation or credential storage.", {})
      return jsonResponse({ error: error instanceof Error ? error.message : "Could not add that sister faction." }, 403, origin)
    }
  }

  if (url.pathname === "/api/organization/factions" && request.method === "DELETE") {
    const targetFactionId = url.searchParams.get("factionId")?.trim() ?? ""
    if (!/^[1-9]\d*$/.test(targetFactionId)) return jsonResponse({ error: "Select a valid faction to remove." }, 400, origin)
    if (targetFactionId === String((await db.prepare(
      "SELECT faction_id FROM organization_factions WHERE organization_id = ? AND relationship = 'primary' AND status = 'active' LIMIT 1",
    ).bind(scope.organizationId).first<{ faction_id: string }>())?.faction_id ?? "")) {
      return jsonResponse({ error: "The primary faction cannot be removed. Transfer organization ownership and choose a new primary faction first." }, 409, origin)
    }
    const changed = await db.prepare(
      "UPDATE organization_factions SET status = 'removed', updated_at = ? WHERE organization_id = ? AND faction_id = ? AND relationship = 'sister' AND status = 'active'",
    ).bind(new Date().toISOString(), scope.organizationId, targetFactionId).run()
    if (Number(changed.meta?.changes ?? 0) < 1) return jsonResponse({ error: "That active sister faction was not found in this organization." }, 404, origin)
    await db.prepare(
      "UPDATE organization_credentials SET validation_status = 'disabled', updated_at = ? WHERE organization_id = ? AND faction_id = ?",
    ).bind(new Date().toISOString(), scope.organizationId, targetFactionId).run()
    await writeAdminAudit(env, session, "organization.faction_removed", "faction", targetFactionId, "succeeded",
      "Removed a sister faction from the active organization roster.", { organizationId: scope.organizationId })
    return jsonResponse({ removed: true, factionId: targetFactionId }, 200, origin)
  }

  if (url.pathname === "/api/organization/credentials" && request.method === "GET") {
    const requestedFactionId = url.searchParams.get("factionId")?.trim() || factionId
    const targetFaction = await db.prepare(
      "SELECT f.faction_id, f.relationship, o.organization_type FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' WHERE f.organization_id = ? AND f.faction_id = ? AND f.status = 'active'",
    ).bind(scope.organizationId, requestedFactionId).first<{ faction_id: string; relationship: string; organization_type: string }>()
    if (!targetFaction) return jsonResponse({ error: "That faction is not active in your organization." }, 404, origin)
    const rows = await db.prepare(
      "SELECT provider, last_four AS lastFour, validation_status AS validationStatus, last_validated_at AS lastValidatedAt, last_error AS lastError, created_by AS createdBy, updated_at AS updatedAt FROM organization_credentials WHERE organization_id = ? AND faction_id = ? ORDER BY provider",
    ).bind(scope.organizationId, requestedFactionId).all<Record<string, unknown>>()
    const credentials = [...(rows.results ?? [])]
    if (targetFaction.organization_type === "alliance" && targetFaction.relationship === "sister"
      && !credentials.some((credential) => credential.provider === "tornstats" && credential.validationStatus === "valid")) {
      const inherited = await db.prepare(
        "SELECT primary_f.faction_id AS factionId, c.last_four AS lastFour, c.validation_status AS validationStatus, c.last_validated_at AS lastValidatedAt, c.updated_at AS updatedAt FROM organization_factions primary_f JOIN organization_credentials c ON c.organization_id = primary_f.organization_id AND c.faction_id = primary_f.faction_id AND c.provider = 'tornstats' AND c.validation_status = 'valid' WHERE primary_f.organization_id = ? AND primary_f.relationship = 'primary' AND primary_f.status = 'active' LIMIT 1",
      ).bind(scope.organizationId).first<Record<string, unknown>>()
      if (inherited) {
        for (let index = credentials.length - 1; index >= 0; index -= 1) {
          if (credentials[index].provider === "tornstats") credentials.splice(index, 1)
        }
        credentials.push({
          provider: "tornstats", lastFour: inherited.lastFour, validationStatus: inherited.validationStatus,
          lastValidatedAt: inherited.lastValidatedAt, lastError: null, createdBy: null, updatedAt: inherited.updatedAt,
          inheritedFromFactionId: inherited.factionId,
        })
      }
    }
    return jsonResponse({ factionId: requestedFactionId, credentials }, 200, origin, { "cache-control": "private, no-store" })
  }

  if (url.pathname === "/api/organization/credentials" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const targetFactionId = isRecord(body) && typeof body.factionId === "string" ? body.factionId.trim() : ""
    const provider = isRecord(body) && (body.provider === "torn" || body.provider === "tornstats")
      ? body.provider as OrganizationCredentialProvider
      : null
    const apiKey = isRecord(body) && typeof body.apiKey === "string" ? body.apiKey.trim() : ""
    if (!/^[1-9]\d*$/.test(targetFactionId) || !provider || !apiKey || apiKey.length > 256 || /\s/.test(apiKey)) {
      return jsonResponse({ error: "Choose a faction, a supported provider, and enter its API key." }, 400, origin)
    }
    const targetFaction = await db.prepare(
      "SELECT faction_id, faction_name FROM organization_factions WHERE organization_id = ? AND faction_id = ? AND status = 'active'",
    ).bind(scope.organizationId, targetFactionId).first<{ faction_id: string; faction_name: string }>()
    if (!targetFaction) return jsonResponse({ error: "That faction is not active in your organization." }, 404, origin)
    try {
      let validationSummary: Record<string, unknown> = {}
      if (provider === "torn") {
        const verifiedMember = await verifyFactionApiKeyAccess(env, apiKey, targetFactionId)
        validationSummary = { ownerPlayerId: verifiedMember.playerId, ownerPlayerName: verifiedMember.playerName }
        await db.prepare(
          "INSERT INTO organization_members (organization_id, player_id, organization_role, granted_by, granted_at) VALUES (?, ?, 'admin', ?, ?) ON CONFLICT(organization_id, player_id) DO UPDATE SET revoked_by = NULL, revoked_at = NULL, organization_role = CASE WHEN organization_members.organization_role = 'owner' THEN 'owner' ELSE 'admin' END",
        ).bind(scope.organizationId, verifiedMember.playerId, session.player_id, new Date().toISOString()).run()
      } else {
        const client = createTornStatsApiClient(env, apiKey)
        const payload = await client.getFactionSpies(targetFactionId)
        const faction = isRecord(payload.faction) ? payload.faction : null
        if (payload.status === false || !faction || !isRecord(faction.members)) {
          throw new Error("TornStats did not return a faction member map for that faction. Check the API key and faction access.")
        }
        parseTornStatsFactionSpyResponse(payload)
        validationSummary = { factionMemberCount: Object.keys(faction.members).length }
      }
      await saveOrganizationCredential(env, {
        organizationId: scope.organizationId,
        factionId: targetFactionId,
        provider,
        apiKey,
        playerId: session.player_id,
      })
      await writeAdminAudit(env, session, "organization.credential_saved", "faction", targetFactionId, "succeeded",
        "Validated and saved a server-side faction integration credential.", {
          provider, lastFour: apiKey.slice(-4), ...validationSummary,
        })
      return jsonResponse({
        saved: true,
        factionId: targetFactionId,
        provider,
        lastFour: apiKey.slice(-4),
        validationStatus: "valid",
        validatedAt: new Date().toISOString(),
      }, 200, origin, { "cache-control": "no-store" })
    } catch (error) {
      await writeAdminAudit(env, session, "organization.credential_validation_failed", "faction", targetFactionId, "failed",
        "Server-side faction credential validation failed.", { provider })
      return jsonResponse({ error: error instanceof Error ? error.message : "The integration credential could not be validated." }, 400, origin)
    }
  }

  if (url.pathname === "/api/organization/credentials" && request.method === "DELETE") {
    const targetFactionId = url.searchParams.get("factionId")?.trim() || factionId
    const provider = url.searchParams.get("provider") as OrganizationCredentialProvider | null
    if (!/^[1-9]\d*$/.test(targetFactionId) || (provider !== "torn" && provider !== "tornstats")) {
      return jsonResponse({ error: "Choose a valid faction and integration provider." }, 400, origin)
    }
    const changed = await db.prepare(
      "UPDATE organization_credentials SET validation_status = 'disabled', updated_at = ?, last_error = NULL WHERE organization_id = ? AND faction_id = ? AND provider = ?",
    ).bind(new Date().toISOString(), scope.organizationId, targetFactionId, provider).run()
    if (Number(changed.meta?.changes ?? 0) < 1) return jsonResponse({ error: "No saved credential was found for that faction and provider." }, 404, origin)
    await writeAdminAudit(env, session, "organization.credential_disabled", "faction", targetFactionId, "succeeded",
      "Disabled a server-side faction integration credential.", { provider })
    return jsonResponse({ disabled: true, factionId: targetFactionId, provider }, 200, origin)
  }

  if (url.pathname === "/api/organization/members" && request.method === "GET") {
    const rows = await db.prepare(
      "SELECT m.player_id AS playerId, p.player_name AS playerName, p.faction_id AS factionId, m.organization_role AS role, m.granted_at AS grantedAt, grantor.player_name AS grantedByName FROM organization_members m JOIN players p ON p.player_id = m.player_id LEFT JOIN players grantor ON grantor.player_id = m.granted_by WHERE m.organization_id = ? AND m.revoked_at IS NULL ORDER BY CASE WHEN m.organization_role = 'owner' THEN 0 ELSE 1 END, p.player_name COLLATE NOCASE",
    ).bind(scope.organizationId).all<Record<string, unknown>>()
    return jsonResponse({ members: rows.results ?? [] }, 200, origin)
  }

  if (url.pathname === "/api/organization/members/grant" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const targetPlayerId = isRecord(body) && typeof body.playerId === "string" ? body.playerId.trim() : ""
    if (!/^[1-9]\d*$/.test(targetPlayerId)) return jsonResponse({ error: "Enter a valid Torn player ID." }, 400, origin)

    const target = await db.prepare(
      "SELECT p.player_id AS playerId, p.player_name AS playerName, p.faction_id AS factionId FROM players p WHERE p.player_id = ?",
    ).bind(targetPlayerId).first<{ playerId: string; playerName: string; factionId: string | null }>()
    if (!target) return jsonResponse({ error: "That player must sign in to the portal before being granted organization administration." }, 404, origin)

    // Do not make organization-admin eligibility depend on an arbitrarily fresh
    // cached timestamp. Prove current membership with the target member's own
    // saved Torn key at the moment the owner grants the role.
    const targetKey = await savedKey(env, targetPlayerId).catch(() => null)
    if (!targetKey) {
      return jsonResponse({ error: "That player must sign in again with their own Torn API key before organization administration can be granted." }, 409, origin)
    }

    let verifiedFactionId = ""
    try {
      verifiedFactionId = await verifyFactionMembershipWithKey(targetKey)
    } catch {
      return jsonResponse({
        error: "Torn could not verify this player's current faction membership. Ask them to sign in again with a faction-enabled Torn API key, then retry.",
      }, 503, origin)
    }

    // A successful live check is authoritative. If it detects a faction change,
    // complete the same tenant-scoped departure cleanup used by session auth
    // before recording the new membership.
    if (target.factionId && target.factionId !== verifiedFactionId) {
      try {
        if (target.factionId === NAUGHTY_SOULS_FACTION_ID) {
          await removeDepartedFactionAccess(env, targetPlayerId)
        } else {
          await cleanupDepartedOrganizationFactionAccess(env, targetPlayerId, target.factionId)
        }
      } catch {
        await db.prepare("UPDATE players SET membership_check_status = 'cleanup_pending' WHERE player_id = ?")
          .bind(targetPlayerId).run().catch(() => undefined)
        return jsonResponse({ error: "Torn confirmed a faction change, but the previous faction access cleanup did not finish. Retry after the portal completes that cleanup." }, 503, origin)
      }
    }

    const now = new Date().toISOString()
    await db.prepare(
      "UPDATE players SET faction_id = ?, faction_verified_at = ?, membership_check_attempted_at = ?, membership_check_status = NULL, updated_at = ? WHERE player_id = ?",
    ).bind(verifiedFactionId || null, now, now, now, targetPlayerId).run()

    if (!verifiedFactionId) {
      return jsonResponse({ error: "Torn confirmed that this player is not currently in a faction." }, 409, origin)
    }
    const targetFaction = await db.prepare(
      "SELECT faction_id FROM organization_factions WHERE organization_id = ? AND faction_id = ? AND status = 'active'",
    ).bind(scope.organizationId, verifiedFactionId).first<{ faction_id: string }>()
    if (!targetFaction) {
      return jsonResponse({ error: "Torn confirmed that this player's current faction is not linked to this organization." }, 409, origin)
    }

    await db.prepare(
      "INSERT INTO organization_members (organization_id, player_id, organization_role, granted_by, granted_at) VALUES (?, ?, 'admin', ?, ?) ON CONFLICT(organization_id, player_id) DO UPDATE SET organization_role = CASE WHEN organization_members.organization_role = 'owner' THEN 'owner' ELSE 'admin' END, granted_by = excluded.granted_by, granted_at = excluded.granted_at, revoked_by = NULL, revoked_at = NULL",
    ).bind(scope.organizationId, targetPlayerId, session.player_id, now).run()
    await writeAdminAudit(env, session, "organization.admin_granted", "member", targetPlayerId, "succeeded",
      "Granted organization administration after fresh Torn membership verification.", { organizationId: scope.organizationId, factionId: verifiedFactionId })
    return jsonResponse({ granted: true, playerId: targetPlayerId, playerName: target.playerName, factionId: verifiedFactionId, role: "admin" }, 200, origin)
  }

  if (url.pathname === "/api/organization/members/revoke" && request.method === "POST") {
    if (role !== "owner" && !actorIsGlobalAdmin) return jsonResponse({ error: "Only the organization owner can revoke an organization administrator." }, 403, origin)
    const body: unknown = await request.json().catch(() => null)
    const targetPlayerId = isRecord(body) && typeof body.playerId === "string" ? body.playerId.trim() : ""
    if (!/^[1-9]\d*$/.test(targetPlayerId)) return jsonResponse({ error: "Enter a valid Torn player ID." }, 400, origin)
    if (targetPlayerId === session.player_id) return jsonResponse({ error: "You cannot revoke your own organization role here." }, 409, origin)
    const changed = await db.prepare(
      "UPDATE organization_members SET revoked_by = ?, revoked_at = ? WHERE organization_id = ? AND player_id = ? AND organization_role = 'admin' AND revoked_at IS NULL",
    ).bind(session.player_id, new Date().toISOString(), scope.organizationId, targetPlayerId).run()
    if (Number(changed.meta?.changes ?? 0) < 1) return jsonResponse({ error: "That active organization administrator was not found." }, 404, origin)
    await writeAdminAudit(env, session, "organization.admin_revoked", "member", targetPlayerId, "succeeded",
      "Revoked an organization administrator role.", { organizationId: scope.organizationId })
    return jsonResponse({ revoked: true, playerId: targetPlayerId }, 200, origin)
  }

  return jsonResponse({ error: "Organization administration route not found." }, 404, origin)
}

async function handleAdminRequest(
  request: Request,
  env: WorkerEnv,
  origin: string,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
  verifiedSession?: Session | null,
): Promise<Response | null> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith("/api/admin")) return null
  const session = verifiedSession === undefined ? await authenticate(request, env) : verifiedSession
  if (!session) return jsonResponse({ error: "An active dashboard session is required." }, 401, origin)
  if (session.is_admin !== 1) {
    await writeAdminAudit(env, session, "authorization.denied", "route", url.pathname, "denied", "A non-administrator session attempted to access an administration route.")
    return jsonResponse({ error: "Administrator access is required." }, 403, origin)
  }
  const db = requireDb(env)
  await ensureAdminRequestSchema(env)
  const cacheableAdminReadPaths = new Set([
    "/api/admin/overview", "/api/admin/private-live", "/api/admin/members",
    "/api/admin/jobs", "/api/admin/settings", "/api/admin/history/summary",
    "/api/admin/faction/weekly-boundaries", "/api/admin/member-activity",
    "/api/admin/automation/runs",
    "/api/admin/audit", "/api/admin/administrators",
  ])
  const adminReadCache = (globalThis as unknown as {
    __ncdAdminReadCache?: Map<string, { expiresAt: number; payload: unknown; headers: Record<string, string> }>
  }).__ncdAdminReadCache || new Map<string, { expiresAt: number; payload: unknown; headers: Record<string, string> }>()
  ;(globalThis as unknown as { __ncdAdminReadCache?: typeof adminReadCache }).__ncdAdminReadCache = adminReadCache
  if (request.method !== "GET") adminReadCache.clear()
  const adminCacheKey = session.player_id + ":" + url.pathname + url.search
  const isCacheableAdminRead = request.method === "GET" && cacheableAdminReadPaths.has(url.pathname)
  if (isCacheableAdminRead) {
    const cached = adminReadCache.get(adminCacheKey)
    if (cached && cached.expiresAt > Date.now()) return jsonResponse(cached.payload, 200, origin, cached.headers)
    if (cached) adminReadCache.delete(adminCacheKey)
  }
  const respondWithAdminReadCache = (payload: unknown, ttlMs: number, headers: Record<string, string> = {}) => {
    if (isCacheableAdminRead) {
      if (adminReadCache.size >= 128) {
        const firstKey = adminReadCache.keys().next().value
        if (typeof firstKey === "string") adminReadCache.delete(firstKey)
      }
      adminReadCache.set(adminCacheKey, { expiresAt: Date.now() + ttlMs, payload, headers })
    }
    return jsonResponse(payload, 200, origin, headers)
  }
  if (url.pathname === "/api/admin/administrators" && request.method === "GET") {
    const rows = await db.prepare(
      "SELECT a.player_id AS playerId, p.player_name AS playerName, a.granted_by AS grantedBy, grantor.player_name AS grantedByName, a.granted_at AS grantedAt, a.revoked_by AS revokedBy, revoker.player_name AS revokedByName, a.revoked_at AS revokedAt FROM administrators a JOIN players p ON p.player_id = a.player_id LEFT JOIN players grantor ON grantor.player_id = a.granted_by LEFT JOIN players revoker ON revoker.player_id = a.revoked_by ORDER BY CASE WHEN a.revoked_at IS NULL THEN 0 ELSE 1 END, p.player_name COLLATE NOCASE"
    ).all<Record<string, unknown>>()
    const administrators = [...(rows.results ?? [])]
    for (const player of BUILT_IN_ADMINISTRATORS) {
      const existing = administrators.find((admin) => String(admin.playerId) === player.playerId)
      if (existing) {
        existing.builtIn = true
        existing.grantedByName = "Built-in"
      } else {
        administrators.push({ playerId: player.playerId, playerName: player.playerName, grantedBy: player.playerId, grantedByName: "Built-in", grantedAt: null, revokedAt: null, builtIn: true })
      }
    }
    administrators.sort((a, b) => String(a.playerName ?? "").localeCompare(String(b.playerName ?? "")))
    return respondWithAdminReadCache({ administrators }, 60_000)
  }
  if (url.pathname === "/api/admin/administrators/grant" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const targetId = isRecord(body) && typeof body.playerId === "string" ? body.playerId.trim() : ""
    if (!/^\d{1,20}$/.test(targetId) || !positiveId(targetId)) return jsonResponse({ error: "Enter a valid Torn player ID." }, 400, origin)
    if (targetId === session.player_id) return jsonResponse({ error: "Your own administrator role is already active." }, 409, origin)
    const target = await db.prepare("SELECT p.player_id, p.player_name, p.faction_id, p.faction_verified_at, st.disabled_at FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE p.player_id = ?")
      .bind(targetId).first<{ player_id: string; player_name: string; faction_id: string | null; faction_verified_at: string | null; disabled_at: string | null }>()
    if (!target) return jsonResponse({ error: "That player must sign in and verify Naughty Souls membership before receiving an administrator role." }, 404, origin)
    if (target.disabled_at) return jsonResponse({ error: "That member's dashboard access is suspended. Restore member access before granting administrator privileges." }, 409, origin)
    const targetVerificationAge = target.faction_verified_at ? Date.now() - Date.parse(target.faction_verified_at) : Number.POSITIVE_INFINITY
    if (target.faction_id !== NAUGHTY_SOULS_FACTION_ID || !Number.isFinite(targetVerificationAge) || targetVerificationAge < 0 || targetVerificationAge > 5 * 60 * 1000) {
      return jsonResponse({ error: "That member must sign in and refresh their Naughty Souls membership verification before administrator privileges can be granted." }, 409, origin)
    }
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO administrators (player_id, granted_by, granted_at, revoked_by, revoked_at) VALUES (?, ?, ?, NULL, NULL) ON CONFLICT(player_id) DO UPDATE SET granted_by = excluded.granted_by, granted_at = excluded.granted_at, revoked_by = NULL, revoked_at = NULL")
      .bind(targetId, session.player_id, now).run()
    await writeAdminAudit(env, session, "administrator.granted", "administrator", targetId, "succeeded", `Granted administrator privileges to ${target.player_name}.`, { playerId: targetId })
    return jsonResponse({ granted: true, playerId: targetId, playerName: target.player_name, grantedAt: now }, 200, origin)
  }
  if (url.pathname === "/api/admin/administrators/revoke" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const targetId = isRecord(body) && typeof body.playerId === "string" ? body.playerId.trim() : ""
    if (!/^\d{1,20}$/.test(targetId) || !positiveId(targetId)) return jsonResponse({ error: "Enter a valid Torn player ID." }, 400, origin)
    if (targetId === session.player_id) return jsonResponse({ error: "You cannot revoke your own administrator role. Another administrator must do that." }, 409, origin)
    if (isBuiltInPortalAdministrator(targetId)) {
      await writeAdminAudit(env, session, "administrator.revocation_blocked", "administrator", targetId, "denied", "Blocked revocation of a built-in portal administrator.", { playerId: targetId, builtIn: true })
      return jsonResponse({ error: "Built-in portal administrator access cannot be revoked." }, 409, origin)
    }
    const target = await db.prepare("SELECT p.player_name, a.revoked_at FROM administrators a JOIN players p ON p.player_id = a.player_id WHERE a.player_id = ?")
      .bind(targetId).first<{ player_name: string; revoked_at: string | null }>()
    if (!target || target.revoked_at) return jsonResponse({ error: "That player does not have an active administrator role." }, 404, origin)
    const now = new Date().toISOString()
    // Keep at least one active administrator. The count predicate lives in
    // the UPDATE itself so concurrent revocations cannot strand the portal.
    const revocation = await db.prepare("UPDATE administrators SET revoked_by = ?, revoked_at = ? WHERE player_id = ? AND revoked_at IS NULL AND (SELECT COUNT(*) FROM administrators WHERE revoked_at IS NULL) > 1")
      .bind(session.player_id, now, targetId).run()
    if (Number(revocation.meta?.changes ?? 0) !== 1) {
      await writeAdminAudit(env, session, "administrator.revocation_blocked", "administrator", targetId, "denied", "Blocked administrator revocation because it would remove the last active administrator or the role changed concurrently.", { playerId: targetId })
      return jsonResponse({ error: "The last active administrator cannot be removed. Grant another administrator role first." }, 409, origin)
    }
    await writeAdminAudit(env, session, "administrator.revoked", "administrator", targetId, "succeeded", `Revoked administrator privileges from ${target.player_name}.`, { playerId: targetId })
    return jsonResponse({ revoked: true, playerId: targetId, playerName: target.player_name, revokedAt: now }, 200, origin)
  }
  const memberMatch = url.pathname.match(/^\/api\/admin\/members\/(\d+)(?:\/(status|connection-test|connection-repair))?$/)
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50) || 50))
  if (url.pathname === "/api/admin/faction/weekly-boundaries" && request.method === "GET") {
    const boundaryLimit = Math.min(26, Math.max(1, Number(url.searchParams.get("limit") || 12) || 12))
    const currentBoundaryMs = weeklyFactionWindowStart(Date.now())
    const boundaryTimes: string[] = []
    let boundaryCursor = currentBoundaryMs
    for (let index = 0; index < boundaryLimit; index += 1) {
      boundaryTimes.push(new Date(boundaryCursor).toISOString())
      boundaryCursor = weeklyFactionPreviousBoundaryStart(boundaryCursor)
    }
    const reportWeekStarts = Array.from(new Set([
      ...boundaryTimes,
      ...boundaryTimes.map((value) => new Date(weeklyFactionPreviousBoundaryStart(Date.parse(value))).toISOString()),
    ]))
    const boundaryPlaceholders = boundaryTimes.map(() => "?").join(", ")
    const reportPlaceholders = reportWeekStarts.map(() => "?").join(", ")
    const oldestBoundaryAt = boundaryTimes[boundaryTimes.length - 1]
    const [registryRows, reportRows, membershipRows] = await Promise.all([
      db.prepare(
        `SELECT boundary_at AS boundaryAt, stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId, created_at AS createdAt
         FROM faction_weekly_boundary_runs
         WHERE faction_id = ? AND boundary_at IN (${boundaryPlaceholders})`
      ).bind(NAUGHTY_SOULS_FACTION_ID, ...boundaryTimes).all<Record<string, unknown>>(),
      db.prepare(
        `SELECT week_start_at AS weekStartAt, week_end_at AS weekEndAt, report_status AS status,
                member_count AS memberCount, complete_member_count AS completeMemberCount, finalized_at AS finalizedAt
         FROM faction_weekly_reports
         WHERE faction_id = ? AND week_start_at IN (${reportPlaceholders})`
      ).bind(NAUGHTY_SOULS_FACTION_ID, ...reportWeekStarts).all<Record<string, unknown>>(),
      db.prepare(
          `SELECT user_id AS userId, estimated_joined_at AS estimatedJoinedAt, first_seen_at AS firstSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id = ? AND COALESCE(estimated_joined_at, first_seen_at) <= ? AND (left_observed_at IS NULL OR left_observed_at > ?)`
        ).bind(NAUGHTY_SOULS_FACTION_ID, boundaryTimes[0], oldestBoundaryAt).all<Record<string, unknown>>(),
    ])
    const registryByBoundary = new Map((registryRows.results ?? []).map((row) => [String(row.boundaryAt), row]))
    const reportByWeek = new Map((reportRows.results ?? []).map((row) => [String(row.weekStartAt), row]))
    const runIds = Array.from(new Set((registryRows.results ?? []).flatMap((row) =>
      [String(row.statsRunId ?? ""), String(row.gymEnergyRunId ?? "")].filter(Boolean))))
    const runPlaceholders = runIds.map(() => "?").join(", ")
    const runRows = runIds.length ? await db.prepare(
      `SELECT r.run_id AS runId, r.collection_kind AS collectionKind, r.status,
              r.scheduled_at AS scheduledAt, r.started_at AS startedAt, r.completed_at AS completedAt,
              r.last_enqueued_at AS lastEnqueuedAt, r.last_error AS lastError, r.updated_at AS updatedAt,
              r.target_user_ids_json AS targetUserIdsJson, r.next_index AS nextIndex,
              (SELECT COUNT(*) FROM faction_member_stat_snapshots s WHERE s.run_id = r.run_id) AS capturedStatMembers,
              (SELECT COUNT(*) FROM faction_member_stat_snapshots s WHERE s.run_id = r.run_id AND s.collection_status = 'complete') AS completeStatMembers,
              (SELECT MIN(s.captured_at) FROM faction_member_stat_snapshots s WHERE s.run_id = r.run_id) AS firstStatCapturedAt,
              (SELECT MAX(s.captured_at) FROM faction_member_stat_snapshots s WHERE s.run_id = r.run_id) AS lastStatCapturedAt,
              (SELECT COUNT(*) FROM faction_gym_energy_snapshots g WHERE g.run_id = r.run_id) AS capturedGymMembers,
              (SELECT COUNT(*) FROM faction_gym_energy_snapshots g WHERE g.run_id = r.run_id AND g.collection_status = 'complete') AS completeGymMembers,
              (SELECT MIN(g.captured_at) FROM faction_gym_energy_snapshots g WHERE g.run_id = r.run_id) AS firstGymCapturedAt,
              (SELECT MAX(g.captured_at) FROM faction_gym_energy_snapshots g WHERE g.run_id = r.run_id) AS lastGymCapturedAt
       FROM faction_performance_collection_runs r WHERE r.run_id IN (${runPlaceholders})`
    ).bind(...runIds).all<Record<string, unknown>>() : { results: [] as Record<string, unknown>[] }
    const runsById = new Map((runRows.results ?? []).map((row) => [String(row.runId), row]))
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const diagnosticRun = (runId: unknown, expectedKind: "personalstats" | "gym_energy", cohortMemberCount = 0) => {
      const row = typeof runId === "string" ? runsById.get(runId) : undefined
      if (!row || row.collectionKind !== expectedKind) return null
      const status = String(row.status ?? "unknown")
      const scheduledAt = row.scheduledAt == null ? null : String(row.scheduledAt)
      const lastEnqueuedAt = row.lastEnqueuedAt == null ? null : String(row.lastEnqueuedAt)
      const updatedAt = row.updatedAt == null ? null : String(row.updatedAt)
      const activityAt = lastEnqueuedAt ?? updatedAt ?? (row.startedAt == null ? null : String(row.startedAt)) ?? scheduledAt
      const ageMs = activityAt ? nowMs - Date.parse(activityAt) : Number.POSITIVE_INFINITY
      const staleAfterMs = status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
      const stale = (status === "queued" || status === "running") && Number.isFinite(ageMs) && ageMs > staleAfterMs
      let targetMemberCount = 0
      try {
        const targets = row.targetUserIdsJson ? JSON.parse(String(row.targetUserIdsJson)) as unknown : []
        targetMemberCount = Array.isArray(targets) && targets.length ? targets.length : cohortMemberCount
      } catch { targetMemberCount = 0 }
      const statsCollection = expectedKind === "personalstats"
      const capturedMemberCount = Number(statsCollection ? row.capturedStatMembers ?? 0 : row.capturedGymMembers ?? 0)
      const completeMemberCount = Number(statsCollection ? row.completeStatMembers ?? 0 : row.completeGymMembers ?? 0)
      const firstCapturedAt = (statsCollection ? row.firstStatCapturedAt : row.firstGymCapturedAt) == null
        ? null : String(statsCollection ? row.firstStatCapturedAt : row.firstGymCapturedAt)
      const lastCapturedAt = (statsCollection ? row.lastStatCapturedAt : row.lastGymCapturedAt) == null
        ? null : String(statsCollection ? row.lastStatCapturedAt : row.lastGymCapturedAt)
      const timingDeviationSeconds = firstCapturedAt && scheduledAt
        ? Math.round((Date.parse(firstCapturedAt) - Date.parse(scheduledAt)) / 1000)
        : null
      return {
        runId: String(row.runId),
        status,
        scheduledAt,
        startedAt: row.startedAt == null ? null : String(row.startedAt),
        completedAt: row.completedAt == null ? null : String(row.completedAt),
        lastEnqueuedAt,
        updatedAt,
        lastError: row.lastError == null ? null : String(row.lastError),
        targetMemberCount,
        capturedMemberCount,
        completeMemberCount,
        firstCapturedAt,
        lastCapturedAt,
        timingDeviationSeconds,
        late: timingDeviationSeconds !== null && timingDeviationSeconds > 300,
        stale,
        nextIndex: Number(row.nextIndex ?? 0),
      }
    }
    const boundaries = boundaryTimes.map((boundaryAt) => {
      const registry = registryByBoundary.get(boundaryAt)
      const boundaryMs = Date.parse(boundaryAt)
      const knownMemberCount = (membershipRows.results ?? []).filter((row) => {
        const joinedAt = Date.parse(String(row.estimatedJoinedAt ?? row.firstSeenAt ?? ""))
        const leftAt = row.leftObservedAt == null ? Number.POSITIVE_INFINITY : Date.parse(String(row.leftObservedAt))
        return Number.isFinite(joinedAt) && joinedAt <= boundaryMs && leftAt > boundaryMs
      }).length
      const stats = registry ? diagnosticRun(registry.statsRunId, "personalstats") : null
      const gymEnergy = registry ? diagnosticRun(registry.gymEnergyRunId, "gym_energy", knownMemberCount) : null
      const endingWeekStartAt = new Date(weeklyFactionPreviousBoundaryStart(boundaryMs)).toISOString()
      const endingWeekReport = reportByWeek.get(endingWeekStartAt) ?? null
      const startingWeekReport = reportByWeek.get(boundaryAt) ?? null
      const locked = Boolean(endingWeekReport || startingWeekReport)
      const ageMs = nowMs - boundaryMs
      const withinExistingRunRecoveryWindow = ageMs >= 0 && ageMs <= 8 * DAY * 1000
      const withinMissingBoundaryRecoveryWindow = ageMs >= 0 && ageMs <= DAY * 1000
      const recoveryCollections: string[] = []
      let status: string
      let recoveryReason: string | null = null
      if (!registry) {
        status = "missing"
        if (locked) recoveryReason = "A finalized report references this boundary; historical data is immutable."
        else if (!withinMissingBoundaryRecoveryWindow) recoveryReason = "A missing Sunday capture can only be created within 24 hours; later collection cannot reconstruct the original counters."
        else if (knownMemberCount === 0) recoveryReason = "No known membership intervals cover this Sunday, so a safe cohort cannot be reconstructed."
        else recoveryReason = "The Sunday boundary is missing and its known member cohort can still be captured late."
      } else if (!stats || !gymEnergy) {
        status = "broken_registry"
        recoveryReason = "The boundary registry references a missing or mismatched collection run; automatic repair is disabled."
      } else {
        const runs = [stats, gymEnergy]
        const recoverableRun = (run: NonNullable<typeof stats>) =>
          run.status === "failed" || run.status === "partial" || run.stale
        if (locked) {
          status = String(endingWeekReport?.status ?? startingWeekReport?.status ?? "locked") === "complete" ? "locked" : "report_finalized"
          recoveryReason = "A finalized weekly report references this boundary; recovery would make source captures disagree with the immutable report."
        } else if (!withinExistingRunRecoveryWindow) {
          status = "expired"
          recoveryReason = "This boundary is older than the eight-day recovery window. Replaying it would produce misleading historical deltas."
        } else {
          if (recoverableRun(stats)) recoveryCollections.push("personalstats")
          if (recoverableRun(gymEnergy)) recoveryCollections.push("gym_energy")
          if (recoveryCollections.length) {
            status = runs.some((run) => run.stale) ? "stale" : runs.some((run) => run.status === "failed") ? "failed" : "partial"
            recoveryReason = "Only failed, partial, or stale captures can be retried; the frozen Sunday cohort and actual capture timestamps are retained."
          } else if (stats.status === "completed" && gymEnergy.status === "completed") {
            status = "complete"
            recoveryReason = "Both Sunday captures completed successfully."
          } else {
            status = "collecting"
            recoveryReason = "One or both Sunday captures are still within their normal queue retry window."
          }
        }
      }
      const recoveryEligible = !locked && (
        (!registry && withinMissingBoundaryRecoveryWindow && knownMemberCount > 0) ||
        (Boolean(registry && stats && gymEnergy) && withinExistingRunRecoveryWindow && recoveryCollections.length > 0)
      )
      return {
        boundaryAt,
        boundaryExists: Boolean(registry),
        knownMemberCount,
        status,
        stats,
        gymEnergy,
        endingWeekReport: endingWeekReport ? {
          weekStartAt: String(endingWeekReport.weekStartAt),
          weekEndAt: String(endingWeekReport.weekEndAt),
          status: String(endingWeekReport.status),
          finalizedAt: String(endingWeekReport.finalizedAt),
        } : null,
        startingWeekReport: startingWeekReport ? {
          weekStartAt: String(startingWeekReport.weekStartAt),
          weekEndAt: String(startingWeekReport.weekEndAt),
          status: String(startingWeekReport.status),
          finalizedAt: String(startingWeekReport.finalizedAt),
        } : null,
        recoverable: recoveryEligible,
        recoveryCollections,
        recoveryReason,
      }
    })
    return respondWithAdminReadCache({ generatedAt: now, windowStartAt: boundaryTimes[boundaryTimes.length - 1], boundaries }, 60_000)
  }
  if (url.pathname === "/api/admin/faction/weekly-boundaries/recover" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    const boundaryAt = isRecord(body) && typeof body.boundaryAt === "string" ? body.boundaryAt : ""
    const requestedRaw = isRecord(body) ? body.collections : undefined
    const requestedCollections = requestedRaw === undefined ? ["personalstats", "gym_energy"] :
      Array.isArray(requestedRaw) ? requestedRaw : null
    if (!boundaryAt || requestedCollections === null || requestedCollections.length === 0 ||
        requestedCollections.some((kind) => kind !== "personalstats" && kind !== "gym_energy")) {
      return jsonResponse({ error: "Provide a weekly boundary and one or both supported collection kinds." }, 400, origin)
    }
    const boundaryMs = Date.parse(boundaryAt)
    if (!Number.isFinite(boundaryMs) || !isWeeklyFactionBoundary(boundaryMs) || new Date(boundaryMs).toISOString() !== boundaryAt) {
      return jsonResponse({ error: "Select a valid weekly boundary (Sunday 19:10 EST; legacy Sunday 00:00 UTC records are also supported)." }, 400, origin)
    }
    const currentBoundaryMs = weeklyFactionWindowStart(Date.now())
    if (boundaryMs > currentBoundaryMs) return jsonResponse({ error: "Future weekly boundaries cannot be recovered." }, 400, origin)
    if (!env.GLOBAL_RANKINGS_QUEUE || !serviceFullAccessApiKey(env)) {
      return jsonResponse({ error: "Faction collection queue or Worker service Torn API key is not configured." }, 503, origin)
    }
    const relatedWeekStarts = [
      new Date(weeklyFactionPreviousBoundaryStart(boundaryMs)).toISOString(),
      boundaryAt,
    ]
    const reportPlaceholders = relatedWeekStarts.map(() => "?").join(", ")
    const finalized = await db.prepare(
      `SELECT week_start_at AS weekStartAt, report_status AS status FROM faction_weekly_reports
       WHERE faction_id = ? AND week_start_at IN (${reportPlaceholders}) LIMIT 2`
    ).bind(NAUGHTY_SOULS_FACTION_ID, ...relatedWeekStarts).all<Record<string, unknown>>()
    if ((finalized.results ?? []).length) {
      await writeAdminAudit(env, session, "faction.weekly_boundary.recovery_blocked", "faction_weekly_boundary", boundaryAt, "denied",
        "Blocked recovery because a finalized weekly report references this Sunday boundary.", { relatedReports: (finalized.results ?? []).map((row) => ({ weekStartAt: row.weekStartAt, status: row.status })) })
      return jsonResponse({ error: "A finalized weekly report references this boundary. Its source captures and member results are immutable." }, 409, origin)
    }
    const ageMs = Date.now() - boundaryMs
    const registry = await db.prepare(
      "SELECT stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId FROM faction_weekly_boundary_runs WHERE faction_id = ? AND boundary_at = ?"
    ).bind(NAUGHTY_SOULS_FACTION_ID, boundaryAt).first<{ statsRunId: string; gymEnergyRunId: string }>()
    if (!registry) {
      if (ageMs < 0 || ageMs > DAY * 1000) {
        return jsonResponse({ error: "A missing Sunday capture can only be created within 24 hours. The original historical counter values cannot be reconstructed later." }, 409, origin)
      }
      const enqueued = await enqueueFactionWeeklyBoundaryRun(env, boundaryMs, boundaryMs)
      if (!enqueued) {
        return jsonResponse({ error: "No known membership cohort covers this Sunday, or the boundary could not be queued. No capture was created." }, 409, origin)
      }
      const created = await db.prepare(
        "SELECT stats_run_id AS statsRunId, gym_energy_run_id AS gymEnergyRunId FROM faction_weekly_boundary_runs WHERE faction_id = ? AND boundary_at = ?"
      ).bind(NAUGHTY_SOULS_FACTION_ID, boundaryAt).first<{ statsRunId: string; gymEnergyRunId: string }>()
      if (!created) return jsonResponse({ error: "The Sunday boundary could not be verified after queueing." }, 503, origin)
      const createdKinds = ["personalstats", "gym_energy"]
      await writeAdminAudit(env, session, "faction.weekly_boundary.created", "faction_weekly_boundary", boundaryAt, "succeeded",
        "Created and queued a missing Sunday boundary for its known membership cohort.", { collections: createdKinds })
      return jsonResponse({ boundaryAt, created: true, queuedCollections: createdKinds, runIds: { personalstats: created.statsRunId, gym_energy: created.gymEnergyRunId } }, 200, origin)
    }
    if (ageMs < 0 || ageMs > 8 * DAY * 1000) {
      return jsonResponse({ error: "Existing Sunday captures can only be retried within eight days. Replaying older counters would produce misleading historical deltas." }, 409, origin)
    }
    const selected = new Set(requestedCollections as string[])
    const runRows = await db.prepare(
      "SELECT run_id AS runId, collection_kind AS collectionKind, status, last_enqueued_at AS lastEnqueuedAt, started_at AS startedAt, scheduled_at AS scheduledAt, updated_at AS updatedAt FROM faction_performance_collection_runs WHERE run_id IN (?, ?) AND faction_id = ?"
    ).bind(registry.statsRunId, registry.gymEnergyRunId, NAUGHTY_SOULS_FACTION_ID).all<Record<string, unknown>>()
    const runsByKind = new Map((runRows.results ?? []).map((row) => [String(row.collectionKind), row]))
    const now = new Date().toISOString()
    const queued: Array<{ collection: string; runId: string }> = []
    const skipped: Array<{ collection: string; reason: string }> = []
    for (const collection of ["personalstats", "gym_energy"]) {
      if (!selected.has(collection)) continue
      const run = runsByKind.get(collection)
      if (!run || String(run.runId) !== String(collection === "personalstats" ? registry.statsRunId : registry.gymEnergyRunId)) {
        skipped.push({ collection, reason: "The registry run is missing or has the wrong collection kind." })
        continue
      }
      const status = String(run.status)
      const activityAt = run.lastEnqueuedAt ?? run.updatedAt ?? run.startedAt ?? run.scheduledAt
      const ageSinceActivity = activityAt ? Date.now() - Date.parse(String(activityAt)) : Number.POSITIVE_INFINITY
      const staleAfter = status === "running" ? 10 * 60 * 1000 : 4 * 60 * 1000
      const stale = (status === "queued" || status === "running") && Number.isFinite(ageSinceActivity) && ageSinceActivity > staleAfter
      if (status === "completed") {
        skipped.push({ collection, reason: "The capture already completed." })
        continue
      }
      if (!(status === "failed" || status === "partial" || stale)) {
        skipped.push({ collection, reason: "The collection is still within its normal retry window." })
        continue
      }
      const reset = await db.prepare(
        "UPDATE faction_performance_collection_runs SET status = 'queued', next_index = 0, started_at = NULL, completed_at = NULL, last_enqueued_at = NULL, last_error = NULL, updated_at = ? WHERE run_id = ? AND status = ? AND updated_at = ?"
      ).bind(now, String(run.runId), status, run.updatedAt == null ? "" : String(run.updatedAt)).run()
      if (Number(reset.meta?.changes ?? 0) !== 1) {
        skipped.push({ collection, reason: "The run changed concurrently; reload diagnostics before retrying." })
        continue
      }
      try {
        await env.GLOBAL_RANKINGS_QUEUE.send({ kind: FACTION_PERFORMANCE_QUEUE_KIND, runId: String(run.runId) })
        const enqueuedAt = new Date().toISOString()
        await db.prepare(
          "UPDATE faction_performance_collection_runs SET last_enqueued_at = ?, updated_at = ? WHERE run_id = ? AND status = 'queued'"
        ).bind(enqueuedAt, enqueuedAt, String(run.runId)).run()
        queued.push({ collection, runId: String(run.runId) })
      } catch {
        await writeAdminAudit(env, session, "faction.weekly_boundary.recovery_failed", "faction_weekly_boundary", boundaryAt, "failed",
          "A collection run was reset but its queue message could not be delivered.", { collection, runId: run.runId })
        return jsonResponse({ error: "The run was reset but the queue message could not be delivered. Reload diagnostics and retry after the queue-dispatch window." }, 503, origin)
      }
    }
    if (!queued.length) {
      return jsonResponse({ error: skipped.map((item) => item.collection + ": " + item.reason).join(" ") || "No selected collection needed recovery.", skipped }, 409, origin)
    }
    await writeAdminAudit(env, session, "faction.weekly_boundary.recovered", "faction_weekly_boundary", boundaryAt, "succeeded",
      "Requeued incomplete Sunday boundary captures without changing any finalized report.", { queued, skipped })
    return jsonResponse({ boundaryAt, created: false, queued, skipped }, 200, origin)
  }
  if (url.pathname === "/api/admin/member-activity" && request.method === "GET") {
    const daysRaw = Number(url.searchParams.get("days") || 30), days = [7, 30, 90, 365].includes(daysRaw) ? daysRaw : 30
    const cutoff = new Date(Date.now() - days * DAY * 1000).toISOString()
    const [summary, recent] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS totalMembers, SUM(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS activeMembers, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS newMembers, SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM companies c WHERE c.player_id = players.player_id) AND NOT EXISTS (SELECT 1 FROM company_api_keys k WHERE k.player_id = players.player_id) THEN 1 ELSE 0 END) AS withoutCompany FROM players").bind(cutoff, cutoff).first<Record<string, unknown>>(),
      db.prepare("SELECT p.player_id AS playerId, p.player_name AS playerName, p.created_at AS createdAt, p.updated_at AS lastActiveAt, (SELECT COUNT(*) FROM company_snapshots s WHERE s.player_id = p.player_id) AS snapshotCount, (SELECT MAX(c.fetched_at) FROM companies c WHERE c.player_id = p.player_id) AS latestCompanyAt FROM players p ORDER BY p.updated_at DESC LIMIT 50").all<Record<string, unknown>>(),
    ])
    return respondWithAdminReadCache({ rangeDays: days, summary: { totalMembers: Number(summary?.totalMembers ?? 0), activeMembers: Number(summary?.activeMembers ?? 0), newMembers: Number(summary?.newMembers ?? 0), withoutCompany: Number(summary?.withoutCompany ?? 0) }, members: recent.results ?? [], generatedAt: new Date().toISOString() }, 30_000)
  }
  if (url.pathname === "/api/admin/automation/runs" && request.method === "GET") {
    await ensureAutomationSchema(env)
    const requestedRange = url.searchParams.get("days") || "30"
    const range = ["7", "30", "90", "365", "all"].includes(requestedRange) ? requestedRange : "30"
    const cutoff = range === "all" ? null : new Date(Date.now() - Number(range) * DAY * 1000).toISOString()
    const where = cutoff ? "WHERE started_at >= ?" : ""
    const runQuery = db.prepare(`SELECT run_id AS runId, trigger_name AS triggerName, status, started_at AS startedAt, finished_at AS finishedAt, companies_checked AS companiesChecked, companies_failed AS companiesFailed, alerts_created AS alertsCreated, error_summary AS errorSummary FROM automation_runs ${where} ORDER BY started_at DESC LIMIT ?`)
    const summaryQuery = db.prepare(`SELECT COUNT(*) AS totalRuns, SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeededRuns, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedRuns, SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partialRuns, SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS runningRuns, SUM(CASE WHEN status IN ('succeeded', 'failed', 'partial') THEN 1 ELSE 0 END) AS completedRuns, AVG(CASE WHEN finished_at IS NOT NULL THEN CASE WHEN julianday(finished_at) >= julianday(started_at) THEN (julianday(finished_at) - julianday(started_at)) * 86400 ELSE 0 END END) AS avgDurationSeconds, SUM(companies_failed) AS companiesFailed, SUM(alerts_created) AS alertsCreated, MAX(started_at) AS latestRunAt FROM automation_runs ${where}`)
    const failuresWhere = cutoff ? "WHERE started_at >= ? AND status IN ('failed', 'partial') AND error_summary IS NOT NULL AND TRIM(error_summary) <> ''" : "WHERE status IN ('failed', 'partial') AND error_summary IS NOT NULL AND TRIM(error_summary) <> ''"
    const failuresQuery = db.prepare(`SELECT error_summary AS errorSummary, COUNT(*) AS occurrences FROM automation_runs ${failuresWhere} GROUP BY error_summary ORDER BY occurrences DESC, MAX(started_at) DESC LIMIT 3`)
    const [rows, rawSummary, failureRows] = await Promise.all([
      cutoff ? runQuery.bind(cutoff, limit).all<Record<string, unknown>>() : runQuery.bind(limit).all<Record<string, unknown>>(),
      cutoff ? summaryQuery.bind(cutoff).first<Record<string, unknown>>() : summaryQuery.first<Record<string, unknown>>(),
      cutoff ? failuresQuery.bind(cutoff).all<Record<string, unknown>>() : failuresQuery.all<Record<string, unknown>>(),
    ])
    const summary = rawSummary ?? {}
    const completedRuns = Number(summary.completedRuns ?? 0)
    const succeededRuns = Number(summary.succeededRuns ?? 0)
    const insights = {
      totalRuns: Number(summary.totalRuns ?? 0),
      succeededRuns,
      failedRuns: Number(summary.failedRuns ?? 0),
      partialRuns: Number(summary.partialRuns ?? 0),
      runningRuns: Number(summary.runningRuns ?? 0),
      completedRuns,
      successRate: completedRuns > 0 ? Math.round((succeededRuns / completedRuns) * 1000) / 10 : null,
      avgDurationSeconds: summary.avgDurationSeconds == null ? null : Math.round(Number(summary.avgDurationSeconds)),
      companiesFailed: Number(summary.companiesFailed ?? 0),
      alertsCreated: Number(summary.alertsCreated ?? 0),
      latestRunAt: summary.latestRunAt ?? null,
      recurringFailures: failureRows.results ?? [],
    }
    return respondWithAdminReadCache({ runs: rows.results ?? [], insights, range }, 15_000)
  }
  if (url.pathname === "/api/admin/data-governance" && request.method === "GET") {
    // Governance diagnostics are intentionally metadata-only. Never select
    // ciphertext, IVs, API-key suffixes, private snapshots, or raw event logs.
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 100)
    const like = `%${query}%`
    const requestedLimit = Number(url.searchParams.get("limit") || 100)
    const limit = Math.max(1, Math.min(200, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 100))
    const [summary, members, total] = await Promise.all([
      db.prepare(
        `SELECT
          (SELECT COUNT(*) FROM players) AS totalMembers,
          (SELECT COUNT(*) FROM portal_user_consents) AS setupComplete,
          (SELECT COUNT(*) FROM players p LEFT JOIN portal_user_consents c ON c.player_id = p.player_id WHERE c.player_id IS NULL) AS setupNotStarted,
          (SELECT COUNT(*) FROM players p LEFT JOIN portal_user_consents c ON c.player_id = p.player_id WHERE c.player_id IS NULL OR c.policy_version <> ?) AS policyReviewRequired,
          (SELECT COUNT(*) FROM portal_user_consents WHERE policy_version = ?) AS currentPolicyAccepted,
          (SELECT COUNT(*) FROM portal_user_consents WHERE historical_collection_enabled = 1) AS historicalCollectionOptIns,
          (SELECT COUNT(*) FROM portal_user_consents WHERE share_halloween_history = 1) AS halloweenSharingOptIns,
          (SELECT COUNT(*) FROM portal_user_consents WHERE share_private_live = 1) AS privateLiveSharingOptIns,
          (SELECT COUNT(*) FROM portal_user_consents WHERE share_networth = 1) AS networthSharingOptIns,
          (SELECT COUNT(*) FROM halloween_historical_keys) AS halloweenKeyConnections,
          (SELECT COUNT(*) FROM christmas_town_historical_keys) AS christmasTownKeyConnections,
          (SELECT COUNT(*) FROM gym_training_historical_keys) AS gymTrainingKeyConnections,
          (SELECT COUNT(*) FROM halloween_collection_jobs WHERE status = 'queued') AS halloweenQueuedJobs,
          (SELECT COUNT(*) FROM halloween_collection_jobs WHERE status = 'running') AS halloweenRunningJobs,
          (SELECT COUNT(*) FROM halloween_collection_jobs WHERE status = 'failed') AS halloweenFailedJobs,
          (SELECT COUNT(*) FROM christmas_town_collection_jobs WHERE status = 'queued') AS christmasTownQueuedJobs,
          (SELECT COUNT(*) FROM christmas_town_collection_jobs WHERE status = 'running') AS christmasTownRunningJobs,
          (SELECT COUNT(*) FROM christmas_town_collection_jobs WHERE status = 'failed') AS christmasTownFailedJobs,
          (SELECT COUNT(*) FROM gym_training_collection_jobs WHERE status = 'queued') AS gymTrainingQueuedJobs,
          (SELECT COUNT(*) FROM gym_training_collection_jobs WHERE status = 'running') AS gymTrainingRunningJobs,
          (SELECT COUNT(*) FROM gym_training_collection_jobs WHERE status = 'failed') AS gymTrainingFailedJobs,
          (SELECT COUNT(*) FROM halloween_event_logs) AS halloweenStoredLogs,
          (SELECT COUNT(*) FROM christmas_town_event_logs) AS christmasTownStoredLogs,
          (SELECT COUNT(*) FROM gym_training_event_logs) AS gymTrainingStoredLogs,
          (SELECT COUNT(*) FROM halloween_exchange_market_price_cache) AS sharedMarketPriceCacheItems`
      ).bind(PORTAL_POLICY_VERSION, PORTAL_POLICY_VERSION).first<Record<string, unknown>>(),
      db.prepare(
        `SELECT
          p.player_id AS playerId,
          p.player_name AS playerName,
          c.consent_version AS consentVersion,
          c.policy_version AS policyVersion,
          c.policy_acknowledged_at AS policyAcknowledgedAt,
          c.updated_at AS preferencesUpdatedAt,
          COALESCE(c.historical_collection_enabled, 0) AS historicalCollectionEnabled,
          COALESCE(c.share_halloween_history, 0) AS shareHalloweenHistory,
          COALESCE(c.share_private_live, 0) AS sharePrivateLive,
          COALESCE(c.share_networth, 0) AS shareNetworth,
          EXISTS(SELECT 1 FROM api_keys pk WHERE pk.player_id = p.player_id) AS primaryKeySaved,
          (SELECT COUNT(*) FROM company_api_keys sec WHERE sec.player_id = p.player_id) AS secondaryCompanyKeyCount,
          EXISTS(SELECT 1 FROM halloween_historical_keys hk WHERE hk.player_id = p.player_id) AS halloweenKeyConnected,
          EXISTS(SELECT 1 FROM christmas_town_historical_keys ck WHERE ck.player_id = p.player_id) AS christmasTownKeyConnected,
          EXISTS(SELECT 1 FROM gym_training_historical_keys gk WHERE gk.player_id = p.player_id) AS gymTrainingKeyConnected,
          (SELECT h.status FROM halloween_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS halloweenJobStatus,
          (SELECT h.event_year FROM halloween_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS halloweenJobYear,
          (SELECT h.pages_collected FROM halloween_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS halloweenPagesCollected,
          (SELECT h.logs_collected FROM halloween_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS halloweenLogsCollected,
          (SELECT COUNT(*) FROM halloween_event_logs hl WHERE hl.player_id = p.player_id) AS halloweenStoredLogs,
          (SELECT h.status FROM christmas_town_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS christmasTownJobStatus,
          (SELECT h.event_year FROM christmas_town_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS christmasTownJobYear,
          (SELECT h.pages_collected FROM christmas_town_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS christmasTownPagesCollected,
          (SELECT h.logs_collected FROM christmas_town_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC, h.event_year DESC LIMIT 1) AS christmasTownLogsCollected,
          (SELECT COUNT(*) FROM christmas_town_event_logs cl WHERE cl.player_id = p.player_id) AS christmasTownStoredLogs,
          (SELECT h.status FROM gym_training_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC LIMIT 1) AS gymTrainingJobStatus,
          (SELECT h.pages_collected FROM gym_training_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC LIMIT 1) AS gymTrainingPagesCollected,
          (SELECT h.logs_collected FROM gym_training_collection_jobs h WHERE h.player_id = p.player_id ORDER BY h.updated_at DESC LIMIT 1) AS gymTrainingLogsCollected,
          (SELECT COUNT(*) FROM gym_training_event_logs gl WHERE gl.player_id = p.player_id) AS gymTrainingStoredLogs
        FROM players p
        LEFT JOIN portal_user_consents c ON c.player_id = p.player_id
        WHERE (? = '' OR p.player_id LIKE ? OR p.player_name LIKE ?)
        ORDER BY CASE WHEN c.player_id IS NULL OR c.policy_version <> ? THEN 0 ELSE 1 END,
                 p.player_name COLLATE NOCASE
        LIMIT ?`
      ).bind(query, like, like, PORTAL_POLICY_VERSION, limit).all<Record<string, unknown>>(),
      db.prepare(
        "SELECT COUNT(*) AS total FROM players p WHERE (? = '' OR p.player_id LIKE ? OR p.player_name LIKE ?)"
      ).bind(query, like, like).first<{ total: number }>(),
    ])
    const totalMembers = Number(total?.total ?? 0)
    return respondWithAdminReadCache({
      currentPolicyVersion: PORTAL_POLICY_VERSION,
      consentVersion: PORTAL_CONSENT_VERSION,
      sharedServiceKeyConfigured: Boolean(workerServiceTornApiKey(env)),
      summary: summary ?? {},
      members: members.results ?? [],
      total: totalMembers,
      limit,
      truncated: totalMembers > (members.results?.length ?? 0),
      generatedAt: new Date().toISOString(),
    }, 15_000, { "cache-control": "private, no-store" })
  }
  if (url.pathname === "/api/admin/overview" && request.method === "GET") {
    const metrics = await db.prepare("SELECT (SELECT COUNT(*) FROM players) AS members, (SELECT COUNT(*) FROM companies) AS companies, (SELECT COUNT(*) FROM company_api_keys) AS companyKeys, (SELECT COUNT(*) FROM company_snapshots) AS companySnapshots, (SELECT COUNT(*) FROM faction_director_snapshots) AS directorSnapshots, (SELECT COUNT(*) FROM dashboard_member_status WHERE disabled_at IS NOT NULL) AS disabledMembers, (SELECT COUNT(*) FROM admin_jobs WHERE status IN ('queued','running')) AS activeJobs, (SELECT COUNT(*) FROM admin_jobs WHERE status = 'failed') AS failedJobs, (SELECT MAX(fetched_at) FROM companies) AS latestCompanyRefresh").first<Record<string, unknown>>()
    const recent = await db.prepare("SELECT id, actor_player_id AS actorPlayerId, actor_player_name AS actorPlayerName, action, target_type AS targetType, target_id AS targetId, outcome, summary, created_at AS createdAt FROM admin_audit_log ORDER BY id DESC LIMIT 8").all<Record<string, unknown>>()
    return respondWithAdminReadCache({ metrics: metrics ?? {}, maintenanceMode: await readAdminBoolean(env, "maintenanceMode", false), recentActivity: recent.results ?? [], generatedAt: new Date().toISOString() }, 30_000)
  }
  if (url.pathname === "/api/admin/private-live" && request.method === "GET") {
    // Admins receive operational metadata only. Private bars, cooldowns,
    // networth values, Torn keys and encryption material remain owner-only.
    const rows = await db.prepare(
      `SELECT k.player_id AS playerId, p.player_name AS playerName,
              k.include_networth AS includeNetworth,
              k.last_validated_at AS lastValidatedAt,
              k.last_attempt_at AS lastAttemptAt,
              k.last_collected_at AS lastCollectedAt,
              k.last_error AS lastError,
              s.captured_at AS snapshotCapturedAt
       FROM member_private_live_keys k
       JOIN players p ON p.player_id = k.player_id
       LEFT JOIN faction_member_private_live_snapshots s
         ON s.player_id = k.player_id AND s.faction_id = k.faction_id
       WHERE k.faction_id = ? AND k.share_with_faction = 1
       ORDER BY COALESCE(k.last_attempt_at, k.last_collected_at, k.updated_at) DESC,
                p.player_name COLLATE NOCASE
       LIMIT 201`
    ).bind(NAUGHTY_SOULS_FACTION_ID).all<Record<string, unknown>>()
    const nowMs = Date.now()
    const connections = (rows.results ?? []).slice(0, 200).map((row) => {
      const capturedAt = row.snapshotCapturedAt == null ? null : String(row.snapshotCapturedAt)
      const capturedMs = capturedAt ? Date.parse(capturedAt) : Number.NaN
      const ageMinutes = Number.isFinite(capturedMs) ? Math.max(0, Math.floor((nowMs - capturedMs) / 60000)) : null
      const freshness = ageMinutes === null ? "no_capture"
        : ageMinutes <= 15 ? "fresh"
          : ageMinutes <= 60 ? "ageing" : "stale"
      const lastError = row.lastError == null ? null : String(row.lastError).slice(0, 240)
      return {
        playerId: String(row.playerId), playerName: String(row.playerName),
        includeNetworth: Number(row.includeNetworth) === 1,
        lastValidatedAt: row.lastValidatedAt == null ? null : String(row.lastValidatedAt),
        lastAttemptAt: row.lastAttemptAt == null ? null : String(row.lastAttemptAt),
        lastCollectedAt: row.lastCollectedAt == null ? null : String(row.lastCollectedAt),
        snapshotCapturedAt: capturedAt, ageMinutes, freshness, lastError,
      }
    })
    const summary = {
      connectedCount: connections.length,
      freshCount: connections.filter((row) => row.freshness === "fresh").length,
      ageingCount: connections.filter((row) => row.freshness === "ageing").length,
      staleCount: connections.filter((row) => row.freshness === "stale").length,
      noCaptureCount: connections.filter((row) => row.freshness === "no_capture").length,
      errorCount: connections.filter((row) => Boolean(row.lastError)).length,
    }
    return respondWithAdminReadCache({
      generatedAt: new Date().toISOString(), collectionMode: "owner_triggered",
      freshnessPolicy: { freshThroughMinutes: 15, ageingThroughMinutes: 60 },
      summary, connections, truncated: (rows.results?.length ?? 0) > 200,
    }, 30_000, { "cache-control": "private, no-store" })
  }
  if (url.pathname === "/api/admin/members" && request.method === "GET") {
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100)
    const like = `%${q}%`
    const offset = Math.max(0, Number(url.searchParams.get("offset") || 0) || 0)
    const base = "FROM players p LEFT JOIN companies c ON c.player_id = p.player_id AND c.fetched_at = (SELECT MAX(c2.fetched_at) FROM companies c2 WHERE c2.player_id = p.player_id) LEFT JOIN faction_member_cache f ON f.player_id = p.player_id AND f.is_director = 1 LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE (? = '' OR p.player_id LIKE ? OR p.player_name LIKE ? OR COALESCE(c.company_name, f.company_name, '') LIKE ?)"
    const [rows, count] = await Promise.all([
      db.prepare(`SELECT p.player_id AS playerId, p.player_name AS playerName, p.created_at AS createdAt, p.updated_at AS updatedAt, COALESCE(c.company_id, f.company_id) AS companyId, COALESCE(c.company_name, f.company_name) AS companyName, COALESCE(c.company_type, f.company_type) AS companyType, f.company_type_id AS companyTypeId, st.disabled_at AS disabledAt, st.disable_reason AS disableReason, (SELECT COUNT(*) FROM api_keys ak WHERE ak.player_id = p.player_id) AS loginKeySaved, (SELECT COUNT(*) FROM company_api_keys cak WHERE cak.player_id = p.player_id) AS companyKeyCount, (SELECT COUNT(*) FROM company_snapshots cs WHERE cs.player_id = p.player_id) AS snapshotCount ${base} ORDER BY p.player_name COLLATE NOCASE LIMIT ? OFFSET ?`).bind(q, like, like, like, limit, offset).all<Record<string, unknown>>(),
      q
        ? db.prepare(`SELECT COUNT(*) AS total ${base}`).bind(q, like, like, like).first<{ total: number }>()
        : db.prepare("SELECT COUNT(*) AS total FROM players").first<{ total: number }>(),
    ])
    const members = (rows.results ?? []).map((r) => ({ playerId: String(r.playerId), playerName: String(r.playerName), createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null, companyId: r.companyId == null ? null : String(r.companyId), companyName: r.companyName == null ? null : String(r.companyName), companyType: r.companyType == null ? null : String(r.companyType), companyTypeId: r.companyTypeId ?? null, disabled: r.disabledAt != null, disabledAt: r.disabledAt ?? null, disableReason: r.disableReason ?? null, loginKeySaved: Number(r.loginKeySaved ?? 0) > 0, companyKeyCount: Number(r.companyKeyCount ?? 0), snapshotCount: Number(r.snapshotCount ?? 0) }))
    return respondWithAdminReadCache({ members, total: Number(count?.total ?? 0), limit, offset }, 15_000)
  }
  if (memberMatch && request.method === "GET" && !memberMatch[2]) {
    const playerId = memberMatch[1]
    const member = await db.prepare("SELECT p.player_id AS playerId, p.player_name AS playerName, p.created_at AS createdAt, p.updated_at AS updatedAt, st.disabled_at AS disabledAt, st.disable_reason AS disableReason FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE p.player_id = ?").bind(playerId).first<Record<string, unknown>>()
    if (!member) return jsonResponse({ error: "That dashboard member does not exist." }, 404, origin)
    const [companies, counts] = await Promise.all([
      db.prepare("SELECT cak.company_id AS companyId, COALESCE(c.company_name, cak.company_name) AS companyName, COALESCE(c.company_type, cak.company_type) AS companyType, cak.last_four AS lastFour, cak.updated_at AS keyUpdatedAt, c.fetched_at AS fetchedAt FROM company_api_keys cak LEFT JOIN companies c ON c.player_id = cak.player_id AND c.company_id = cak.company_id WHERE cak.player_id = ? ORDER BY cak.updated_at DESC").bind(playerId).all<Record<string, unknown>>(),
      db.prepare("SELECT (SELECT COUNT(*) FROM company_snapshots WHERE player_id = ?) AS companySnapshots, (SELECT COUNT(*) FROM faction_director_snapshots WHERE player_id = ?) AS directorSnapshots, (SELECT COUNT(*) FROM user_page_data WHERE player_id = ?) AS pageRecords, (SELECT COUNT(*) FROM company_financials WHERE player_id = ?) AS financialRecords, (SELECT COUNT(*) FROM api_keys WHERE player_id = ?) AS loginKeyCount, (SELECT COUNT(*) FROM company_keys WHERE player_id = ?) AS legacyCompanyKeyCount").bind(playerId, playerId, playerId, playerId, playerId, playerId).first<Record<string, unknown>>(),
    ])
    const profile = await db.prepare("SELECT company_id AS companyId, company_name AS companyName, company_type AS companyType, fetched_at AS fetchedAt FROM companies WHERE player_id = ? ORDER BY fetched_at DESC LIMIT 1").bind(playerId).first<Record<string, unknown>>()
    return jsonResponse({ member: { ...member, disabled: member.disabledAt != null, company: profile ?? null }, connections: { companies: companies.results ?? [], loginKeySaved: Number(counts?.loginKeyCount ?? 0) > 0, legacyCompanyKeySaved: Number(counts?.legacyCompanyKeyCount ?? 0) > 0 }, history: { companySnapshots: Number(counts?.companySnapshots ?? 0), directorSnapshots: Number(counts?.directorSnapshots ?? 0), pageRecords: Number(counts?.pageRecords ?? 0), financialRecords: Number(counts?.financialRecords ?? 0) } }, 200, origin)
  }
  if (memberMatch && memberMatch[2] === "status" && request.method === "POST") {
    const targetId = memberMatch[1]
    if (targetId === ADMIN_PLAYER_ID || isBuiltInPortalAdministrator(targetId)) return jsonResponse({ error: "Protected portal administrator accounts cannot be disabled from the admin panel." }, 409, origin)
    const target = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(targetId).first<{ player_id: string }>()
    if (!target) return jsonResponse({ error: "That dashboard member does not exist." }, 404, origin)
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body) || typeof body.disabled !== "boolean") return jsonResponse({ error: "Choose whether to disable or restore this member." }, 400, origin)
    const disabled = body.disabled
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 180) : ""
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO dashboard_member_status (player_id, disabled_at, disabled_by, disable_reason, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET disabled_at = excluded.disabled_at, disabled_by = excluded.disabled_by, disable_reason = excluded.disable_reason, updated_at = excluded.updated_at").bind(targetId, disabled ? now : null, disabled ? session.player_id : null, disabled ? reason || "Disabled by dashboard administrator." : null, now).run()
    if (disabled) await db.prepare("DELETE FROM sessions WHERE player_id = ?").bind(targetId).run()
    await writeAdminAudit(env, session, disabled ? "member.disabled" : "member.restored", "member", targetId, "succeeded", disabled ? "Dashboard member access disabled and active sessions revoked." : "Dashboard member access restored.", { reason: disabled ? reason : null, sessionsRevoked: disabled })
    return jsonResponse({ playerId: targetId, disabled, sessionsRevoked: disabled, updatedAt: now }, 200, origin)
  }
  if (memberMatch && (memberMatch[2] === "connection-test" || memberMatch[2] === "connection-repair") && request.method === "POST") {
    const targetId = memberMatch[1]
    const body: unknown = await request.json().catch(() => null)
    const requestedCompanyId = isRecord(body) && (typeof body.companyId === "string" || typeof body.companyId === "number") ? String(body.companyId) : ""
    const isRepair = memberMatch[2] === "connection-repair"
    try {
      let apiKey = requestedCompanyId ? await savedCompanyApiKey(env, targetId, requestedCompanyId) : null
      if (!apiKey && !requestedCompanyId) apiKey = await savedCompanyKey(env, targetId)
      if (!apiKey) apiKey = await savedKey(env, targetId)
      if (!apiKey) return jsonResponse({ error: "No saved credential is available for this account. Ask the member to reconnect; never request their key in chat." }, 409, origin)
      const validated = await validateCompanyKey(env, apiKey, targetId)
      if (requestedCompanyId && String(validated.companyId) !== requestedCompanyId) throw new Error("The saved credential returned a different company ID. No data was changed.")
      if (isRepair) await persistCompanyConnection(env, targetId, apiKey, validated, false)
      const root = companyProfileRoot(validated.profile)
      const summary = { playerId: targetId, companyId: String(validated.companyId), companyName: typeof root.name === "string" ? root.name : `Company #${validated.companyId}`, profileValid: true, employeesAvailable: validated.employees !== null, stockAvailable: validated.stock !== null, repaired: isRepair, checkedAt: new Date().toISOString() }
      await writeAdminAudit(env, session, isRepair ? "connection.repaired" : "connection.tested", "member", targetId, "succeeded", isRepair ? "Company connection validated and saved." : "Saved company connection test passed.", { companyId: String(validated.companyId) })
      return jsonResponse(summary, 200, origin)
    } catch (error) {
      await writeAdminAudit(env, session, isRepair ? "connection.repair_failed" : "connection.test_failed", "member", targetId, "failed", isRepair ? "Company connection repair failed." : "Saved company connection test failed.", { companyId: requestedCompanyId || null, error: error instanceof Error ? error.message.slice(0, 180) : "Unknown error" })
      return jsonResponse({ error: error instanceof Error ? error.message : "Company connection could not be verified." }, 502, origin)
    }
  }
  if (url.pathname === "/api/admin/jobs" && request.method === "GET") {
    const rows = await db.prepare("SELECT job_id AS jobId, job_type AS jobType, target_player_id AS targetPlayerId, target_company_id AS targetCompanyId, job_payload_json AS jobPayloadJson, status, requested_by AS requestedBy, created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt, result_json AS resultJson, error_message AS errorMessage FROM admin_jobs ORDER BY created_at DESC LIMIT ?").bind(limit).all<Record<string, unknown>>()
    return respondWithAdminReadCache({ jobs: (rows.results ?? []).map((row) => ({ ...row, refreshConfig: parseStoredJson(row.jobPayloadJson), result: parseStoredJson(row.resultJson), jobPayloadJson: undefined, resultJson: undefined })) }, 10_000)
  }
  if (url.pathname === "/api/admin/jobs" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body) || (body.jobType !== "global-refresh" && body.jobType !== "company-refresh" && body.jobType !== "endpoint-refresh")) return jsonResponse({ error: "Choose a supported administrative job type." }, 400, origin)
    if (!await readAdminBoolean(env, "manualRefreshEnabled", true)) return jsonResponse({ error: "Manual refresh operations are disabled in global settings." }, 409, origin)
    let refreshConfig: AdminEndpointRefreshConfig | null = null
    if (body.jobType === "endpoint-refresh") {
      if (!Array.isArray(body.endpoints) || !body.endpoints.length || body.endpoints.length > ADMIN_REFRESH_ENDPOINTS.length) {
        return jsonResponse({ error: "Choose one or more supported endpoint refresh targets." }, 400, origin)
      }
      const endpoints = Array.from(new Set(body.endpoints.filter((item): item is AdminRefreshEndpoint => typeof item === "string" && ADMIN_REFRESH_ENDPOINTS.includes(item as AdminRefreshEndpoint))))
      if (endpoints.length !== body.endpoints.length) return jsonResponse({ error: "One or more selected refresh endpoints are unsupported." }, 400, origin)
      const scope = body.scope === "selected" ? "selected" : body.scope === "all" ? "all" : null
      if (!scope) return jsonResponse({ error: "Choose whether to refresh all users or selected users." }, 400, origin)
      const userEndpoints = endpoints.some((endpoint) => endpoint === "company-profile" || endpoint === "company-employees" || endpoint === "company-stock")
      const rawIds = Array.isArray(body.targetPlayerIds) ? body.targetPlayerIds : []
      if (rawIds.length > 100) return jsonResponse({ error: "Select no more than 100 dashboard users per job. Run another job for additional users." }, 400, origin)
      const targetPlayerIds = Array.from(new Set(rawIds.map((value) => positiveId(value)).filter((value): value is string => Boolean(value))))
      if (scope === "selected" && userEndpoints && (!targetPlayerIds.length || targetPlayerIds.length !== new Set(rawIds).size)) {
        return jsonResponse({ error: "Selected-user refreshes require valid dashboard user IDs." }, 400, origin)
      }
      if (scope === "all" && targetPlayerIds.length) return jsonResponse({ error: "Do not include selected user IDs when the refresh scope is all users." }, 400, origin)
      if (scope === "selected" && userEndpoints) {
        const placeholders = targetPlayerIds.map(() => "?").join(",")
        const found = await db.prepare("SELECT player_id FROM players WHERE player_id IN (" + placeholders + ")").bind(...targetPlayerIds).all<{ player_id: string }>()
        if ((found.results ?? []).length !== targetPlayerIds.length) return jsonResponse({ error: "One or more selected dashboard users do not exist." }, 404, origin)
      }
      refreshConfig = { endpoints, scope, targetPlayerIds: scope === "selected" ? targetPlayerIds : [] }
    }
    const targetPlayerId = body.jobType === "company-refresh" ? positiveId(body.targetPlayerId) : null
    const targetCompanyId = body.jobType === "company-refresh" ? positiveId(body.targetCompanyId) : null
    if (body.jobType === "company-refresh" && (!targetPlayerId || !targetCompanyId)) return jsonResponse({ error: "Select a member and one of their saved company IDs for a company refresh." }, 400, origin)
    if (targetPlayerId) {
      const target = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(targetPlayerId).first<{ player_id: string }>()
      if (!target) return jsonResponse({ error: "That dashboard member does not exist." }, 404, origin)
    }
    const payloadJson = refreshConfig ? asJson(refreshConfig) : null
    const duplicate = await db.prepare("SELECT job_id FROM admin_jobs WHERE status IN ('queued','running') AND job_type = ? AND COALESCE(target_player_id,'') = ? AND COALESCE(target_company_id,'') = ? AND COALESCE(job_payload_json,'') = COALESCE(?, '') LIMIT 1").bind(body.jobType, targetPlayerId ? String(targetPlayerId) : "", targetCompanyId ? String(targetCompanyId) : "", payloadJson).first<{ job_id: string }>()
    if (duplicate) return jsonResponse({ error: "An equivalent refresh job is already queued or running.", jobId: duplicate.job_id }, 409, origin)
    const jobId = randomToken().slice(0, 20)
    const now = new Date().toISOString()
    await db.prepare("INSERT INTO admin_jobs (job_id, job_type, target_player_id, target_company_id, job_payload_json, status, requested_by, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)").bind(jobId, body.jobType, targetPlayerId ? String(targetPlayerId) : null, targetCompanyId ? String(targetCompanyId) : null, payloadJson, session.player_id, now).run()
    await writeAdminAudit(env, session, "job.queued", "job", jobId, "succeeded", "Queued " + body.jobType + ".", refreshConfig ? { endpoints: refreshConfig.endpoints, scope: refreshConfig.scope, targetPlayerCount: refreshConfig.targetPlayerIds.length } : { targetPlayerId: targetPlayerId ? String(targetPlayerId) : null, targetCompanyId: targetCompanyId ? String(targetCompanyId) : null })
    const task = runAdminJob(env, jobId)
    if (ctx?.waitUntil) ctx.waitUntil(task)
    else await task
    return jsonResponse({ jobId, status: "queued", createdAt: now }, 202, origin)
  }
  if (url.pathname === "/api/admin/settings" && request.method === "GET") {
    const rows = await db.prepare("SELECT setting_key AS settingKey, value_json AS valueJson, updated_at AS updatedAt, updated_by AS updatedBy FROM admin_settings").all<Record<string, unknown>>()
    const settings: Record<string, boolean> = { maintenanceMode: false, manualRefreshEnabled: true, historyImportEnabled: true }
    for (const row of rows.results ?? []) {
      if (row.settingKey === "maintenanceMode" || row.settingKey === "manualRefreshEnabled" || row.settingKey === "historyImportEnabled") {
        const value = parseStoredJson(row.valueJson)
        if (typeof value === "boolean") settings[String(row.settingKey)] = value
      }
    }
    return respondWithAdminReadCache({ settings, updatedAt: new Date().toISOString() }, 60_000)
  }
  if (url.pathname === "/api/admin/settings" && request.method === "POST") {
    const body: unknown = await request.json().catch(() => null)
    if (!isRecord(body) || !isRecord(body.settings)) return jsonResponse({ error: "Provide a settings object." }, 400, origin)
    const allowed = ["maintenanceMode", "manualRefreshEnabled", "historyImportEnabled"] as const
    const unknown = Object.keys(body.settings).filter((key) => !allowed.includes(key as typeof allowed[number]))
    if (unknown.length) return jsonResponse({ error: `Unsupported settings: ${unknown.join(", ")}.` }, 400, origin)
    for (const key of allowed) {
      if (body.settings[key] !== undefined && typeof body.settings[key] !== "boolean") return jsonResponse({ error: `Setting ${key} must be true or false.` }, 400, origin)
    }
    const changed: string[] = []
    for (const key of allowed) {
      if (body.settings[key] === undefined) continue
      await db.prepare("INSERT INTO admin_settings (setting_key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(key, JSON.stringify(body.settings[key]), new Date().toISOString(), session.player_id).run()
      changed.push(key)
    }
    await writeAdminAudit(env, session, "settings.updated", "settings", "global", "succeeded", "Updated global dashboard settings.", { changed })
    return jsonResponse({ saved: true, changed, settings: { maintenanceMode: await readAdminBoolean(env, "maintenanceMode", false), manualRefreshEnabled: await readAdminBoolean(env, "manualRefreshEnabled", true), historyImportEnabled: await readAdminBoolean(env, "historyImportEnabled", true) } }, 200, origin)
  }
  if (url.pathname === "/api/admin/history/summary" && request.method === "GET") {
    const stats = await db.prepare("SELECT (SELECT COUNT(*) FROM companies) AS companies, (SELECT COUNT(*) FROM company_financials) AS financialRecords, (SELECT COUNT(*) FROM company_snapshots) AS companySnapshots, (SELECT COUNT(*) FROM faction_director_snapshots) AS directorSnapshots, (SELECT COUNT(*) FROM user_page_data) AS pageRecords").first<Record<string, unknown>>()
    const latest = await db.prepare("SELECT MAX(fetched_at) AS latestCompanySnapshot FROM company_snapshots").first<{ latestCompanySnapshot: string | null }>()
    return respondWithAdminReadCache({ stats: stats ?? {}, latestCompanySnapshot: latest?.latestCompanySnapshot ?? null, backupMode: "owner-matched merge; credentials and sessions excluded" }, 60_000)
  }
  if (url.pathname === "/api/admin/history/backup" && request.method === "GET") {
    const playerId = positiveId(url.searchParams.get("playerId"))
    if (!playerId) return jsonResponse({ error: "Select a valid dashboard member to export." }, 400, origin)
    try {
      const backup = await adminBackupForPlayer(env, String(playerId))
      await writeAdminAudit(env, session, "history.backup_exported", "member", String(playerId), "succeeded", "Exported a dashboard member backup; credentials and sessions were excluded.", { counts: adminBackupCounts(backup.storage as Record<string, unknown>) })
      return jsonResponse(backup, 200, origin, { "content-disposition": `attachment; filename="ncd-admin-backup-${playerId}.json"` })
    } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : "Could not export this member's data." }, 404, origin) }
  }
  if (url.pathname === "/api/admin/history/restore" && request.method === "POST") {
    const targetPlayerId = positiveId(url.searchParams.get("playerId"))
    if (!targetPlayerId) return jsonResponse({ error: "Select the dashboard member whose history should be restored." }, 400, origin)
    const restoreTarget = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(String(targetPlayerId)).first<{ player_id: string }>()
    if (!restoreTarget) return jsonResponse({ error: "That dashboard member does not exist." }, 404, origin)
    if (!await readAdminBoolean(env, "historyImportEnabled", true)) return jsonResponse({ error: "History imports and restores are disabled in global settings." }, 409, origin)
    const raw = await request.text()
    if (raw.length > 10_000_000) return jsonResponse({ error: "The JSON backup is too large. Keep imports under 10 MB." }, 413, origin)
    let parsed: unknown
    try { parsed = JSON.parse(raw) as unknown } catch { return jsonResponse({ error: "Upload a valid JSON backup." }, 400, origin) }
    if (!isRecord(parsed) || !isRecord(parsed.player) || String(parsed.player.id ?? "") !== String(targetPlayerId) || !((parsed.format === "naughty-company-dashboard-admin-backup" || parsed.format === "naughty-company-dashboard-backup") && parsed.version === 1) || !isRecord(parsed.storage)) {
      await writeAdminAudit(env, session, "history.restore_rejected", "member", String(targetPlayerId), "failed", "Rejected a backup with an unsupported format or owner mismatch.")
      return jsonResponse({ error: "Backup format or owner does not match the selected dashboard member. The restore was not applied." }, 400, origin)
    }
    const storage = parsed.storage
    const counts = adminBackupCounts(storage)
    const limits: Record<string, number> = { companies: 100, financials: 100, companySnapshots: 10000, directorSnapshots: 10000, pageData: 20, sharingPreferences: 1000 }
    for (const key of Object.keys(limits)) if (Array.isArray(storage[key]) && (storage[key] as unknown[]).length > limits[key]) return jsonResponse({ error: `Backup exceeds the supported ${key} limit.` }, 413, origin)
    if (url.searchParams.get("preview") === "1") {
      await writeAdminAudit(env, session, "history.restore_previewed", "member", String(targetPlayerId), "succeeded", "Validated a dashboard history restore without applying it.", { counts })
      return jsonResponse({ preview: true, targetPlayerId: String(targetPlayerId), counts, warnings: ["Restore merges records and does not delete existing records.", "API credentials, sessions, and administrator settings are excluded.", "Confirm the target Torn ID and backup timestamp before applying."] }, 200, origin)
    }
    const confirmation = request.headers.get("x-admin-confirm-restore")
    if (confirmation !== "yes") return jsonResponse({ error: "Restore requires explicit confirmation after preview." }, 428, origin)
    try {
      const restored = await restoreAdminBackup(env, String(targetPlayerId), parsed)
      await writeAdminAudit(env, session, "history.restore_applied", "member", String(targetPlayerId), "succeeded", "Restored a validated owner-matched backup by merging historical records.", { counts: restored, exportedAt: parsed.exportedAt ?? null })
      return jsonResponse({ restored: true, targetPlayerId: String(targetPlayerId), counts: restored, message: "Backup records were merged. Existing unrelated records, API credentials, and sessions were left intact." }, 200, origin)
    } catch (error) {
      await writeAdminAudit(env, session, "history.restore_failed", "member", String(targetPlayerId), "failed", "A validated history restore failed.", { counts, error: error instanceof Error ? error.message.slice(0, 180) : "Unknown error" })
      return jsonResponse({ error: "Restore could not be completed. Existing records were not intentionally deleted; inspect the audit log before retrying." }, 500, origin)
    }
  }
  if (url.pathname === "/api/admin/audit" && request.method === "GET") {
    const before = Math.max(0, Number(url.searchParams.get("before") || 0) || 0)
    const rows = before ? await db.prepare("SELECT id, actor_player_id AS actorPlayerId, actor_player_name AS actorPlayerName, action, target_type AS targetType, target_id AS targetId, outcome, summary, details_json AS detailsJson, created_at AS createdAt FROM admin_audit_log WHERE id < ? ORDER BY id DESC LIMIT ?").bind(before, limit).all<Record<string, unknown>>() : await db.prepare("SELECT id, actor_player_id AS actorPlayerId, actor_player_name AS actorPlayerName, action, target_type AS targetType, target_id AS targetId, outcome, summary, details_json AS detailsJson, created_at AS createdAt FROM admin_audit_log ORDER BY id DESC LIMIT ?").bind(limit).all<Record<string, unknown>>()
    return respondWithAdminReadCache({ events: (rows.results ?? []).map((row) => ({ ...row, details: parseStoredJson(row.detailsJson), detailsJson: undefined })) }, 10_000)
  }
  return jsonResponse({ error: "Administration route not found." }, 404, origin)
}

async function runUserBattleStatsRefresh(env: WorkerEnv, playerId: string): Promise<void> {
  const db = requireDb(env)
  const now = new Date().toISOString()
  const memberStatus = await db.prepare("SELECT disabled_at AS disabledAt FROM dashboard_member_status WHERE player_id = ?")
    .bind(playerId).first<{ disabledAt: string | null }>()
  if (memberStatus?.disabledAt) return
  const consent = await db.prepare("SELECT consent_version AS consentVersion, policy_version AS policyVersion, api_key_usage_accepted AS apiKeyUsageAccepted, api_key_consent_fingerprint AS apiKeyConsentFingerprint FROM portal_user_consents WHERE player_id = ?")
    .bind(playerId).first<PortalConsentRecord>()
  if (!(await portalConsentIsCurrent(env, playerId, consent))) {
    await db.prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
      .bind("Current portal consent or the saved API-key fingerprint is unavailable.", now, playerId).run()
    return
  }
  const apiKey = await savedKey(env, playerId)
  if (!apiKey) {
    await db.prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
      .bind("The saved Portal key is unavailable.", now, playerId).run()
    return
  }
  const fetcher = env.TORN_API_FIXTURE?.fetch.bind(env.TORN_API_FIXTURE) || fetch
  const response = await trackedTornFetch("hourly-user-battle-stats", "https://api.torn.com/v2/user/battlestats", {
    headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json", "X-Http-Status-Codes": "true" },
    signal: AbortSignal.timeout(12000),
  }, fetcher, playerId)
  const payload: unknown = await response.json().catch(() => null)
  const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
  if (!response.ok || apiError) {
    const code = typeof apiError?.code === "number" ? apiError.code : null
    const detail = code === null ? "Torn Battle Stats refresh failed." : `Torn API error ${code}: ${typeof apiError?.error === "string" ? apiError.error : "request failed"}`
    await db.prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
      .bind(detail.slice(0, 220), now, playerId).run()
    return
  }
  const stats = parseTornUserBattleStats(payload)
  if (!stats) {
    await db.prepare("UPDATE member_battle_stats_snapshots SET last_error = ?, updated_at = ? WHERE player_id = ?")
      .bind("Torn returned an incomplete Battle Stats response.", now, playerId).run()
    return
  }
  const root = isRecord(payload) ? payload : {}
  const sourceTimestamp = typeof root.timestamp === "number" && Number.isFinite(root.timestamp) ? Math.floor(root.timestamp) : null
  const previous = await db.prepare("SELECT source_timestamp AS sourceTimestamp FROM member_battle_stats_snapshots WHERE player_id = ?")
    .bind(playerId).first<{ sourceTimestamp: number | null }>()
  const previousSource = previous?.sourceTimestamp == null ? null : Number(previous.sourceTimestamp)
  const isOlder = previousSource !== null && (sourceTimestamp === null || sourceTimestamp < previousSource)
  if (isOlder) return

  await db.prepare("INSERT INTO member_battle_stats_snapshots (player_id, captured_at, source_timestamp, stats_json, last_attempt_at, last_error, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?) ON CONFLICT(player_id) DO UPDATE SET captured_at = excluded.captured_at, source_timestamp = excluded.source_timestamp, stats_json = excluded.stats_json, last_attempt_at = excluded.last_attempt_at, last_error = NULL, updated_at = excluded.updated_at WHERE member_battle_stats_snapshots.source_timestamp IS NULL OR (excluded.source_timestamp IS NOT NULL AND excluded.source_timestamp >= member_battle_stats_snapshots.source_timestamp)")
    .bind(playerId, now, sourceTimestamp, asJson(isRecord(root.battlestats) ? root.battlestats : stats), now, now).run()

  // Reuse main's consent-gated, bounded incremental gym-history collector.
  await enqueueGymTrainingHistoryAfterBattleStatsChange(env, playerId, stats)
}

async function enqueueHourlyUserBattleStatsRefresh(env: WorkerEnv, scheduledTime: number): Promise<number> {
  if (!env.DB || !env.GLOBAL_RANKINGS_QUEUE) return 0
  const db = requireDb(env)
  const factionIds = await getActiveOrganizationFactionIds(env)
  if (!factionIds.length) return 0
  const cutoff = new Date(scheduledTime - 55 * 60 * 1000).toISOString()
  const placeholders = factionIds.map(() => "?").join(",")
  const candidates = await db.prepare(
    `SELECT p.player_id AS playerId FROM players p
     JOIN api_keys k ON k.player_id = p.player_id
     JOIN portal_user_consents c ON c.player_id = p.player_id AND c.api_key_usage_accepted = 1
     LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id
     LEFT JOIN member_battle_stats_snapshots b ON b.player_id = p.player_id
     WHERE p.faction_id IN (${placeholders}) AND st.disabled_at IS NULL
       AND (b.last_attempt_at IS NULL OR b.last_attempt_at <= ?)
     ORDER BY COALESCE(b.last_attempt_at, '') ASC, p.player_id LIMIT 25`,
  ).bind(...factionIds, cutoff).all<{ playerId: string }>()
  let queued = 0
  for (const row of candidates.results ?? []) {
    const now = new Date(scheduledTime).toISOString()
    const claim = await db.prepare("INSERT INTO member_battle_stats_snapshots (player_id, last_attempt_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, last_error = NULL, updated_at = excluded.updated_at WHERE member_battle_stats_snapshots.last_attempt_at IS NULL OR member_battle_stats_snapshots.last_attempt_at <= ?")
      .bind(row.playerId, now, now, cutoff).run()
    if (Number(claim.meta?.changes ?? 0) < 1) continue
    try {
      await env.GLOBAL_RANKINGS_QUEUE.send({ kind: "hourly-user-battle-stats-refresh", playerId: row.playerId })
      queued++
    } catch {
      await db.prepare("UPDATE member_battle_stats_snapshots SET last_attempt_at = NULL, last_error = ?, updated_at = ? WHERE player_id = ?")
        .bind("Hourly Battle Stats refresh could not be queued.", new Date().toISOString(), row.playerId).run()
    }
  }
  return queued
}

async function runFiveMinuteScheduledJobs(env: WorkerEnv, scheduledTime: number): Promise<void> {
  // Keep membership and event-window timing on the five-minute clock.
  // Weekly collection begins Sunday 19:10 EST (Monday 00:10 UTC); periodic
  // fifteen-minute checks retry failed or delayed captures.
  // Roster history is hourly; regular personalstats and gym-energy samples are every four hours.
  // One source outage must not suppress the other scheduled work.
  const schedulerBucket = Math.floor(scheduledTime / FIVE_MINUTE_SCHEDULER_TICK_MS)
  const weeklyBoundaryMs = weeklyFactionBoundaryStart(scheduledTime)
  const weeklyRetryTick = schedulerBucket % FACTION_WEEKLY_RETRY_TICK_INTERVAL === 0
  try { await enqueueHourlyUserBattleStatsRefresh(env, scheduledTime) } catch { /* The per-member hourly claim window retries safely on the next five-minute tick. */ }
  if (schedulerBucket % FACTION_MEMBERSHIP_REVALIDATION_TICK_INTERVAL === 0) {
    try { await revalidateFactionMembershipBatch(env, scheduledTime) } catch { /* Retry stale members on a later tick. */ }
  }
  try { await enqueueFactionPerformanceCollections(env, scheduledTime) } catch { /* Idempotent schedule buckets retry on a later tick. */ }
  if (scheduledTime >= FIRST_EST_WEEKLY_BOUNDARY_AT && (weeklyRetryTick || scheduledTime === weeklyBoundaryMs)) {
    const factionIds = await getActiveOrganizationFactionIds(env)
    for (const factionId of factionIds) {
      try { await enqueueFactionWeeklyBoundaryRun(env, scheduledTime, undefined, factionId) } catch { /* Retry this faction's unique weekly boundary on the next reconciliation tick. */ }
      try { await enqueueFactionBattleStatsBoundaryRun(env, scheduledTime, factionId) } catch { /* Retry this faction's TornStats weekly boundary on the next reconciliation tick. */ }
    }
  }
  if (weeklyRetryTick) {
    const factionIds = await getActiveOrganizationFactionIds(env)
    const reportWeekStart = scheduledTime >= FIRST_EST_WEEKLY_BOUNDARY_AT
      ? weeklyFactionPreviousBoundaryStart(weeklyBoundaryMs)
      : weeklyFactionPreviousBoundaryStart(weeklyFactionWindowStart(scheduledTime))
    for (const factionId of factionIds) {
      try { await finalizeFactionWeeklyReport(env, reportWeekStart, factionId) } catch { /* Finalization retries after this faction's ending captures become terminal. */ }
    }
  }
  try { await enqueueScheduledHalloweenSnapshots(env, scheduledTime) } catch { /* Retry the next event sweep. */ }
}

export default {
  async queue(batch: { messages: QueueMessage[]; queue?: string }, env: WorkerEnv): Promise<void> {
    const meter = new D1RequestReadMeter()
    env = { ...env, DB: env.DB ? meter.wrapDatabase(env.DB) : undefined }
    try {
      await handleGlobalRankingQueueBatch(batch, env)
    } finally {
      meter.finish({ eventType: "queue", queue: batch.queue ?? null, messageCount: batch.messages.length })
    }
  },
  async scheduled(controller: { scheduledTime: number; cron: string }, env: WorkerEnv, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    const meter = new D1RequestReadMeter()
    env = { ...env, DB: env.DB ? meter.wrapDatabase(env.DB) : undefined }
    ctx = meter.wrapWaitUntil(ctx)
    try {
      if (controller.cron.trim() === "*/5 * * * *") {
        ctx.waitUntil(runFiveMinuteScheduledJobs(env, controller.scheduledTime))
        return
      }
      ctx.waitUntil(runScheduledAutomation(controller, env))
    } finally {
      meter.finish({ eventType: "scheduled", cron: controller.cron.trim() })
    }
  },
  async fetch(request: Request, env: WorkerEnv, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    const meter = new D1RequestReadMeter()
    env = { ...env, DB: env.DB ? meter.wrapDatabase(env.DB) : undefined }
    ctx = meter.wrapWaitUntil(ctx)
    const requestStartedAt = Date.now()
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID()
    const route = new URL(request.url).pathname.replace(/\/\d+(?=\/|$)/g, "/:id")
    try {
      const origin = allowedOrigin(request, env)
    if (!origin) return jsonResponse({ error: "Origin not allowed." }, 403)
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST, DELETE, OPTIONS", "access-control-allow-headers": "Authorization, Content-Type, X-Admin-Confirm-Restore", "access-control-max-age": "86400", vary: "Origin" } })
    const url = new URL(request.url)

    // The first-login policy acknowledgement is the portal-wide gate. Consent
    // management and authentication endpoints stay reachable so an incomplete
    // setup can be completed or the user can sign out.
    const consentExemptPaths = new Set([
      "/health",
      "/api/auth/sign-in",
      "/api/auth/session",
      "/api/auth/sign-out",
      "/api/auth/sign-out-all",
      "/api/me/portal-consent",
    ])
    let consentSessionForRequest: Session | null | undefined
    if (!consentExemptPaths.has(url.pathname)) {
      const consentSession = await authenticate(request, env)
      consentSessionForRequest = consentSession
      if (consentSession) {
        const portalConsent = await requireDb(env).prepare(
          "SELECT consent_version AS consentVersion, policy_version AS policyVersion, api_key_usage_accepted AS apiKeyUsageAccepted, api_key_consent_fingerprint AS apiKeyConsentFingerprint FROM portal_user_consents WHERE player_id = ?",
        ).bind(consentSession.player_id).first<PortalConsentRecord>()
        if (!(await portalConsentIsCurrent(env, consentSession.player_id, portalConsent))) {
          return jsonResponse({
            error: "Complete the Naughty Family privacy and data preferences before using the portal.",
            setupRequired: true,
          }, 428, origin)
        }
      }
    }

    // Organization setup and faction-scoped administration are separate from
    // global SharpSplinter administration and reuse the already-verified session.
    const organizationResponse = await handleOrganizationRequest(request, env, origin, consentSessionForRequest)
    if (organizationResponse) return organizationResponse

    // Only explicitly migrated faction modules may bypass the tenant gate.
    // Every allowlisted route must derive its scope from the authenticated
    // faction and require an active organization registration.
    const tenantSession = consentSessionForRequest === undefined
      ? await authenticate(request, env)
      : consentSessionForRequest
    if (
      tenantSession &&
      tenantSession.faction_id &&
      tenantSession.faction_id !== NAUGHTY_SOULS_FACTION_ID &&
      Number(tenantSession.is_admin) !== 1
    ) {
      const personalPath = url.pathname.startsWith("/api/auth/") ||
        url.pathname.startsWith("/api/me/") ||
        url.pathname.startsWith("/api/company/") ||
        url.pathname.startsWith("/api/automation/") ||
        url.pathname.startsWith("/api/insights/") ||
        url.pathname.startsWith("/api/organization/")
      // The director directory and comparison module has its own faction-keyed
      // storage and consent checks after migration 0046.
      const tenantScopedFactionPaths = new Set([
        "/api/faction/activity", "/api/faction/weekly-history", "/api/faction/weekly-rankings",
        "/api/faction/rw-rankings", "/api/faction/weekly-battle-stats", "/api/faction/performance",
        "/api/faction/stats", "/api/faction/directors", "/api/faction/compare",
      ])
      if (!personalPath && !tenantScopedFactionPaths.has(url.pathname)) {
        return jsonResponse({
          error: "This organization is configured, but this portal module is still limited to the original Naughty Souls tenant. Your organization's keys, factions, roles, and supported CORE rankings are available in the Administration Portal.",
          tenantFeatureGate: true,
        }, 403, origin)
      }
    }

    // The portal consent gate already performed full session/authz validation.
    // Reuse that session for admin routes instead of repeating the same D1 reads.
    const adminResponse = await handleAdminRequest(request, env, origin, ctx, consentSessionForRequest)
    if (adminResponse) return adminResponse
    const automationResponse = await handleAutomationRequest(request, env, origin)
    if (automationResponse) return automationResponse
    const insightsResponse = await handleUserInsightsRequest(request, env, origin)
    if (insightsResponse) return insightsResponse
    if (url.pathname === "/health" && request.method === "GET") {
      const checkedAt = new Date().toISOString()
      const keyEncryption = env.KEY_ENCRYPTION_SECRET && env.KEY_ENCRYPTION_SECRET.length >= 32 ? "ok" : "missing"
      try { await requireDb(env).prepare("SELECT 1 AS ok").first<{ ok: number }>(); return jsonResponse({ ok: true, service: "naughtyfamily-api", database: "ok", keyEncryption, checkedAt }, 200, origin) }
      catch { return jsonResponse({ ok: false, service: "naughtyfamily-api", database: "error", keyEncryption, checkedAt }, 503, origin) }
    }
    if (url.pathname === "/api/auth/sign-in" && request.method === "POST") {
      try {
        const body: unknown = await request.json().catch(() => null)
        const apiKey = isRecord(body) && typeof body.apiKey === "string" ? body.apiKey.trim() : ""
        if (!apiKey) return jsonResponse({ error: "A Torn API key is required." }, 400, origin)

        // The login key proves the player's Torn identity and current faction.
        // Organization membership and leadership are checked separately; an
        // unregistered faction receives a limited first-use setup session.
        const player = await validateTornKey(apiKey)
        const db = requireDb(env)
        const memberStatus = await db.prepare("SELECT disabled_at FROM dashboard_member_status WHERE player_id = ?").bind(player.id).first<{ disabled_at: string | null }>()
        if (memberStatus?.disabled_at) return jsonResponse({ error: "Dashboard access for this account has been disabled. Contact the dashboard administrator." }, 403, origin)
        const existingOrganizationFaction = await db.prepare(
          "SELECT organization_id AS organizationId FROM organization_factions WHERE faction_id = ? AND status = 'active' LIMIT 1",
        ).bind(player.factionId).first<{ organizationId: string }>()
        const activeGlobalRole = await db.prepare(
          "SELECT player_id FROM administrators WHERE player_id = ? AND revoked_at IS NULL",
        ).bind(player.id).first<{ player_id: string }>()
        const isPlatformAdministrator = player.id === ADMIN_PLAYER_ID || isBuiltInPortalAdministrator(player.id) || Boolean(activeGlobalRole)
        const isLegacyNaughtySoulsFaction = player.factionId === NAUGHTY_SOULS_FACTION_ID
        if (!existingOrganizationFaction && !isPlatformAdministrator && !isLegacyNaughtySoulsFaction) {
          try {
            await verifyFactionApiKeyAccess(env, apiKey, player.factionId, player)
          } catch {
            // An unregistered faction has no tenant to authorize its members
            // yet. Only a verifiable Leader/Co-leader/Admin may initialize it.
            // Fail closed when Torn cannot verify the position.
            return jsonResponse({
              error: "This faction has not initialized its portal workspace. Only a current faction Leader, Co-leader, or designated Admin can sign in to complete first-use setup.",
              setupRequired: true,
            }, 403, origin)
          }
        }

        const now = new Date().toISOString()
        await db.prepare("INSERT INTO players (player_id, player_name, created_at, updated_at, faction_id, faction_verified_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET player_name = excluded.player_name, updated_at = excluded.updated_at, faction_id = excluded.faction_id, faction_verified_at = excluded.faction_verified_at").bind(player.id, player.name, now, now, player.factionId, now).run()

        // Bootstrap the original owner ID once. A later explicit revocation is
        // retained because INSERT OR IGNORE never reactivates a revoked row.
        if (player.id === ADMIN_PLAYER_ID) {
          await db.prepare("INSERT OR IGNORE INTO administrators (player_id, granted_by, granted_at) VALUES (?, ?, ?)").bind(player.id, player.id, now).run()
        }
        const adminRole = await db.prepare("SELECT player_id FROM administrators WHERE player_id = ? AND revoked_at IS NULL").bind(player.id).first<{ player_id: string }>()
        if (await readAdminBoolean(env, "maintenanceMode", false) && !adminRole && !isBuiltInPortalAdministrator(player.id)) {
          return jsonResponse({ error: "The dashboard is in maintenance mode. Please try again later." }, 503, origin)
        }

        const priorKey = await savedKey(env, player.id).catch(() => null)
        if (priorKey !== apiKey) {
          if (priorKey) await invalidateMemberKeyDependents(env, player.id, priorKey)
          await saveKey(env, player.id, apiKey)
        }
        const token = randomToken()
        const expiresAt = Math.floor(Date.now() / 1000) + 30 * DAY
        await db.prepare("INSERT INTO sessions (token_hash, player_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), player.id, expiresAt, now).run()
        const [meta, portalConsent, organization, factionMembership] = await Promise.all([
          db.prepare("SELECT last_four, updated_at FROM api_keys WHERE player_id = ?").bind(player.id).first<{ last_four: string; updated_at: string }>(),
          db.prepare("SELECT consent_version AS consentVersion, policy_version AS policyVersion, api_key_usage_accepted AS apiKeyUsageAccepted, api_key_consent_fingerprint AS apiKeyConsentFingerprint FROM portal_user_consents WHERE player_id = ?")
            .bind(player.id).first<PortalConsentRecord>(),
          db.prepare("SELECT f.organization_id AS organizationId, m.organization_role AS organizationRole, o.organization_name AS organizationName, o.organization_type AS organizationType FROM organization_factions f JOIN organizations o ON o.organization_id = f.organization_id AND o.status = 'active' LEFT JOIN organization_members m ON m.organization_id = f.organization_id AND m.player_id = ? AND m.revoked_at IS NULL WHERE f.faction_id = ? AND f.status = 'active' LIMIT 1")
            .bind(player.id, player.factionId).first<{ organizationId: string; organizationRole: string | null; organizationName: string; organizationType: string }>(),
          db.prepare("SELECT position, last_seen_at AS lastSeenAt FROM faction_membership_intervals WHERE faction_id = ? AND user_id = ? AND left_observed_at IS NULL LIMIT 1")
            .bind(player.factionId, player.id).first<{ position: string | null; lastSeenAt: string | null }>(),
        ])
        return jsonResponse({
          token,
          expiresAt,
          player,
          isAdmin: Boolean(adminRole) || isBuiltInPortalAdministrator(player.id),
          canManageOrganization: Boolean(organizationRoleIsAdmin(organization?.organizationRole) || adminRole || isBuiltInPortalAdministrator(player.id)),
          canExportFactionData: hasRecentlyVerifiedFactionExportPosition(factionMembership?.position, factionMembership?.lastSeenAt),
          organizationSetupRequired: !organization,
          organization: organization ? {
            organizationId: organization.organizationId,
            organizationName: organization.organizationName,
            organizationType: organization.organizationType,
          } : null,
          setupRequired: !(await portalConsentIsCurrent(env, player.id, portalConsent)),
          key: { saved: true, lastFour: meta?.last_four, updatedAt: meta?.updated_at },
        }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }
    if (url.pathname === "/api/auth/session" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const [key, portalConsent] = await Promise.all([
        requireDb(env).prepare("SELECT last_four, updated_at FROM api_keys WHERE player_id = ?").bind(session.player_id).first<{ last_four: string; updated_at: string }>(),
        requireDb(env).prepare("SELECT consent_version AS consentVersion, policy_version AS policyVersion, api_key_usage_accepted AS apiKeyUsageAccepted, api_key_consent_fingerprint AS apiKeyConsentFingerprint FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<PortalConsentRecord>(),
      ])
      return jsonResponse({
        player: { id: session.player_id, name: session.player_name },
        isAdmin: session.is_admin === 1,
        canManageOrganization: session.is_admin === 1 || session.organization_role === "owner" || session.organization_role === "admin",
        canExportFactionData: hasRecentlyVerifiedFactionExportPosition(session.faction_position, session.faction_position_verified_at),
        organizationSetupRequired: !session.organization_id,
        organization: session.organization_id ? {
          organizationId: session.organization_id,
          organizationName: session.organization_name ?? null,
          organizationType: session.organization_type ?? null,
          factionId: session.faction_id ?? null,
          factionName: session.faction_name ?? null,
          role: session.organization_role ?? null,
        } : null,
        setupRequired: !(await portalConsentIsCurrent(env, session.player_id, portalConsent)),
        key: key ? { saved: true, lastFour: key.last_four, updatedAt: key.updated_at } : { saved: false },
      }, 200, origin)
    }

    if (url.pathname === "/api/me/portal-consent" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const consent = await requireDb(env).prepare(
        "SELECT consent_version AS consentVersion, policy_version AS policyVersion, policy_acknowledged_at AS acknowledgedAt, api_key_usage_accepted AS apiKeyUsageAccepted, api_key_consent_acknowledged_at AS apiKeyConsentAcknowledgedAt, api_key_consent_fingerprint AS apiKeyConsentFingerprint, historical_collection_enabled AS historicalCollectionEnabled, private_data_visibility AS privateDataVisibility, share_halloween_history AS shareHalloweenHistory, share_private_live AS sharePrivateLive, share_networth AS shareNetworth, created_at AS createdAt, updated_at AS updatedAt FROM portal_user_consents WHERE player_id = ?",
      ).bind(session.player_id).first<Record<string, unknown> & PortalConsentRecord>()
      const consentCurrent = await portalConsentIsCurrent(env, session.player_id, consent)
      const policyAcknowledgementRequired = consent?.consentVersion !== PORTAL_CONSENT_VERSION ||
        consent?.policyVersion !== PORTAL_POLICY_VERSION
      return jsonResponse({
        required: policyAcknowledgementRequired || !consentCurrent,
        policyAcknowledgementRequired,
        consent: consent ? {
          ...consent,
          apiKeyUsageAccepted: consentCurrent,
          apiKeyConsentAcknowledgedAt: consent.apiKeyConsentAcknowledgedAt ?? null,
          historicalCollectionEnabled: Number(consent.historicalCollectionEnabled) === 1,
          shareHalloweenHistory: Number(consent.shareHalloweenHistory) === 1,
          sharePrivateLive: Number(consent.sharePrivateLive) === 1,
          shareNetworth: Number(consent.shareNetworth) === 1,
        } : null,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/portal-consent" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const body: unknown = await request.json().catch(() => null)
      if (!isRecord(body) || body.policyAccepted !== true || body.apiKeyUsageAccepted !== true ||
          body.consentVersion !== PORTAL_CONSENT_VERSION) {
        return jsonResponse({ error: "Acknowledge the current privacy policy and confirm authorization to use your own Torn API key." }, 400, origin)
      }
      const apiKeyConsentFingerprint = await currentPortalApiKeyFingerprint(env, session.player_id)
      if (!apiKeyConsentFingerprint) return jsonResponse({ error: "Your primary portal API key is missing. Sign in again with your own Torn key before completing consent." }, 409, origin)
      const historicalCollectionEnabled = true
      const privateDataVisibility = normalizePrivateDataVisibility(body.privateDataVisibility)
      const shareHalloweenHistory = privateDataVisibility !== "self"
      const sharePrivateLive = privateDataVisibility !== "self"
      const shareNetworth = sharePrivateLive && body.shareNetworth === true
      const now = new Date().toISOString()
      const db = requireDb(env)
      await db.prepare(
        "INSERT INTO portal_user_consents (player_id, consent_version, policy_version, policy_acknowledged_at, api_key_usage_accepted, api_key_access_type, api_key_consent_acknowledged_at, api_key_consent_fingerprint, historical_collection_enabled, private_data_visibility, share_halloween_history, share_private_live, share_networth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET consent_version = excluded.consent_version, policy_version = excluded.policy_version, policy_acknowledged_at = excluded.policy_acknowledged_at, api_key_usage_accepted = excluded.api_key_usage_accepted, api_key_access_type = excluded.api_key_access_type, api_key_consent_acknowledged_at = excluded.api_key_consent_acknowledged_at, api_key_consent_fingerprint = excluded.api_key_consent_fingerprint, historical_collection_enabled = excluded.historical_collection_enabled, private_data_visibility = excluded.private_data_visibility, share_halloween_history = excluded.share_halloween_history, share_private_live = excluded.share_private_live, share_networth = excluded.share_networth, updated_at = excluded.updated_at",
      ).bind(
        session.player_id, PORTAL_CONSENT_VERSION, PORTAL_POLICY_VERSION, now,
        1, null, now, apiKeyConsentFingerprint,
        1, privateDataVisibility, shareHalloweenHistory ? 1 : 0, sharePrivateLive ? 1 : 0, shareNetworth ? 1 : 0, now, now,
      ).run()

      if (!sharePrivateLive) {
        await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ?").bind(session.player_id).run()
        await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ?").bind(session.player_id).run()
      } else {
        await db.prepare("UPDATE member_private_live_keys SET include_networth = ?, updated_at = ? WHERE player_id = ?")
          .bind(shareNetworth ? 1 : 0, now, session.player_id).run()
      }
      return jsonResponse({
        saved: true,
        setupRequired: false,
        consent: {
          consentVersion: PORTAL_CONSENT_VERSION,
          policyVersion: PORTAL_POLICY_VERSION,
          acknowledgedAt: now,
          apiKeyUsageAccepted: true,
          apiKeyConsentAcknowledgedAt: now,
          historicalCollectionEnabled,
          privateDataVisibility,
          shareHalloweenHistory,
          sharePrivateLive,
          shareNetworth,
        },
      }, 200, origin)
    }

    if (url.pathname === "/api/auth/key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      try {
        const body: unknown = await request.json().catch(() => null)
        const apiKey = isRecord(body) && typeof body.apiKey === "string" ? body.apiKey.trim() : ""
        if (!apiKey) return jsonResponse({ error: "A Torn API key is required." }, 400, origin)
        const player = await validateTornKey(apiKey)
        if (player.id !== session.player_id) return jsonResponse({ error: "That key belongs to a different Torn player. Sign out and sign in as that player to switch accounts." }, 403, origin)
        const priorKey = await savedKey(env, player.id).catch(() => null)
        if (priorKey !== apiKey) {
          if (priorKey) await invalidateMemberKeyDependents(env, player.id, priorKey)
          await saveKey(env, player.id, apiKey)
        }
        return jsonResponse({ saved: true, lastFour: apiKey.slice(-4), updatedAt: new Date().toISOString(), dependentConnectionsReset: priorKey !== null && priorKey !== apiKey }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }

    if (url.pathname === "/api/me/private-live/key" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      const [key, snapshot] = await Promise.all([
        db.prepare("SELECT last_four, include_networth, share_with_faction, consent_version, consented_at, last_validated_at, last_attempt_at, last_collected_at, last_error, created_at, updated_at FROM member_private_live_keys WHERE player_id = ? AND faction_id = ?")
          .bind(session.player_id, factionId).first<Record<string, unknown>>(),
        db.prepare("SELECT captured_at, bars_json, cooldowns_json, networth_json, source_timestamps_json FROM faction_member_private_live_snapshots WHERE player_id = ? AND faction_id = ?")
          .bind(session.player_id, factionId).first<Record<string, unknown>>(),
      ])
      return jsonResponse({
        connected: Boolean(key),
        key: key ? {
          lastFour: String(key.last_four ?? ""),
          includeNetworth: Number(key.include_networth) === 1,
          shareWithFaction: Number(key.share_with_faction) === 1,
          consentVersion: String(key.consent_version ?? ""),
          consentedAt: key.consented_at ?? null,
          lastValidatedAt: key.last_validated_at ?? null,
          lastAttemptAt: key.last_attempt_at ?? null,
          lastCollectedAt: key.last_collected_at ?? null,
          lastError: key.last_error ?? null,
          updatedAt: key.updated_at ?? null,
        } : null,
        snapshot: snapshot ? {
          capturedAt: snapshot.captured_at,
          bars: safeStoredJson(snapshot.bars_json),
          cooldowns: safeStoredJson(snapshot.cooldowns_json),
          networth: safeStoredJson(snapshot.networth_json),
          sourceTimestamps: safeStoredJson(snapshot.source_timestamps_json),
        } : null,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/private-live/key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      try {
        const apiKey = await savedKey(env, session.player_id) ?? ""
        const centralPreferences = await requireDb(env).prepare(
          "SELECT private_data_visibility AS privateDataVisibility, share_networth AS shareNetworth FROM portal_user_consents WHERE player_id = ?",
        ).bind(session.player_id).first<{ privateDataVisibility: string; shareNetworth: number }>()
        if (normalizePrivateDataVisibility(centralPreferences?.privateDataVisibility) === "self") {
          return jsonResponse({ error: "Choose a faction visibility level in your central portal data preferences before connecting live faction data." }, 409, origin)
        }
        let includeNetworth = Number(centralPreferences?.shareNetworth) === 1
        if (!apiKey) return jsonResponse({ error: "Sign in with your single Naughty Family Portal Torn API key before enabling private live data." }, 409, origin)
        if (!await claimPrivateLiveRequest(env, session.player_id)) {
          return jsonResponse({ error: "A private live Torn request was made recently. Please wait 30 seconds before connecting or refreshing again." }, 429, origin, { "retry-after": "30" })
        }

        // Never trust a player ID supplied in the request. The key must belong
        // to the already-authenticated session owner before any data is read.
        await validatePrivateLiveKeyOwner(env, apiKey, session.player_id)
        const live = await fetchPrivateLiveBase(env, apiKey)
        let networth: ReturnType<typeof parsePrivateLiveNetworth> | null = null
        let networthSourceTimestamp: number | null = null
        let networthWarning: string | null = null
        if (includeNetworth) {
          try {
            const networthPayload = await fetchPrivateLiveSelection(env, apiKey, "networth")
            networth = parsePrivateLiveNetworth(networthPayload)
            if (isRecord(networthPayload) && typeof networthPayload.timestamp === "number" && Number.isFinite(networthPayload.timestamp)) {
              networthSourceTimestamp = networthPayload.timestamp
            }
          } catch (error) {
            if (error instanceof TornApiClientError && error.code === 16) {
              includeNetworth = false
              networthWarning = "Torn did not grant this key access to detailed networth. Bars and cooldowns were connected; optional networth was left off."
            } else throw error
          }
        }

        const encrypted = await encryptKey(env, apiKey)
        const now = new Date().toISOString()
        const db = requireDb(env)
        await db.prepare("INSERT INTO member_private_live_keys (player_id, faction_id, ciphertext, iv, last_four, include_networth, share_with_faction, consent_version, consented_at, last_validated_at, last_attempt_at, last_collected_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, ?, ?) ON CONFLICT(player_id) DO UPDATE SET faction_id = excluded.faction_id, ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, include_networth = excluded.include_networth, share_with_faction = 1, consent_version = excluded.consent_version, consented_at = excluded.consented_at, last_validated_at = excluded.last_validated_at, last_attempt_at = excluded.last_attempt_at, last_collected_at = excluded.last_collected_at, last_error = NULL, updated_at = excluded.updated_at")
          .bind(session.player_id, factionId, encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), includeNetworth ? 1 : 0, "faction-private-live-v1", now, now, now, now, now, now).run()
        await db.prepare("INSERT INTO faction_member_private_live_snapshots (player_id, faction_id, captured_at, bars_json, cooldowns_json, networth_json, source_timestamps_json) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET faction_id = excluded.faction_id, captured_at = excluded.captured_at, bars_json = excluded.bars_json, cooldowns_json = excluded.cooldowns_json, networth_json = excluded.networth_json, source_timestamps_json = excluded.source_timestamps_json")
          .bind(session.player_id, factionId, now, asJson(live.bars), asJson(live.cooldowns), networth ? asJson(networth) : null, asJson({ capturedAt: now, networthSourceTimestamp })).run()
        return jsonResponse({
          saved: true,
          connected: true,
          lastFour: apiKey.slice(-4),
          includeNetworth,
          shareWithFaction: true,
          warning: networthWarning,
          consentedAt: now,
          capturedAt: now,
        }, 200, origin)
      } catch (error) {
        return tornError(error, origin)
      }
    }

    if (url.pathname === "/api/me/private-live/refresh" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      const [key, centralPreferences] = await Promise.all([
        db.prepare("SELECT include_networth FROM member_private_live_keys WHERE player_id = ? AND faction_id = ? AND share_with_faction = 1")
          .bind(session.player_id, factionId).first<{ include_networth: number }>(),
        db.prepare("SELECT private_data_visibility AS privateDataVisibility, share_networth AS shareNetworth FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ privateDataVisibility: string; shareNetworth: number }>(),
      ])
      if (normalizePrivateDataVisibility(centralPreferences?.privateDataVisibility) === "self") {
        return jsonResponse({ error: "Private live sharing is limited to your own account by your central portal data preferences." }, 409, origin)
      }
      if (!key) return jsonResponse({ error: "Enable private live sharing with your saved portal key before refreshing." }, 404, origin)
      const apiKey = await savedKey(env, session.player_id)
      if (!apiKey) return jsonResponse({ error: "Your saved portal API key is missing. Sign in again with your Torn key." }, 409, origin)
      const now = new Date().toISOString()
      if (!await claimPrivateLiveRequest(env, session.player_id)) {
        return jsonResponse({ error: "A private live Torn request was made recently. Please wait 30 seconds before refreshing again." }, 429, origin, { "retry-after": "30" })
      }
      await db.prepare("UPDATE member_private_live_keys SET last_attempt_at = ?, last_error = NULL, updated_at = ? WHERE player_id = ?")
        .bind(now, now, session.player_id).run()
      try {
        const live = await fetchPrivateLiveBase(env, apiKey)
        let includeNetworth = Number(centralPreferences?.shareNetworth) === 1
        let networth: ReturnType<typeof parsePrivateLiveNetworth> | null = null
        let networthSourceTimestamp: number | null = null
        let networthWarning: string | null = null
        if (includeNetworth) {
          try {
            const networthPayload = await fetchPrivateLiveSelection(env, apiKey, "networth")
            networth = parsePrivateLiveNetworth(networthPayload)
            if (isRecord(networthPayload) && typeof networthPayload.timestamp === "number" && Number.isFinite(networthPayload.timestamp)) {
              networthSourceTimestamp = networthPayload.timestamp
            }
          } catch (error) {
            if (error instanceof TornApiClientError && error.code === 16) {
              includeNetworth = false
              networthWarning = "The key no longer has networth access. Bars and cooldowns remain connected; optional detailed networth was switched off."
            } else throw error
          }
        }
        const capturedAt = new Date().toISOString()
        await db.prepare("INSERT INTO faction_member_private_live_snapshots (player_id, faction_id, captured_at, bars_json, cooldowns_json, networth_json, source_timestamps_json) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET faction_id = excluded.faction_id, captured_at = excluded.captured_at, bars_json = excluded.bars_json, cooldowns_json = excluded.cooldowns_json, networth_json = excluded.networth_json, source_timestamps_json = excluded.source_timestamps_json")
          .bind(session.player_id, factionId, capturedAt, asJson(live.bars), asJson(live.cooldowns), networth ? asJson(networth) : null, asJson({ capturedAt, networthSourceTimestamp })).run()
        await db.prepare("UPDATE member_private_live_keys SET include_networth = ?, last_validated_at = ?, last_collected_at = ?, last_error = NULL, updated_at = ? WHERE player_id = ?")
          .bind(includeNetworth ? 1 : 0, capturedAt, capturedAt, capturedAt, session.player_id).run()
        return jsonResponse({ refreshed: true, capturedAt, includeNetworth, warning: networthWarning }, 200, origin)
      } catch (error) {
        const safe = privateLiveSafeError(error)
        if (privateLiveKeyMustBeRevoked(error)) {
          await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ?").bind(session.player_id).run()
          await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ?").bind(session.player_id).run()
          return jsonResponse({ connected: false, error: safe.message + " The saved private live key was disconnected." }, safe.status, origin)
        }
        await db.prepare("UPDATE member_private_live_keys SET last_error = ?, updated_at = ? WHERE player_id = ?")
          .bind(safe.message, new Date().toISOString(), session.player_id).run().catch(() => undefined)
        return jsonResponse({ error: safe.message }, safe.status, origin)
      }
    }

    if (url.pathname === "/api/me/private-live/key" && request.method === "DELETE") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      await db.prepare("DELETE FROM faction_member_private_live_snapshots WHERE player_id = ?").bind(session.player_id).run()
      await db.prepare("DELETE FROM member_private_live_keys WHERE player_id = ?").bind(session.player_id).run()
      await db.prepare("UPDATE portal_user_consents SET share_private_live = 0, share_networth = 0, updated_at = ? WHERE player_id = ?")
        .bind(new Date().toISOString(), session.player_id).run()
      return jsonResponse({ disconnected: true, factionSnapshotRemoved: true, centralSharingPreferenceDisabled: true }, 200, origin)
    }


    if (url.pathname === "/api/me/christmas-town/key" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      const [row, priorConsent] = await Promise.all([
        db.prepare(
          "SELECT last_four, access_level, consent_version, consented_at, last_validated_at, updated_at FROM christmas_town_historical_keys WHERE player_id = ?",
        ).bind(session.player_id).first<{
          last_four: string; access_level: string; consent_version: string
          consented_at: string; last_validated_at: string; updated_at: string
        }>(),
        db.prepare("SELECT first_consented_at FROM event_history_consent_records WHERE player_id = ? AND event_key = 'christmas-town'")
          .bind(session.player_id).first<{ first_consented_at: string }>(),
      ])
      return jsonResponse({
        connected: Boolean(row),
        previouslyConsented: Boolean(priorConsent),
        key: row ? {
          lastFour: row.last_four,
          accessLevel: row.access_level,
          consentVersion: row.consent_version,
          consentedAt: row.consented_at,
          lastValidatedAt: row.last_validated_at,
          updatedAt: row.updated_at,
        } : null,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/christmas-town/key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      try {
        const centralConsent = await requireDb(env).prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>()
        const apiKey = await savedKey(env, session.player_id) ?? ""
        if (Number(centralConsent?.enabled) !== 1) return jsonResponse({ error: "Enable historical collection in your central portal data preferences first." }, 409, origin)
        if (!apiKey) return jsonResponse({ error: "Sign in with your Naughty Family Portal Torn API key before enabling Christmas Town history." }, 409, origin)

        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 12000)
        let response: Response
        let payload: unknown
        try {
          response = await trackedTornFetch("christmas-town-key-validation", "https://api.torn.com/v2/key/info", {
            headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
            signal: controller.signal,
          }, fetch, session.player_id)
          payload = await response.json().catch(() => null)
        } finally {
          clearTimeout(timeout)
        }
        const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
        if (!response.ok || error) {
          const code = typeof error?.code === "number" ? error.code : undefined
          const rateLimited = code === 5 || code === 8 || code === 14
          return jsonResponse({
            error: rateLimited
              ? "Torn request limit reached. Please retry after the limit resets."
              : code === 9 ? "Torn's API is currently disabled." : "Torn could not validate your saved portal API key.",
          }, rateLimited ? 429 : code === 9 ? 503 : 400, origin)
        }

        const root = isRecord(payload) && isRecord(payload.info) ? payload.info : null
        const owner = isRecord(root?.user) ? root.user.id : undefined
        const access = isRecord(root?.access) ? root.access : null
        const selections = isRecord(root?.selections) ? root.selections : null
        const userSelections = Array.isArray(selections?.user) ? selections.user : []
        if (String(owner ?? "") !== session.player_id) {
          return jsonResponse({ error: "Your saved portal key does not belong to this Torn account. Sign in again with your own key." }, 403, origin)
        }
        const accessType = typeof access?.type === "string" ? access.type : ""
        const logAccess = isRecord(access?.log) ? access.log : null
        const hasCustomLogRestrictions = logAccess?.custom_permissions === true
        const supportsLog = userSelections.includes("log") &&
          ["Full Access", "Custom Access", "Custom"].includes(accessType) &&
          !hasCustomLogRestrictions
        if (!supportsLog) {
          return jsonResponse({
            error: hasCustomLogRestrictions
              ? "This API key limits User → Log to selected categories or log IDs. Christmas Town history needs unrestricted User → Log access so the archive cannot silently miss event records."
              : "Christmas Town history needs an unrestricted Custom User → Log selection. Custom category or log-ID restrictions can omit event records.",
          }, 400, origin)
        }
        const factionId = await verifyFactionMembershipWithKey(apiKey)
        if (!await isActiveOrganizationFaction(env, factionId)) {
          await applyConfirmedFactionDeparture(env, session.player_id, factionId)
          return jsonResponse({ error: "Your membership in an active registered organization faction could not be confirmed." }, 403, origin)
        }

        const encrypted = await encryptKey(env, apiKey)
        const now = new Date().toISOString()
        await requireDb(env).prepare(
          "INSERT INTO christmas_town_historical_keys (player_id, ciphertext, iv, last_four, access_level, consent_version, consented_at, last_validated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, access_level = excluded.access_level, consent_version = excluded.consent_version, consented_at = excluded.consented_at, last_validated_at = excluded.last_validated_at, updated_at = excluded.updated_at",
        ).bind(
          session.player_id, encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), accessType,
          PORTAL_CONSENT_VERSION, now, now, now, now,
        ).run()
        await requireDb(env).prepare("INSERT OR IGNORE INTO event_history_consent_records (player_id, event_key, first_consented_at) VALUES (?, 'christmas-town', ?)")
          .bind(session.player_id, now).run()
        return jsonResponse({
          saved: true,
          lastFour: apiKey.slice(-4),
          accessLevel: accessType,
          consentedAt: now,
          lastValidatedAt: now,
        }, 200, origin)
      } catch (error) {
        return tornError(error, origin)
      }
    }

    if (url.pathname === "/api/me/christmas-town/key" && request.method === "DELETE") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const now = new Date().toISOString()
      const db = requireDb(env)
      await db.prepare("DELETE FROM christmas_town_historical_keys WHERE player_id = ?").bind(session.player_id).run()
      await db.prepare("UPDATE christmas_town_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE player_id = ? AND status IN ('queued', 'running')")
        .bind("The member disconnected Christmas Town history collection. Previously collected records were retained.", now, session.player_id).run()
      return jsonResponse({ deleted: true, historicalRecordsRetained: true }, 200, origin)
    }

    if (url.pathname === "/api/me/christmas-town/calendar" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const activity = await loadTornCalendarActivity(env, session.player_id, "christmas-town", "Christmas town")
      if (!activity) return jsonResponse({ event: null }, 200, origin)
      const window = buildTornCalendarEventWindow(activity)
      return jsonResponse({
        event: {
          eventYear: new Date().getUTCFullYear(),
          title: activity.title,
          startAt: window.startAt,
          endAt: window.endAt,
          nominalStartAt: activity.startAt,
          nominalEndAt: activity.endAt,
          fixedStartTime: activity.fixedStartTime,
          personalStartTimeDetected: window.startMinuteOfDay !== null,
        },
      }, 200, origin)
    }

    if (url.pathname === "/api/me/christmas-town/collect" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      if (!env.GLOBAL_RANKINGS_QUEUE) return jsonResponse({ error: "The background collection queue is not configured." }, 503, origin)
      const body: unknown = await request.json().catch(() => null)
      const fromDate = isRecord(body) && typeof body.fromDate === "string" ? body.fromDate : ""
      const toDate = isRecord(body) && typeof body.toDate === "string" ? body.toDate : ""
      const datePattern = /^\d{4}-\d{2}-\d{2}$/
      const fromMs = datePattern.test(fromDate) ? Date.parse(fromDate + "T00:00:00Z") : Number.NaN
      const toMs = datePattern.test(toDate) ? Date.parse(toDate + "T00:00:00Z") : Number.NaN
      const today = new Date().toISOString().slice(0, 10)
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) ||
          new Date(fromMs).toISOString().slice(0, 10) !== fromDate ||
          new Date(toMs).toISOString().slice(0, 10) !== toDate ||
          fromMs > toMs || fromDate < "2021-12-01" || toDate > today) {
        return jsonResponse({ error: "Choose a valid date range from 1 December 2021 through today." }, 400, origin)
      }
      const [key, centralConsent] = await Promise.all([
        requireDb(env).prepare("SELECT player_id FROM christmas_town_historical_keys WHERE player_id = ?")
          .bind(session.player_id).first<{ player_id: string }>(),
        requireDb(env).prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>(),
      ])
      if (Number(centralConsent?.enabled) !== 1 || !key) {
        return jsonResponse({ error: "Enable historical collection in your central portal data preferences and ensure your member key is connected." }, 409, origin)
      }

      const toExclusive = toMs + 86400 * 1000
      const firstSeason = Math.max(2021, new Date(fromMs).getUTCFullYear())
      const lastSeason = new Date(toMs).getUTCFullYear()
      const currentYear = new Date().getUTCFullYear()
      const nowMs = Date.now()
      const now = new Date(nowMs).toISOString()
      const currentChristmasActivity = lastSeason === currentYear
        ? await loadTornCalendarActivity(env, session.player_id, "christmas-town", "Christmas town")
        : null
      const currentChristmasWindow = currentChristmasActivity
        ? buildTornCalendarEventWindow(currentChristmasActivity)
        : null
      const jobs: Array<{ eventYear: number; status: string; jobId: string; logsCollected: number }> = []
      for (let year = firstSeason; year <= lastSeason; year++) {
        const seasonStart = Date.UTC(year, 11, 1)
        const seasonEnd = Date.UTC(year + 1, 0, 1)
        if (seasonEnd <= fromMs || seasonStart >= toExclusive) continue
        let startAt = new Date(seasonStart).toISOString()
        let endAt = new Date(seasonEnd).toISOString()
        // Historical collection walks the entire window. Do not start the
        // current season while it is still open, or the worker could finish its
        // day-by-day scan before later event activity exists. Once it closes,
        // use Torn's exact nominal dates and the player's authenticated TCT time.
        if (year === currentYear) {
          if (currentChristmasActivity && currentChristmasWindow) {
            if (Date.parse(currentChristmasWindow.endAt) > nowMs) {
              jobs.push({ eventYear: year, status: "upcoming", jobId: "", logsCollected: 0 })
              continue
            }
            startAt = currentChristmasWindow.startAt
            endAt = currentChristmasWindow.endAt
          } else if (nowMs < seasonEnd) {
            jobs.push({ eventYear: year, status: "upcoming", jobId: "", logsCollected: 0 })
            continue
          }
        }
        const existing = await requireDb(env).prepare(
          "SELECT job_id AS jobId, status, logs_collected AS logsCollected, window_start_at AS windowStartAt, window_end_at AS windowEndAt FROM christmas_town_collection_jobs WHERE player_id = ? AND event_year = ?",
        ).bind(session.player_id, year).first<{
          jobId: string; status: string; logsCollected: number; windowStartAt: string; windowEndAt: string
        }>()
        if (existing?.status === "complete" &&
            existing.windowStartAt === startAt && existing.windowEndAt === endAt) {
          jobs.push({ eventYear: year, status: "complete", jobId: existing.jobId, logsCollected: Number(existing.logsCollected ?? 0) })
          continue
        }
        if (existing && ["queued", "running"].includes(existing.status)) {
          jobs.push({ eventYear: year, status: existing.status, jobId: existing.jobId, logsCollected: Number(existing.logsCollected ?? 0) })
          continue
        }

        const jobId = existing?.jobId || crypto.randomUUID()
        const cursor = Math.floor(seasonStart / 1000)
        if (existing) {
          await requireDb(env).prepare(
            "UPDATE christmas_town_collection_jobs SET status = 'queued', cursor_ts = ?, cursor_url = NULL, cursor_direction = NULL, pages_collected = 0, logs_collected = 0, window_start_at = ?, window_end_at = ?, last_error = NULL, completed_at = NULL, updated_at = ? WHERE job_id = ?",
          ).bind(cursor, startAt, endAt, now, jobId).run()
        } else {
          await requireDb(env).prepare(
            "INSERT INTO christmas_town_collection_jobs (job_id, player_id, event_year, status, cursor_ts, cursor_url, cursor_direction, pages_collected, logs_collected, window_start_at, window_end_at, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, NULL, NULL, 0, 0, ?, ?, ?, ?)",
          ).bind(jobId, session.player_id, year, cursor, startAt, endAt, now, now).run()
        }
        await sendChristmasTownCollectionJob(env, jobId)
        jobs.push({ eventYear: year, status: "queued", jobId, logsCollected: 0 })
      }
      return jsonResponse({ queued: jobs.some(job => job.status === "queued"), jobs }, 202, origin)
    }

    if (url.pathname === "/api/me/christmas-town/archive" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const fromDate = url.searchParams.get("from") || "2021-12-01"
      const toDate = url.searchParams.get("to") || new Date().toISOString().slice(0, 10)
      const datePattern = /^\d{4}-\d{2}-\d{2}$/
      const fromMs = datePattern.test(fromDate) ? Date.parse(fromDate + "T00:00:00Z") : Number.NaN
      const toMs = datePattern.test(toDate) ? Date.parse(toDate + "T00:00:00Z") : Number.NaN
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) ||
          new Date(fromMs).toISOString().slice(0, 10) !== fromDate ||
          new Date(toMs).toISOString().slice(0, 10) !== toDate || fromMs > toMs) {
        return jsonResponse({ error: "Choose a valid Christmas Town date range." }, 400, origin)
      }
      const db = requireDb(env)
      const keyRow = await db.prepare(
        "SELECT last_four AS lastFour, access_level AS accessLevel, consent_version AS consentVersion, consented_at AS consentedAt, last_validated_at AS lastValidatedAt FROM christmas_town_historical_keys WHERE player_id = ?",
      ).bind(session.player_id).first<{
        lastFour: string; accessLevel: string; consentVersion: string; consentedAt: string; lastValidatedAt: string
      }>()
      const upperSeconds = Math.floor((toMs + 86400 * 1000) / 1000)
      const lowerSeconds = Math.floor(fromMs / 1000)
      const rows = await db.prepare(
        "SELECT log_id AS logId, event_timestamp AS timestamp, log_type_id AS logTypeId, title, category, log_json AS logJson FROM christmas_town_event_logs WHERE player_id = ? AND event_timestamp >= ? AND event_timestamp < ? ORDER BY event_timestamp, log_id",
      ).bind(session.player_id, lowerSeconds, upperSeconds).all<ChristmasTownEventLogRow>()
      const baseMetrics = calculateChristmasTownMetrics(rows.results ?? [])
      const marketItemIds = {
        ...baseMetrics.receivedItemsById,
        ...baseMetrics.purchasedItemsById,
        ...baseMetrics.potDepositedById,
        ...baseMetrics.potWonById,
      }
      const market = await loadHalloweenExchangeMarketValue(env, db, marketItemIds)
      const prices = market.items.map(item => ({
        itemId: item.itemId,
        itemName: item.itemName,
        averagePrice: item.unitPrice,
      }))
      const metrics = applyChristmasTownMarketPrices(baseMetrics, prices)
      const jobs = await db.prepare(
        "SELECT event_year AS eventYear, status, pages_collected AS pagesCollected, logs_collected AS logsCollected, last_error AS lastError, window_start_at AS windowStartAt, window_end_at AS windowEndAt, updated_at AS updatedAt FROM christmas_town_collection_jobs WHERE player_id = ? ORDER BY event_year",
      ).bind(session.player_id).all<{
        eventYear: number; status: string; pagesCollected: number; logsCollected: number
        lastError: string | null; windowStartAt: string; windowEndAt: string; updatedAt: string
      }>()
      return jsonResponse({
        fromDate,
        toDate,
        key: keyRow ? {
          connected: true,
          lastFour: keyRow.lastFour,
          accessLevel: keyRow.accessLevel,
          consentVersion: keyRow.consentVersion,
          consentedAt: keyRow.consentedAt,
          lastValidatedAt: keyRow.lastValidatedAt,
        } : { connected: false },
        metrics,
        market: {
          status: market.status,
          snapshotAt: market.snapshotAt,
          pricedItemCount: market.pricedItemCount,
          itemCount: market.itemCount,
          unpricedItemCount: market.unpricedItemCount,
        },
        collection: jobs.results ?? [],
      }, 200, origin)
    }

    if (url.pathname === "/api/me/halloween/key" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      const [row, priorConsent] = await Promise.all([
        db.prepare("SELECT last_four, access_level, consent_version, consented_at, last_validated_at, created_at, updated_at FROM halloween_historical_keys WHERE player_id = ?")
          .bind(session.player_id).first<{ last_four: string; access_level: string; consent_version: string; consented_at: string; last_validated_at: string; created_at: string; updated_at: string }>(),
        db.prepare("SELECT first_consented_at FROM event_history_consent_records WHERE player_id = ? AND event_key = 'halloween'")
          .bind(session.player_id).first<{ first_consented_at: string }>(),
      ])
      return jsonResponse({
        connected: Boolean(row),
        previouslyConsented: Boolean(priorConsent),
        key: row ? { lastFour: row.last_four, accessLevel: row.access_level, consentVersion: row.consent_version, consentedAt: row.consented_at, lastValidatedAt: row.last_validated_at, updatedAt: row.updated_at } : null,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/training-calculator" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const memberKey = await savedKey(env, session.player_id)
      if (!memberKey) return jsonResponse({ error: "Your saved Torn API key is unavailable. Sign in again to refresh your connection." }, 409, origin)

      const publicKey = workerServiceTornApiKey(env) || env.TORN_API_KEY_CUSTOM?.trim() || memberKey
      const baseUrl = (env.TORN_API_BASE_URL || "https://api.torn.com/v2").replace(/\/+$/, "")
      const fetcher = env.TORN_API_FIXTURE?.fetch.bind(env.TORN_API_FIXTURE) || fetch
      const errors: Record<string, string> = {}
      const publicCache = (globalThis as unknown as { __trainingPublicCache?: Map<string, { payload: Record<string, unknown>; fetchedAt: number }> }).__trainingPublicCache
        || new Map<string, { payload: Record<string, unknown>; fetchedAt: number }>()
      ;(globalThis as unknown as { __trainingPublicCache?: typeof publicCache }).__trainingPublicCache = publicCache
      const getJson = async (path: string, key: string, workload: string, label: string, playerScoped = true): Promise<Record<string, unknown> | null> => {
        if (!key) { errors[label] = "No public Torn API key is configured for this shared catalogue and market data."; return null }
        const publicCacheEntry = !playerScoped ? publicCache.get(path) : null
        if (publicCacheEntry && Date.now() - publicCacheEntry.fetchedAt < 900000) return publicCacheEntry.payload
        try {
          const response = await trackedTornFetch(workload, baseUrl + path, {
            headers: { Authorization: "ApiKey " + key, Accept: "application/json", "X-Http-Status-Codes": "true" },
            signal: AbortSignal.timeout(12000),
          }, fetcher, playerScoped ? session.player_id : undefined)
          const payload: unknown = await response.json().catch(() => null)
          const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
          if (!response.ok || apiError || !isRecord(payload)) {
            const message = typeof apiError?.error === "string" ? apiError.error : "Torn did not return this selection (HTTP " + response.status + ")."
            const code = typeof apiError?.code === "number" ? "Torn API error " + apiError.code + ": " : ""
            throw new Error(code + message)
          }
          if (!playerScoped) publicCache.set(path, { payload, fetchedAt: Date.now() })
          return payload
        } catch (error) {
          errors[label] = error instanceof Error ? error.message.slice(0, 240) : "Torn request failed."
          return null
        }
      }

      const battleStatsSnapshot = await requireDb(env).prepare("SELECT captured_at AS capturedAt, source_timestamp AS sourceTimestamp, stats_json AS statsJson FROM member_battle_stats_snapshots WHERE player_id = ?")
        .bind(session.player_id).first<{ capturedAt: string | null; sourceTimestamp: number | null; statsJson: string | null }>()
      const parsedBattleStatsSnapshot = battleStatsSnapshot?.statsJson ? parseStoredJson(battleStatsSnapshot.statsJson) : null
      const battleStatsSnapshotPayload = isRecord(parsedBattleStatsSnapshot) && parseTornUserBattleStats({ battlestats: parsedBattleStatsSnapshot })
        ? { battlestats: parsedBattleStatsSnapshot, timestamp: battleStatsSnapshot?.sourceTimestamp ?? undefined }
        : null
      const snapshotAgeMs = battleStatsSnapshot?.capturedAt ? Date.now() - Date.parse(battleStatsSnapshot.capturedAt) : Number.POSITIVE_INFINITY
      const battleStatsSnapshotFresh = Boolean(battleStatsSnapshotPayload && Number.isFinite(snapshotAgeMs) && snapshotAgeMs >= 0 && snapshotAgeMs < 3600000)
      const battleStatsRequest = battleStatsSnapshotFresh && battleStatsSnapshotPayload
        ? Promise.resolve(battleStatsSnapshotPayload)
        : getJson("/user/battlestats", memberKey, "training-calculator-battle-stats", "battleStats")

      const userRequests = [
        getJson("/user/profile", memberKey, "training-calculator-live-profile", "liveProfile"),
        battleStatsRequest,
        getJson("/user/gym", memberKey, "training-calculator-gym", "gym"),
        getJson("/user/bars", memberKey, "training-calculator-bars", "bars"),
        getJson("/user/refills", memberKey, "training-calculator-refills", "refills"),
        getJson("/user/cooldowns", memberKey, "training-calculator-cooldowns", "cooldowns"),
        getJson("/user/job", memberKey, "training-calculator-job", "job"),
        getJson("/user/jobpoints", memberKey, "training-calculator-job-points", "jobPoints"),
        getJson("/user/perks", memberKey, "training-calculator-perks", "perks"),
      ]
      const fetchGymCatalogue = async (): Promise<Record<string, unknown> | null> => {
        const cached = publicCache.get("/torn/gyms")
        if (cached && !Array.isArray(cached.payload.gyms)) publicCache.delete("/torn/gyms")
        // /torn/gyms requires public access. Keep this request on the
        // dedicated service credential path; never borrow a member's personal key.
        const keys = [workerServiceTornApiKey(env), env.TORN_API_KEY_CUSTOM?.trim() || ""]
          .filter((key, index, values) => Boolean(key) && values.indexOf(key) === index)
        for (const key of keys) {
          const payload = await getJson("/torn/gyms", key, "training-calculator-gym-catalogue", "gymCatalogue", false)
          if (payload && Array.isArray(payload.gyms)) {
            delete errors.gymCatalogue
            return payload
          }
          if (payload) {
            publicCache.delete("/torn/gyms")
            errors.gymCatalogue = "Torn returned an unexpected gym catalogue format."
          }
        }
        return null
      }
      const publicRequests = [
        fetchGymCatalogue(),
        getJson("/torn/stats", publicKey, "training-calculator-city-stats", "cityStats", false),
        getJson("/torn/items?cat=Drug", publicKey, "training-calculator-item-catalogue", "drugItems", false),
        getJson("/torn/items?cat=Energy%20Drink", publicKey, "training-calculator-item-catalogue", "drinkItems", false),
        getJson("/torn/items?cat=Booster", publicKey, "training-calculator-item-catalogue", "boosterItems", false),
        getJson("/torn/items?cat=Special", publicKey, "training-calculator-item-catalogue", "specialItems", false),
        getJson("/torn/items?cat=Enhancer", publicKey, "training-calculator-item-catalogue", "enhancerItems", false),
      ]
      const [, battleStatsPayload, gymPayload, barsPayload, refillsPayload, cooldownsPayload, jobPayload, jobPointsPayload, perksPayload, gymsPayload, cityStatsPayload, drugItemsPayload, drinkItemsPayload, boosterItemsPayload, specialItemsPayload, enhancerItemsPayload] =
        await Promise.all([...userRequests, ...publicRequests])

      const list = (payload: Record<string, unknown> | null, key: string): Record<string, unknown>[] => {
        const rows = payload && Array.isArray(payload[key]) ? payload[key] as unknown[] : []
        return rows.filter(isRecord)
      }
      const allItems = [
        ...list(drugItemsPayload, "items"),
        ...list(drinkItemsPayload, "items"),
        ...list(boosterItemsPayload, "items"),
        ...list(specialItemsPayload, "items"),
        ...list(enhancerItemsPayload, "items"),
      ]
      const normalizeItemName = (value: unknown): string => typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]/g, "") : ""
      const findItem = (...names: string[]): Record<string, unknown> | null => {
        for (const name of names) {
          const needle = normalizeItemName(name)
          const found = allItems.find(item => normalizeItemName(item.name) === needle)
          if (found) return found
        }
        for (const name of names) {
          const needle = normalizeItemName(name)
          const found = allItems.find(item => normalizeItemName(item.name).includes(needle))
          if (found) return found
        }
        return null
      }
      const drinkNames: Record<string, string[]> = {
        goose: ["Can of Goose Juice", "Goose Juice"],
        damp: ["Can of Damp Valley", "Damp Valley"],
        croco: ["Can of Crocozade", "Crocozade"],
        munster: ["Can of Munster", "Munster"],
        santa: ["Can of Santa Shooters", "Santa Shooters"],
        "red-cow": ["Can of Red Cow", "Red Cow"],
        rudolph: ["Can of Rockstar Rudolph", "Rockstar Rudolph"],
        taurine: ["Can of Taurine Elite", "Taurine Elite"],
        "x-mass": ["Can of X-MASS", "X-MASS"],
      }
      const targets: Record<string, Record<string, unknown> | null> = {
        xanax: findItem("Xanax"),
        fhc: findItem("Feathery Hotel Coupon"),
        eroticDvd: findItem("Erotic DVD"),
        yellowEgg: findItem("Yellow Easter Egg"),
        poisonMistletoe: findItem("Poison Mistletoe"),
        dumbbells: findItem("Dumbbells"),
        boxingGloves: findItem("Boxing Gloves"),
        skateboard: findItem("Skateboard"),
        parachute: findItem("Parachute"),
      }
      for (const [drinkId, names] of Object.entries(drinkNames)) targets["drink:" + drinkId] = findItem(...names)

      const marketCache = (globalThis as unknown as { __trainingMarketCache?: Map<string, { itemId: string; name: string; averagePrice: number | null; cacheTimestamp: number | null; fetchedAt: number }> }).__trainingMarketCache
        || new Map<string, { itemId: string; name: string; averagePrice: number | null; cacheTimestamp: number | null; fetchedAt: number }>()
      ;(globalThis as unknown as { __trainingMarketCache?: typeof marketCache }).__trainingMarketCache = marketCache
      const fetchMarketPrice = async (key: string, item: Record<string, unknown> | null): Promise<Record<string, unknown> | null> => {
        if (!item || !item.id) return null
        const itemId = String(item.id)
        const prior = marketCache.get(itemId)
        const now = Date.now()
        if (prior && now - prior.fetchedAt < 180000) return prior
        if (!publicKey) return prior || null
        try {
          const response = await trackedTornFetch("training-calculator-item-market", baseUrl + "/market/" + encodeURIComponent(itemId) + "/itemmarket?offset=0", {
            headers: { Authorization: "ApiKey " + publicKey, Accept: "application/json" },
            signal: AbortSignal.timeout(12000),
          }, fetcher)
          const payload: unknown = await response.json().catch(() => null)
          const root = isRecord(payload) && isRecord(payload.itemmarket) ? payload.itemmarket : null
          const marketItem = isRecord(root?.item) ? root.item : null
          const rawPrice = marketItem?.average_price
          const rawTimestamp = root?.cache_timestamp
          const averagePrice = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null
          const cacheTimestamp = typeof rawTimestamp === "number" && Number.isFinite(rawTimestamp) ? Math.floor(rawTimestamp) : null
          if (!response.ok || !marketItem) throw new Error("Torn returned no item-market price.")
          const record = { itemId, name: typeof marketItem.name === "string" ? marketItem.name : String(item.name), averagePrice, cacheTimestamp, fetchedAt: now }
          marketCache.set(itemId, record)
          return record
        } catch (error) {
          errors["market:" + key] = error instanceof Error ? error.message.slice(0, 180) : "Market lookup failed."
          return prior || null
        }
      }

      const marketEntries = Object.entries(targets)
      const marketResults: Record<string, Record<string, unknown> | null> = {}
      const marketPrices = await Promise.all(marketEntries.map(([key, item]) => fetchMarketPrice(key, item)))
      marketEntries.forEach(([key], index) => { marketResults[key] = marketPrices[index] })
      const root = (payload: Record<string, unknown> | null, key: string): Record<string, unknown> | null =>
        payload && isRecord(payload[key]) ? payload[key] as Record<string, unknown> : null
      const effectiveBattleStatsPayload = battleStatsPayload || battleStatsSnapshotPayload
      const battles = root(effectiveBattleStatsPayload, "battlestats")
      const perks = root(perksPayload, "perks")
      const activeGym = root(gymPayload, "gym")
      const bars = root(barsPayload, "bars")
      const energyBar = bars && isRecord(bars.energy) ? bars.energy : null
      const happyBar = bars && isRecord(bars.happy) ? bars.happy : null
      const refillState = root(refillsPayload, "refills")
      const cooldownState = root(cooldownsPayload, "cooldowns")
      const cityStats = root(cityStatsPayload, "stats")
      const currency = cityStats && isRecord(cityStats.currency) ? cityStats.currency : null
      const gymRows = list(gymsPayload, "gyms")
      const unlockedRows = activeGym && Array.isArray(activeGym.unlocked_gyms) ? activeGym.unlocked_gyms.filter(isRecord) : []
      const unlockedById = new Map(unlockedRows.map(row => [String(row.id), row]))
      const normalizedGyms = gymRows.map(gym => {
        const modifiers = isRecord(gym.modifiers) ? gym.modifiers : {}
        const rawDots = (stat: string): number | null => {
          const raw = modifiers[stat]
          if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null
          return raw > 10 ? raw / 10 : raw
        }
        const unlocked = unlockedById.get(String(gym.id))
        return {
          id: String(gym.id),
          name: typeof gym.name === "string" ? gym.name : "Gym " + String(gym.id),
          energyCost: typeof gym.energy_cost === "number" && gym.energy_cost > 0 ? gym.energy_cost : 10,
          dots: { strength: rawDots("strength"), defense: rawDots("defense"), speed: rawDots("speed"), dexterity: rawDots("dexterity") },
          note: typeof gym.note === "string" ? gym.note : "",
          available: unlocked ? unlocked.available === true : String(gym.id) === String(activeGym?.id),
        }
      }).filter(gym => gym.available || String(gym.id) === String(activeGym?.id))
      const battleValue = (key: string): number | null => {
        const item = battles && isRecord(battles[key]) ? battles[key] as Record<string, unknown> : null
        return item && typeof item.value === "number" && Number.isFinite(item.value) ? item.value : null
      }
      const price = (key: string) => marketResults[key] || null
      const priceByDrink: Record<string, unknown> = {}
      for (const drinkId of Object.keys(drinkNames)) priceByDrink[drinkId] = price("drink:" + drinkId)
      const statEnhancers = {
        strength: price("dumbbells"),
        defense: price("boxingGloves"),
        speed: price("skateboard"),
        dexterity: price("parachute"),
      }
      const activeBooks = perks && Array.isArray(perks.book) ? perks.book.filter(value => typeof value === "string") : []
      const activeFactionPerks = perks && Array.isArray(perks.faction) ? perks.faction.filter(value => typeof value === "string") : []
      const activeEducationPerks = perks && Array.isArray(perks.education) ? perks.education.filter(value => typeof value === "string") : []
      const romanNumber = (value: string): number => {
        const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 }
        let total = 0
        let prior = 0
        for (const character of value.toUpperCase().split("").reverse()) {
          const current = values[character] || 0
          total += current < prior ? -current : current
          prior = current
        }
        return total
      }
      const activeJobPerks = perks && Array.isArray(perks.job) ? perks.job.filter(value => typeof value === "string") : []
      const activePropertyPerks = perks && Array.isArray(perks.property) ? perks.property.filter(value => typeof value === "string") : []
      const activeStockPerks = perks && Array.isArray(perks.stock) ? perks.stock.filter(value => typeof value === "string") : []
      const activeEnhancerPerks = perks && Array.isArray(perks.enhancer) ? perks.enhancer.filter(value => typeof value === "string") : []
      const gymHappyLossReductionPercent = activeJobPerks.some(text => /goal oriented/i.test(text)) ? 50 : 0
      const companyCooldownReductionPercent = activeJobPerks.some(text => /professional metabolism/i.test(text)) ? 25
        : activeJobPerks.some(text => /fast metabolism/i.test(text)) ? 10 : 0
      const gymModifierFor = (stat: string): { multiplier: number; baseMultiplier: number; bookBonusPercent: number; bonuses: string[] } => {
        const groupMultipliers: Record<string, number> = {
          property: 1, job: 1, book: 1, enhancer: 1, faction: 1, stock: 1,
          educationGeneral: 1, educationSpecific: 1,
        }
        const bonuses: string[] = []
        const seen = new Set<string>()
        const add = (group: string, label: string, percent: number, dedupeKey = group + ":" + label) => {
          if (seen.has(dedupeKey) || percent <= 0 || !Number.isFinite(percent)) return
          seen.add(dedupeKey)
          groupMultipliers[group] = (groupMultipliers[group] || 1) * (1 + percent / 100)
          bonuses.push(label + " +" + percent + "%")
        }
        const educationMap: Array<[RegExp, number, string[], string]> = [
          [/sports science bachelors/i, 1, ["strength", "defense", "speed", "dexterity"], "educationGeneral"],
          [/strength and conditioning/i, 1, ["strength"], "educationSpecific"],
          [/human movement analysis/i, 1, ["defense"], "educationSpecific"],
          [/physiological testing/i, 1, ["speed"], "educationSpecific"],
          [/bio mechanical determinants of skill/i, 1, ["dexterity"], "educationSpecific"],
        ]
        for (const text of activeEducationPerks) {
          for (const [pattern, percent, stats, group] of educationMap) {
            if (pattern.test(text) && stats.includes(stat)) add(group, "Education: " + text, percent, group + ":" + text)
          }
        }
        const bookMap: Array<[RegExp, number, string[]]> = [
          [/get hard or go home/i, 20, ["strength", "defense", "speed", "dexterity"]],
          [/gym grunting/i, 30, ["strength"]],
          [/self defense in the workplace/i, 30, ["defense"]],
          [/speed 3.*rejected script/i, 30, ["speed"]],
          [/limbo lovers 101/i, 30, ["dexterity"]],
        ]
        for (const text of activeBooks) for (const [pattern, percent, stats] of bookMap) {
          if (pattern.test(text) && stats.includes(stat)) add("book", "Book: " + text, percent, "book:" + text)
        }
        for (const text of activeJobPerks) {
          if (/training regime/i.test(text)) add("job", "Company: " + text, 3, "job:" + text)
          if (/boxercise/i.test(text) && stat === "defense") add("job", "Company: " + text, 10, "job:" + text)
          if (/pilates/i.test(text) && stat === "dexterity") add("job", "Company: " + text, 10, "job:" + text)
        }
        for (const text of activeEnhancerPerks) {
          if (/sports sneakers/i.test(text) && stat === "speed") add("enhancer", "Enhancer: " + text, 5, "enhancer:" + text)
        }
        for (const text of activeFactionPerks) {
          const steadfast = text.match(/\b(strength|defense|speed|dexterity)\s+(?:gym\s+)?train(?:ing|s)\s+([IVXLCDM]+)\b/i)
          if (steadfast && steadfast[1].toLowerCase() === stat) {
            add("faction", "Faction: " + text, romanNumber(steadfast[2]), "faction:" + text)
          }
        }
        const perkGroups: Array<[string, string[], string]> = [
          ["property", activePropertyPerks, "property"],
          ["stock", activeStockPerks, "stock"],
          ["job", activeJobPerks, "job"],
          ["book", activeBooks, "book"],
          ["enhancer", activeEnhancerPerks, "enhancer"],
          ["faction", activeFactionPerks, "faction"],
          ["educationGeneral", activeEducationPerks, "education"],
        ]
        for (const [group, entries, label] of perkGroups) {
          for (const text of entries) {
            const match = text.match(/(\d+(?:\.\d+)?)\s*%/)
            if (!match || !/(gym|training)/i.test(text)) continue
            const statMention = text.match(/\b(strength|defense|speed|dexterity)\b/i)
            if (statMention && statMention[1].toLowerCase() !== stat) continue
            if (group === "educationGeneral" && statMention && educationMap.some(([pattern]) => pattern.test(text))) continue
            add(group, label + ": " + text, Number(match[1]), group + ":" + text)
          }
        }
        const allKnownMultipliers = Object.values(groupMultipliers).reduce((total, value) => total * value, 1)
        const bookMultiplier = groupMultipliers.book
        return {
          multiplier: allKnownMultipliers,
          baseMultiplier: bookMultiplier > 0 ? allKnownMultipliers / bookMultiplier : allKnownMultipliers,
          bookBonusPercent: (bookMultiplier - 1) * 100,
          bonuses,
        }
      }
      const factionEnergyPerk = activeFactionPerks.find(text => /energy.{0,35}drink|drink.{0,35}energy/i.test(text)) || ""
      const factionCooldownPerk = activeFactionPerks.find(text => /booster cooldown/i.test(text)) || ""
      const factionEnergyPercentMatch = factionEnergyPerk.match(/(\d+(?:\.\d+)?)\s*%/)
      const factionEnergyRomanMatch = factionEnergyPerk.match(/energy drink(?:s)?(?: effect)?\s+([IVXLCDM]+)\b/i)
      const factionCooldownHoursMatch = factionCooldownPerk.match(/(\d+(?:\.\d+)?)\s*(?:hours?|h)\b/i)
      const factionCooldownRomanMatch = factionCooldownPerk.match(/booster cooldown\s+([IVXLCDM]+)\b/i)
      const factionBonuses = {
        energyDrinkBonusPercent: factionEnergyPercentMatch ? Number(factionEnergyPercentMatch[1])
          : factionEnergyRomanMatch ? Math.min(50, romanNumber(factionEnergyRomanMatch[1]) * 5) : 0,
        boosterCooldownBonusHours: factionCooldownHoursMatch ? Math.max(0, Math.min(24, Number(factionCooldownHoursMatch[1])))
          : factionCooldownRomanMatch ? Math.max(0, Math.min(24, romanNumber(factionCooldownRomanMatch[1]))) : 0,
        companyCooldownReductionPercent,
        gymHappyLossReductionPercent,
      }
      const modifiers = {
        strength: gymModifierFor("strength"),
        defense: gymModifierFor("defense"),
        speed: gymModifierFor("speed"),
        dexterity: gymModifierFor("dexterity"),
      }
      const pointsAverageCost = currency && typeof currency.points_average_cost === "number" && currency.points_average_cost > 0
        ? currency.points_average_cost : null
      const currentJob = root(jobPayload, "job")
      const jobPointsRoot = root(jobPointsPayload, "jobpoints")
      const companyJobPoints = jobPointsRoot && Array.isArray(jobPointsRoot.companies) ? jobPointsRoot.companies.filter(isRecord) : []
      const activeCompanyPoints = currentJob && currentJob.type === "company"
        ? companyJobPoints.find(row => {
            const company = isRecord(row.company) ? row.company : {}
            return String(company.id) === String(currentJob.type_id) || String(company.name).toLowerCase() === String(currentJob.name).toLowerCase()
          })
        : null
      const starterJobPoints = jobPointsRoot && isRecord(jobPointsRoot.jobs) ? jobPointsRoot.jobs : {}
      const starterJobKey = typeof currentJob?.name === "string"
        ? currentJob.name.toLowerCase().replace(/[^a-z]/g, "")
        : ""
      const starterJobPointValue = starterJobKey && typeof starterJobPoints[starterJobKey] === "number"
        ? starterJobPoints[starterJobKey] as number
        : 0
      const jobPoints = currentJob?.type === "company"
        ? activeCompanyPoints && typeof activeCompanyPoints.points === "number" ? activeCompanyPoints.points : 0
        : currentJob?.type === "job" ? starterJobPointValue : 0
      const activeJob = currentJob ? {
        type: currentJob.type,
        name: currentJob.name,
        position: currentJob.position,
        companyId: currentJob.id,
        companyTypeId: currentJob.type_id,
        rating: currentJob.rating,
        daysInCompany: currentJob.days_in_company,
        points: jobPoints,
      } : null
      const battleStats = {
        strength: battleValue("strength"),
        defense: battleValue("defense"),
        speed: battleValue("speed"),
        dexterity: battleValue("dexterity"),
        total: battles && typeof battles.total === "number" ? battles.total : null,
      }
      if ([battleStats.strength, battleStats.defense, battleStats.speed, battleStats.dexterity].some(value => typeof value === "number")) {
        try {
          await enqueueGymTrainingHistoryAfterBattleStatsChange(env, session.player_id, battleStats)
        } catch {
          console.error("Gym training history reconciliation could not be queued", { playerId: session.player_id })
        }
      }
      const battleStatModifiers = Object.fromEntries(["strength", "defense", "speed", "dexterity"].map(stat => {
        const detail = battles && isRecord(battles[stat]) ? battles[stat] as Record<string, unknown> : null
        const modifiers = detail && Array.isArray(detail.modifiers) ? detail.modifiers.filter(isRecord).map(entry => ({
          effect: typeof entry.effect === "string" ? entry.effect : "",
          value: typeof entry.value === "number" ? entry.value : 0,
          type: typeof entry.type === "string" ? entry.type : "",
        })) : []
        return [stat, {
          percent: detail && typeof detail.modifier === "number" ? detail.modifier : 0,
          modifiers,
        }]
      }))
      if (!battleStats.strength && !battleStats.defense && !battleStats.speed && !battleStats.dexterity) {
        errors.battleStats = errors.battleStats || "Torn did not return battle stats. Check your API key's User → Battlestats selection."
      }
      return jsonResponse({
        fetchedAt: new Date().toISOString(),
        battleStatsCapturedAt: battleStatsSnapshotFresh ? battleStatsSnapshot?.capturedAt ?? null : battleStatsPayload ? new Date().toISOString() : battleStatsSnapshot?.capturedAt ?? null,
        battleStatsSource: battleStatsSnapshotFresh ? "hourly-snapshot" : battleStatsPayload ? "live" : battleStatsSnapshotPayload ? "saved-fallback" : "unavailable",
        battleStats,
        battleStatModifiers,
        perks: perks || {},
        gym: activeGym ? { id: String(activeGym.id), name: activeGym.name, unlockedGyms: unlockedRows } : null,
        gyms: normalizedGyms,
        gymModifiers: modifiers,
        factionBonuses,
        job: activeJob,
        jobPoints: jobPointsRoot ? {
          jobs: starterJobPoints,
          companies: companyJobPoints.map(row => ({
            company: isRecord(row.company) ? row.company : {},
            points: typeof row.points === "number" ? row.points : 0,
          })),
        } : null,
        bars: {
          energy: energyBar ? {
            current: energyBar.current, maximum: energyBar.maximum, increment: energyBar.increment,
            interval: energyBar.interval, tickTime: energyBar.tick_time, fullTime: energyBar.full_time,
          } : null,
          happy: happyBar ? {
            current: happyBar.current, maximum: happyBar.maximum, increment: happyBar.increment,
            interval: happyBar.interval, tickTime: happyBar.tick_time, fullTime: happyBar.full_time,
          } : null,
        },
        refills: refillState || {},
        cooldowns: cooldownState || {},
        pointsAverageCost,
        items: {
          xanax: price("xanax"),
          energyDrinks: priceByDrink,
          fhc: price("fhc"),
          eroticDvd: price("eroticDvd"),
          yellowEgg: price("yellowEgg"),
          poisonMistletoe: price("poisonMistletoe"),
          statEnhancers,
        },
        marketUpdatedAt: Math.max(0, ...Object.values(marketResults).filter(isRecord).map(item => Number(item.cacheTimestamp) || 0)),
        errors,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/gym-training/history" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      const [preference, connection, job, count, logs] = await Promise.all([
        db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>(),
        db.prepare("SELECT last_four AS lastFour, access_level AS accessLevel, last_validated_at AS lastValidatedAt FROM gym_training_historical_keys WHERE player_id = ?")
          .bind(session.player_id).first<{ lastFour: string; accessLevel: string; lastValidatedAt: string }>(),
        db.prepare("SELECT status, pages_collected AS pagesCollected, logs_scanned AS logsScanned, logs_collected AS logsCollected, last_error AS lastError, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt FROM gym_training_collection_jobs WHERE player_id = ?")
          .bind(session.player_id).first<Record<string, unknown>>(),
        db.prepare("SELECT COUNT(*) AS total FROM gym_training_event_logs WHERE player_id = ?")
          .bind(session.player_id).first<{ total: number }>(),
        db.prepare("SELECT log_id AS logId, event_timestamp AS timestamp, category, title, log_json AS logJson FROM gym_training_event_logs WHERE player_id = ? ORDER BY event_timestamp DESC, log_id DESC LIMIT 50")
          .bind(session.player_id).all<{ logId: string; timestamp: number; category: string | null; title: string | null; logJson: string }>(),
      ])
      const archivedLogs = (logs.results ?? []).map(row => {
        let record: unknown = null
        try { record = JSON.parse(row.logJson) } catch { record = null }
        return { logId: row.logId, timestamp: row.timestamp, category: row.category, title: row.title, record }
      })
      let latestSyncedAt: string | null = null
      let latestSyncError: string | null = Number(preference?.enabled) !== 1
        ? "Live Torn log refresh is disabled. Enable Gym Training history in Account Settings to include your latest trains."
        : !connection
          ? "Connect a Torn key with User → Log access in Account Settings to refresh your latest trains."
          : null
      let currentTornLogs: Array<{ logId: string; timestamp: number; category: string | null; title: string | null; record: unknown }> = []
      if (Number(preference?.enabled) === 1 && connection) {
        try {
          const apiKey = await savedKey(env, session.player_id)
          if (!apiKey) throw new Error("The saved Torn key is unavailable.")
          const logUrl = new URL("https://api.torn.com/v2/user/log")
          logUrl.searchParams.set("limit", "100")
          logUrl.searchParams.set("sort", "desc")
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 10_000)
          let response: Response
          let payload: unknown
          try {
            response = await trackedTornFetch("gym-training-history-latest", logUrl.toString(), {
              headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
              signal: controller.signal,
            }, fetch, session.player_id)
            payload = await response.json().catch(() => null)
          } finally { clearTimeout(timeout) }
          const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : null
          if (!response.ok || apiError || !isRecord(payload) || !Array.isArray(payload.log)) {
            throw new Error(apiError?.code === 5 || apiError?.code === 8 || apiError?.code === 14
              ? "Torn rate-limited the latest training-log refresh. Showing your saved history."
              : "The latest Torn training logs could not be refreshed. Showing your saved history.")
          }
          currentTornLogs = payload.log
            .filter((raw: unknown) => isRecord(raw) && raw.id != null && Number.isFinite(Number(raw.timestamp)) && isGymTrainingLog(raw))
            .map((raw: Record<string, unknown>) => {
              const details = isRecord(raw.details) ? raw.details : {}
              return {
                logId: String(raw.id),
                timestamp: Number(raw.timestamp),
                category: typeof details.category === "string" ? details.category : null,
                title: typeof details.title === "string" ? details.title : null,
                record: raw,
              }
            })
          latestSyncedAt = new Date().toISOString()
        } catch {
          latestSyncError = "The latest live Torn log refresh failed. Saved historical records are still shown."
        }
      }
      const mergedLogs = new Map<string, { logId: string; timestamp: number; category: string | null; title: string | null; record: unknown }>()
      for (const log of archivedLogs) mergedLogs.set(log.logId, log)
      for (const log of currentTornLogs) mergedLogs.set(log.logId, log)
      const latestLogs = Array.from(mergedLogs.values())
        .sort((left, right) => right.timestamp - left.timestamp || right.logId.localeCompare(left.logId))
        .slice(0, 100)
      return jsonResponse({
        collectionEnabled: Number(preference?.enabled) === 1,
        connected: Boolean(connection),
        key: connection,
        job,
        totalLogs: Number(count?.total ?? 0),
        latestSyncedAt,
        latestSyncError,
        logs: latestLogs,
      }, 200, origin)
    }

    if (url.pathname === "/api/me/gym-training/key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      const preference = await db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
        .bind(session.player_id).first<{ enabled: number }>()
      if (Number(preference?.enabled) !== 1) return jsonResponse({ error: "Enable historical collection in your central portal data preferences first." }, 409, origin)
      const apiKey = await savedKey(env, session.player_id)
      if (!apiKey) return jsonResponse({ error: "Sign in with your saved Naughty Family Portal key before enabling gym training history." }, 409, origin)

      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 12000)
        let response: Response
        let payload: unknown
        try {
          response = await trackedTornFetch("gym-training-key-validation", "https://api.torn.com/v2/key/info", {
            headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
            signal: controller.signal,
          }, fetch, session.player_id)
          payload = await response.json().catch(() => null)
        } finally { clearTimeout(timeout) }
        const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
        if (!response.ok || error) {
          const code = typeof error?.code === "number" ? error.code : undefined
          const rateLimited = code === 5 || code === 8 || code === 14
          return jsonResponse({
            error: rateLimited ? "Torn request limit reached. Please retry after the limit resets."
              : code === 9 ? "Torn's API is currently disabled." : "Torn could not validate your saved portal API key.",
          }, rateLimited ? 429 : code === 9 ? 503 : 400, origin)
        }

        const root = isRecord(payload) && isRecord(payload.info) ? payload.info : null
        const owner = isRecord(root?.user) ? root.user.id : undefined
        const access = isRecord(root?.access) ? root.access : null
        const selections = isRecord(root?.selections) ? root.selections : null
        const userSelections = Array.isArray(selections?.user) ? selections.user : []
        if (String(owner ?? "") !== session.player_id) {
          return jsonResponse({ error: "Your saved portal key does not belong to this Torn account. Sign in again with your own key." }, 403, origin)
        }
        const accessType = typeof access?.type === "string" ? access.type : ""
        const logAccess = isRecord(access?.log) ? access.log : null
        const supportsLog = userSelections.includes("log") &&
          ["Full Access", "Custom Access", "Custom"].includes(accessType) &&
          logAccess?.custom_permissions !== true
        if (!supportsLog) {
          return jsonResponse({
            error: logAccess?.custom_permissions === true
              ? "This key restricts User → Log to selected categories or log IDs. Gym training history needs unrestricted User → Log access to avoid silently incomplete imports."
              : "Gym training history needs an unrestricted Custom User → Log selection.",
          }, 400, origin)
        }
        const factionId = await verifyFactionMembershipWithKey(apiKey)
        if (!await isActiveOrganizationFaction(env, factionId)) {
          await applyConfirmedFactionDeparture(env, session.player_id, factionId)
          return jsonResponse({ error: "Your membership in an active registered organization faction could not be confirmed." }, 403, origin)
        }
        const now = new Date().toISOString()
        await db.prepare(
          "INSERT INTO gym_training_historical_keys (player_id, last_four, access_level, last_validated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET last_four = excluded.last_four, access_level = excluded.access_level, last_validated_at = excluded.last_validated_at, updated_at = excluded.updated_at",
        ).bind(session.player_id, apiKey.slice(-4), accessType, now, now, now).run()
        return jsonResponse({ saved: true, lastFour: apiKey.slice(-4), accessLevel: accessType, lastValidatedAt: now }, 200, origin)
      } catch (error) {
        return tornError(error, origin)
      }
    }

    if (url.pathname === "/api/me/gym-training/collect" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      if (!env.GLOBAL_RANKINGS_QUEUE) return jsonResponse({ error: "The background collection queue is not configured." }, 503, origin)
      const db = requireDb(env)
      const [preference, connection] = await Promise.all([
        db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>(),
        db.prepare("SELECT player_id FROM gym_training_historical_keys WHERE player_id = ?")
          .bind(session.player_id).first<{ player_id: string }>(),
      ])
      if (Number(preference?.enabled) !== 1 || !connection) {
        return jsonResponse({ error: "Enable central historical collection and validate your member key's User → Log access before queuing gym training history." }, 409, origin)
      }
      let job = await db.prepare("SELECT job_id AS jobId, status, pages_collected AS pagesCollected, logs_scanned AS logsScanned, logs_collected AS logsCollected FROM gym_training_collection_jobs WHERE player_id = ?")
        .bind(session.player_id).first<{ jobId: string; status: string; pagesCollected: number; logsScanned: number; logsCollected: number }>()
      if (job?.status === "complete") return jsonResponse({ queued: false, alreadyComplete: true, job }, 200, origin)
      if (job && ["queued", "running"].includes(job.status)) return jsonResponse({ queued: false, job }, 200, origin)

      const now = new Date().toISOString()
      const jobId = job?.jobId || crypto.randomUUID()
      if (job) {
        await db.prepare("UPDATE gym_training_collection_jobs SET status = 'queued', cursor_url = NULL, cursor_direction = NULL, pages_collected = 0, logs_scanned = 0, logs_collected = 0, last_error = NULL, completed_at = NULL, updated_at = ? WHERE player_id = ?")
          .bind(now, session.player_id).run()
      } else {
        await db.prepare("INSERT INTO gym_training_collection_jobs (job_id, player_id, status, cursor_url, cursor_direction, pages_collected, logs_scanned, logs_collected, created_at, updated_at) VALUES (?, ?, 'queued', NULL, NULL, 0, 0, 0, ?, ?)")
          .bind(jobId, session.player_id, now, now).run()
      }
      await sendGymTrainingCollectionJob(env, jobId)
      job = { jobId, status: "queued", pagesCollected: 0, logsScanned: 0, logsCollected: 0 }
      return jsonResponse({ queued: true, job }, 202, origin)
    }

    if (url.pathname === "/api/me/halloween/key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      try {
        const apiKey = await savedKey(env, session.player_id) ?? ""
        const centralConsent = await requireDb(env).prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>()
        if (Number(centralConsent?.enabled) !== 1) return jsonResponse({ error: "Enable historical collection in your central portal data preferences first." }, 409, origin)
        if (!apiKey) return jsonResponse({ error: "Sign in with your single Naughty Family Portal Torn API key before enabling historical collection." }, 409, origin)
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 12000)
        let payload: unknown
        let response: Response
        try {
          response = await trackedTornFetch("scheduled-key-owner-validation", "https://api.torn.com/v2/key/info", {
            headers: { Authorization: "ApiKey " + apiKey, Accept: "application/json" },
            signal: controller.signal,
          }, fetch, session.player_id)
          payload = await response.json().catch(() => null)
        } finally { clearTimeout(timeout) }
        const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null
        if (!response.ok || error) {
          const code = typeof error?.code === "number" ? error.code : undefined
          const rateLimited = code === 5 || code === 8 || code === 14
          return jsonResponse({ error: rateLimited ? "Torn request limit reached. Please retry after the limit resets." : code === 9 ? "Torn's API is currently disabled." : "Torn could not validate that API key. Check the key and try again." }, rateLimited ? 429 : code === 9 ? 503 : 400, origin)
        }
        const root = isRecord(payload) && isRecord(payload.info) ? payload.info : null
        const keyOwner = isRecord(root?.user) ? root.user.id : undefined
        const access = isRecord(root?.access) ? root.access : null
        const selections = isRecord(root?.selections) ? root.selections : null
        const userSelections = Array.isArray(selections?.user) ? selections.user : []
        if (String(keyOwner ?? "") !== session.player_id) return jsonResponse({ error: "Your saved portal key does not belong to this Torn account. Sign in again with your own key." }, 403, origin)
        const accessType = typeof access?.type === "string" ? access.type : ""
        const supportsCustomArchive = ["Full Access", "Custom Access", "Custom"].includes(accessType) && userSelections.includes("log") && userSelections.includes("attacks")
        if (!supportsCustomArchive) return jsonResponse({ error: "Halloween historical collection needs a Custom API key with both User → Log and User → Attacks selections." }, 400, origin)
        if (!userSelections.includes("log")) return jsonResponse({ error: "Your saved portal key is missing the User → Log selection required for historical Halloween collection." }, 400, origin)
        if (!userSelections.includes("attacks")) return jsonResponse({ error: "Your saved portal key is missing the User → Attacks selection required for Revitalize proc collection." }, 400, origin)
        const encrypted = await encryptKey(env, apiKey)
        const now = new Date().toISOString()
        await requireDb(env).prepare("INSERT INTO halloween_historical_keys (player_id, ciphertext, iv, last_four, access_level, consent_version, consented_at, last_validated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, last_four = excluded.last_four, access_level = excluded.access_level, consent_version = excluded.consent_version, consented_at = excluded.consented_at, last_validated_at = excluded.last_validated_at, updated_at = excluded.updated_at")
          .bind(session.player_id, encrypted.ciphertext, encrypted.iv, apiKey.slice(-4), accessType, PORTAL_CONSENT_VERSION, now, now, now, now).run()
        await requireDb(env).prepare("INSERT OR IGNORE INTO event_history_consent_records (player_id, event_key, first_consented_at) VALUES (?, 'halloween', ?)")
          .bind(session.player_id, now).run()
        return jsonResponse({ saved: true, lastFour: apiKey.slice(-4), accessLevel: accessType, consentedAt: now, lastValidatedAt: now }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }
    if (url.pathname === "/api/me/halloween/key" && request.method === "DELETE") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      await requireDb(env).prepare("DELETE FROM halloween_historical_keys WHERE player_id = ?").bind(session.player_id).run()
      await requireDb(env).prepare("UPDATE halloween_collection_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE player_id = ? AND status IN ('queued', 'running')")
        .bind("The member disconnected their historical collection key.", new Date().toISOString(), session.player_id).run()
      return jsonResponse({ deleted: true, historicalRecordsRetained: true }, 200, origin)
    }
    if (url.pathname === "/api/me/halloween/event-window" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const yearValue = Number(url.searchParams.get("year") || new Date().getUTCFullYear())
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      const personal = await getHalloweenMemberEventWindow(env, session.player_id, yearValue)
      if (!personal) return jsonResponse({ error: "No Halloween event window is configured for that year." }, 404, origin)
      const db = requireDb(env)
      const [job, snapshot, liveJob, log] = await Promise.all([
        db.prepare("SELECT job_id FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ job_id: string }>(),
        db.prepare("SELECT captured_at FROM halloween_live_snapshots WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ captured_at: string }>(),
        db.prepare("SELECT job_id FROM halloween_live_snapshot_jobs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ job_id: string }>(),
        db.prepare("SELECT log_id FROM halloween_event_logs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ log_id: string }>(),
      ])
      return jsonResponse({
        event: { eventYear: personal.event.eventYear, calendarStartAt: personal.event.startAt, calendarEndAt: personal.event.endAt },
        myWindow: personal.window,
        locked: Boolean(job || snapshot || liveJob || log),
        timeZone: "TCT (UTC)",
      }, 200, origin)
    }
    if (url.pathname === "/api/me/halloween/event-window" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const body: unknown = await request.json().catch(() => null)
      const yearValue = isRecord(body) ? Number(body.year) : Number.NaN
      const startTime = isRecord(body) && typeof body.startTime === "string" ? body.startTime : ""
      const timeMatch = startTime.match(/^(\d{2}):(\d{2})$/)
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100 || !timeMatch) return jsonResponse({ error: "Choose a valid event year and start time." }, 400, origin)
      const startMinuteOfDay = Number(timeMatch[1]) * 60 + Number(timeMatch[2])
      if (startMinuteOfDay < 600 || startMinuteOfDay > 960 || startMinuteOfDay % 15 !== 0) {
        return jsonResponse({ error: "Start times must be between 10:00 and 16:00 TCT in 15-minute increments." }, 400, origin)
      }
      const db = requireDb(env)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      const event = await db.prepare("SELECT event_year AS eventYear, start_at AS startAt, end_at AS endAt, requires_time_confirmation AS requiresTimeConfirmation FROM halloween_event_windows WHERE event_year = ?")
        .bind(yearValue).first<HalloweenEventDefinition>()
      if (!event) return jsonResponse({ error: "No Halloween event window is configured for that year." }, 404, origin)
      if (Number(event.requiresTimeConfirmation ?? 1) !== 1) return jsonResponse({ error: "Torn already supplied this event's collection window. A manual time confirmation is not needed." }, 409, origin)
      let personalWindow: HalloweenMemberEventWindow
      try { personalWindow = { ...buildHalloweenMemberEventWindow(event, startMinuteOfDay), requiresConfirmation: true, source: "user_confirmed" } }
      catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : "The event window is invalid." }, 409, origin) }
      const existingSlot = await db.prepare("SELECT start_minute_of_day AS startMinuteOfDay FROM halloween_member_event_slots WHERE player_id = ? AND event_year = ?")
        .bind(session.player_id, yearValue).first<{ startMinuteOfDay: number }>()
      const [job, snapshot, liveJob, log] = await Promise.all([
        db.prepare("SELECT job_id FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ job_id: string }>(),
        db.prepare("SELECT captured_at FROM halloween_live_snapshots WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ captured_at: string }>(),
        db.prepare("SELECT job_id FROM halloween_live_snapshot_jobs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ job_id: string }>(),
        db.prepare("SELECT log_id FROM halloween_event_logs WHERE player_id = ? AND event_year = ? LIMIT 1").bind(session.player_id, yearValue).first<{ log_id: string }>(),
      ])
      if (job || snapshot || liveJob || log) {
        if (Number(existingSlot?.startMinuteOfDay) === startMinuteOfDay) return jsonResponse({ saved: true, locked: true, myWindow: personalWindow }, 200, origin)
        return jsonResponse({ error: "Your event time is locked because collection or snapshot capture has already started. Contact an administrator to correct it safely." }, 409, origin)
      }
      const now = new Date().toISOString()
      await db.prepare("INSERT INTO halloween_member_event_slots (event_year, player_id, start_minute_of_day, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, 'user_confirmed') ON CONFLICT(event_year, player_id) DO UPDATE SET start_minute_of_day = excluded.start_minute_of_day, source = 'user_confirmed', updated_at = excluded.updated_at")
        .bind(yearValue, session.player_id, startMinuteOfDay, now, now).run()
      return jsonResponse({ saved: true, locked: false, myWindow: personalWindow }, 200, origin)
    }
    if (url.pathname === "/api/me/halloween/live" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const yearValue = Number(url.searchParams.get("year") || new Date().getUTCFullYear())
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      const db = requireDb(env)
      const event = await db.prepare("SELECT event_year AS eventYear, start_at AS startAt, end_at AS endAt, live_collection_enabled AS liveCollectionEnabled FROM halloween_event_windows WHERE event_year = ?")
        .bind(yearValue).first<{ eventYear: number; startAt: string; endAt: string; liveCollectionEnabled: number }>()
      if (!event) return jsonResponse({ error: "No Halloween event window is configured for that year." }, 404, origin)
      const rows = await db.prepare(
        "SELECT p.player_id AS playerId, p.player_name AS playerName, es.start_minute_of_day AS startMinuteOfDay, (SELECT s.treats_current FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS treatsCurrent, (SELECT s.treats_total FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS treatsTotal, (SELECT s.upgrades_json FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS upgradesJson, (SELECT s.captured_at FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS capturedAt, (SELECT s.snapshot_kind FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS snapshotKind, (SELECT s.source_timestamp FROM halloween_live_snapshots s WHERE s.event_year = ? AND s.player_id = p.player_id ORDER BY s.captured_at DESC LIMIT 1) AS sourceTimestamp, COALESCE(pc.private_data_visibility, 'self') AS privateDataVisibility FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id LEFT JOIN portal_user_consents pc ON pc.player_id = p.player_id LEFT JOIN halloween_member_event_slots es ON es.player_id = p.player_id AND es.event_year = ? WHERE p.faction_id = ? AND st.disabled_at IS NULL"
      ).bind(yearValue, yearValue, yearValue, yearValue, yearValue, yearValue, yearValue, factionId).all<Record<string, unknown>>()
      const liveRows = rows.results ?? []
      const needsFactionAccess = liveRows.some(row => String(row.playerId) !== session.player_id && normalizePrivateDataVisibility(row.privateDataVisibility) === "faction_access")
      const viewerHasFactionAccess = needsFactionAccess && await memberHasFactionApiAccess(env, session.player_id)
      const visibleLiveRows = liveRows.filter(row => {
        if (String(row.playerId) === session.player_id) return true
        const visibility = normalizePrivateDataVisibility(row.privateDataVisibility)
        return visibility === "faction_members" || (visibility === "faction_access" && viewerHasFactionAccess)
      })
      const leaderboard = visibleLiveRows.map((row) => {
        const memberWindow = row.startMinuteOfDay == null ? null : buildHalloweenMemberEventWindow(event, Number(row.startMinuteOfDay))
        const snapshotMs = row.capturedAt == null ? Number.NaN : Date.parse(String(row.capturedAt))
        const memberStartMs = memberWindow?.startAt ? Date.parse(memberWindow.startAt) : Number.NaN
        const memberEndMs = memberWindow?.endAt ? Date.parse(memberWindow.endAt) : Number.NaN
        // Opening and closing captures intentionally bracket the personal event
        // window. Do not hide a valid closing snapshot merely because it was
        // captured after the member's end boundary (for example, after queue
        // recovery), or an opening snapshot taken just before the start.
        const isOpeningSnapshot = row.snapshotKind === "opening" && Number.isFinite(memberStartMs) &&
          snapshotMs >= memberStartMs - 5 * 60 * 1000 && snapshotMs <= memberStartMs + 5 * 60 * 1000
        const isClosingSnapshot = row.snapshotKind === "closing" && Number.isFinite(memberEndMs) && snapshotMs >= memberEndMs
        const isInEventWindow = Number.isFinite(memberStartMs) && Number.isFinite(memberEndMs) &&
          snapshotMs >= memberStartMs && snapshotMs < memberEndMs
        const hasSnapshotInWindow = Boolean(memberWindow?.startAt && memberWindow.endAt && Number.isFinite(snapshotMs) &&
          (isInEventWindow || isOpeningSnapshot || isClosingSnapshot))
        let upgrades: unknown[] | null = null
        if (hasSnapshotInWindow && row.upgradesJson != null) {
          try { const parsed = JSON.parse(String(row.upgradesJson)); upgrades = Array.isArray(parsed) ? parsed : null } catch { upgrades = null }
        }
        return {
          playerId: String(row.playerId),
          playerName: String(row.playerName),
          eventWindowConfigured: Boolean(memberWindow),
          startTime: memberWindow?.startTime ?? null,
          eventStartAt: memberWindow?.startAt ?? null,
          eventEndAt: memberWindow?.endAt ?? null,
          currentTreats: hasSnapshotInWindow && row.treatsCurrent != null ? Number(row.treatsCurrent) : null,
          totalTreats: hasSnapshotInWindow && row.treatsTotal != null ? Number(row.treatsTotal) : null,
          upgradesUnlocked: upgrades === null ? null : upgrades.length,
          upgrades,
          capturedAt: hasSnapshotInWindow ? row.capturedAt : null,
          snapshotKind: hasSnapshotInWindow ? row.snapshotKind : null,
          sourceTimestamp: hasSnapshotInWindow && row.sourceTimestamp != null ? Number(row.sourceTimestamp) : null,
          coverage: hasSnapshotInWindow ? "captured" : "not_collected",
        }
      }).sort((a, b) => (b.totalTreats ?? -1) - (a.totalTreats ?? -1) || a.playerName.localeCompare(b.playerName))
      const personal = await getHalloweenMemberEventWindow(env, session.player_id, yearValue)
      return jsonResponse({ event, myWindow: personal?.window ?? null, leaderboard, mySnapshot: leaderboard.find((row) => row.playerId === session.player_id) ?? null }, 200, origin)
    }
    if (url.pathname === "/api/me/halloween/live-snapshot" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const body: unknown = await request.json().catch(() => null)
      const yearValue = isRecord(body) ? Number(body.year) : new Date().getUTCFullYear()
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      try {
        const snapshot = await runHalloweenLiveSnapshot(env, session.player_id, yearValue, "manual")
        return jsonResponse({ captured: true, snapshot }, 200, origin)
      } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : "Could not capture the Halloween summary." }, 409, origin) }
    }
    if (url.pathname === "/api/me/halloween/archive" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      const requestedYear = (url.searchParams.get("year") || String(new Date().getUTCFullYear())).trim().toLowerCase()
      if (requestedYear === "all") return jsonResponse(await loadHalloweenAllTimeArchive(env, db, session.player_id, factionId), 200, origin)
      const yearValue = Number(requestedYear)
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      const event = await db.prepare("SELECT event_year AS eventYear, start_at AS startAt, end_at AS endAt FROM halloween_event_windows WHERE event_year = ?")
        .bind(yearValue).first<{ eventYear: number; startAt: string; endAt: string }>()
      if (!event) return jsonResponse({ error: "No Halloween event window is configured for that year." }, 404, origin)
      const members = await db.prepare(
        "SELECT p.player_id AS playerId, p.player_name AS playerName, es.start_minute_of_day AS startMinuteOfDay, EXISTS(SELECT 1 FROM halloween_historical_keys k WHERE k.player_id = p.player_id) AS keyConnected, (SELECT j.status FROM halloween_collection_jobs j WHERE j.player_id = p.player_id AND j.event_year = ? ORDER BY j.updated_at DESC LIMIT 1) AS collectionStatus, (SELECT j.pages_collected FROM halloween_collection_jobs j WHERE j.player_id = p.player_id AND j.event_year = ? ORDER BY j.updated_at DESC LIMIT 1) AS pagesCollected, (SELECT j.status FROM halloween_attack_metrics_jobs j WHERE j.player_id = p.player_id AND j.event_year = ? ORDER BY j.updated_at DESC LIMIT 1) AS attackMetricsStatus, (SELECT j.outcomes_version FROM halloween_attack_metrics_jobs j WHERE j.player_id = p.player_id AND j.event_year = ? ORDER BY j.updated_at DESC LIMIT 1) AS attackOutcomesVersion, (SELECT COUNT(*) FROM halloween_event_logs l WHERE l.event_year = ? AND l.player_id = p.player_id) AS storedLogCount, (SELECT COALESCE(SUM(l.is_hit), 0) FROM halloween_event_logs l WHERE l.event_year = ? AND l.player_id = p.player_id) AS storedHitCount, (SELECT MAX(l.collected_at) FROM halloween_event_logs l WHERE l.event_year = ? AND l.player_id = p.player_id) AS lastCollectedAt, COALESCE(pc.private_data_visibility, 'self') AS privateDataVisibility FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id LEFT JOIN portal_user_consents pc ON pc.player_id = p.player_id LEFT JOIN halloween_member_event_slots es ON es.player_id = p.player_id AND es.event_year = ? WHERE p.faction_id = ? AND st.disabled_at IS NULL"
      ).bind(yearValue, yearValue, yearValue, yearValue, yearValue, yearValue, yearValue, yearValue, factionId).all<Record<string, unknown>>()
      const archiveRows = members.results ?? []
      const needsFactionAccess = archiveRows.some(row => String(row.playerId) !== session.player_id && normalizePrivateDataVisibility(row.privateDataVisibility) === "faction_access")
      const viewerHasFactionAccess = needsFactionAccess && await memberHasFactionApiAccess(env, session.player_id)
      const visibleArchiveRows = archiveRows.filter(row => {
        if (String(row.playerId) === session.player_id) return true
        const visibility = normalizePrivateDataVisibility(row.privateDataVisibility)
        return visibility === "faction_members" || (visibility === "faction_access" && viewerHasFactionAccess)
      })
      const leaderboard = visibleArchiveRows.map((row) => {
        const status = typeof row.collectionStatus === "string" ? row.collectionStatus : null
        const statusText = status ?? (row.keyConnected ? "ready" : "not_collected")
        const complete = statusText === "complete"
        return {
          playerId: String(row.playerId),
          playerName: String(row.playerName),
          eventWindowConfigured: row.startMinuteOfDay != null,
          startTime: row.startMinuteOfDay == null ? null : formatHalloweenStartTime(Number(row.startMinuteOfDay)),
          keyConnected: row.keyConnected === 1,
          collectionStatus: statusText,
          attackMetricsStatus: typeof row.attackMetricsStatus === "string" ? row.attackMetricsStatus : "not_collected",
          attackOutcomesStatus: row.attackMetricsStatus === "complete"
            ? Number(row.attackOutcomesVersion ?? 0) >= 1 ? "complete" : "refresh_required"
            : typeof row.attackMetricsStatus === "string" ? row.attackMetricsStatus : "not_collected",
          pagesCollected: Number(row.pagesCollected ?? 0),
          logsCollected: Number(row.storedLogCount ?? 0),
          totalHits: complete ? Number(row.storedHitCount ?? 0) : null,
          lastCollectedAt: row.lastCollectedAt ?? null,
          coverage: complete ? "complete" : statusText === "running" || statusText === "queued" ? "collecting" : statusText === "failed" && Number(row.storedLogCount ?? 0) > 0 ? "partial" : "not_collected",
        }
      }).sort((a, b) => (b.totalHits ?? -1) - (a.totalHits ?? -1) || a.playerName.localeCompare(b.playerName))
      const availableEventYears = (await loadRecordedHalloweenEventWindows(db)).map((item) => item.eventYear)
      const completeMemberIds = leaderboard.filter((member) => member.coverage === "complete").map((member) => member.playerId)
      const metricsByPlayer = await loadHalloweenEventMetricsForPlayers(db, yearValue, completeMemberIds)
      const revitalizeCoverage = completeMemberIds.length
        ? await db.prepare("SELECT COUNT(*) AS members FROM halloween_attack_metrics_jobs WHERE event_year = ? AND status = 'complete' AND player_id IN (" + completeMemberIds.map(() => "?").join(", ") + ")")
          .bind(yearValue, ...completeMemberIds).first<{ members: number }>()
        : { members: 0 }
      const eventTotals = {
        ...sumHalloweenEventMetrics(Array.from(metricsByPlayer.values())),
        coveredMembers: completeMemberIds.length,
        revitalizeCoveredMembers: Number(revitalizeCoverage?.members ?? 0),
        coveredMemberYears: completeMemberIds.length,
        revitalizeCoveredMemberYears: Number(revitalizeCoverage?.members ?? 0),
      }
      const myEventMetrics = metricsByPlayer.get(session.player_id) ?? null
      const myExchangeMarketValue = await loadHalloweenExchangeMarketValue(env, db, myEventMetrics?.basketItemsById ?? {})
      const personal = await getHalloweenMemberEventWindow(env, session.player_id, yearValue)
      const memberComparisons = leaderboard.map((member) => ({
        playerId: member.playerId,
        playerName: member.playerName,
        totalHits: member.totalHits,
        coverage: member.coverage,
        attackMetricsStatus: member.attackMetricsStatus,
         attackOutcomesStatus: member.attackOutcomesStatus,
        completedEventYears: [yearValue].filter(() => member.coverage === "complete"),
        metrics: metricsByPlayer.get(member.playerId) ?? null,
      }))
      return jsonResponse({
        event,
        events: [event],
        eventYears: availableEventYears,
        myWindow: personal?.window ?? null,
        leaderboard,
        myCollection: leaderboard.find((row) => row.playerId === session.player_id) ?? null,
        myEventMetrics,
        myExchangeMarketValue,
        eventTotals,
        memberComparisons,
      }, 200, origin)
    }
    const halloweenMemberMatch = url.pathname.match(/^\/api\/me\/halloween\/members\/(\d+)$/)
    if (halloweenMemberMatch && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const targetId = halloweenMemberMatch[1]
      const requestedYear = (url.searchParams.get("year") || String(new Date().getUTCFullYear())).trim().toLowerCase()
      const allTimeDetail = requestedYear === "all"
      const yearValue = Number(requestedYear)
      if (!allTimeDetail && (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100)) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      const db = requireDb(env)
      const member = await db.prepare("SELECT p.player_id AS playerId, p.player_name AS playerName FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE p.player_id = ? AND p.faction_id = ? AND st.disabled_at IS NULL")
        .bind(targetId, factionId).first<{ playerId: string; playerName: string }>()
      if (!member) return jsonResponse({ error: "That member is not currently verified in your faction." }, 404, origin)
       if (!(await privateDataVisibilityAllows(env, targetId, session.player_id))) {
         return jsonResponse({ error: "This member's private-data visibility does not include your account." }, 403, origin)
       }
      if (allTimeDetail) {
        const eventYears = (await loadRecordedHalloweenEventWindows(db)).map((item) => item.eventYear)
        if (!eventYears.length) return jsonResponse({ member, collection: { status: "not_collected", coverage: "not_collected", logsCollected: 0 }, dailyActivity: [], metrics: null, logs: [] }, 200, origin)
        const yearParams = eventYears.map(() => "?").join(", ")
        const [jobs, logs, daily, logSummary] = await Promise.all([
          db.prepare(`SELECT event_year AS eventYear, status, logs_collected AS logsCollected, pages_collected AS pagesCollected, last_error AS lastError, updated_at AS updatedAt, completed_at AS completedAt FROM halloween_collection_jobs WHERE player_id = ? AND event_year IN (${yearParams}) ORDER BY updated_at DESC`)
            .bind(targetId, ...eventYears).all<Record<string, unknown>>(),
          db.prepare(`SELECT event_year AS eventYear, log_id AS logId, event_timestamp AS timestamp, log_type_id AS logTypeId, category, title, labels_json AS labelsJson, is_hit AS isHit, log_json AS logJson, collected_at AS collectedAt FROM halloween_event_logs WHERE player_id = ? AND event_year IN (${yearParams}) ORDER BY event_year DESC, event_timestamp DESC, log_id DESC LIMIT 250`)
            .bind(targetId, ...eventYears).all<Record<string, unknown>>(),
          db.prepare(`SELECT event_year AS eventYear, date(event_timestamp, 'unixepoch') AS eventDay, SUM(is_hit) AS totalHits, COUNT(*) AS relevantLogs FROM halloween_event_logs WHERE player_id = ? AND event_year IN (${yearParams}) GROUP BY event_year, date(event_timestamp, 'unixepoch') ORDER BY event_year, eventDay`)
            .bind(targetId, ...eventYears).all<Record<string, unknown>>(),
          db.prepare(`SELECT event_year AS eventYear, COUNT(*) AS logsCollected, COALESCE(SUM(is_hit), 0) AS totalHits, MAX(collected_at) AS lastCollectedAt FROM halloween_event_logs WHERE player_id = ? AND event_year IN (${yearParams}) GROUP BY event_year`)
            .bind(targetId, ...eventYears).all<{ eventYear: number; logsCollected: number; totalHits: number; lastCollectedAt: string | null }>(),
        ])
        const latestJobs = new Map<number, Record<string, unknown>>()
        for (const row of jobs.results ?? []) if (!latestJobs.has(Number(row.eventYear))) latestJobs.set(Number(row.eventYear), row)
        const logsByYear = new Map<number, { logsCollected: number; totalHits: number; lastCollectedAt: string | null }>()
        for (const row of logSummary.results ?? []) logsByYear.set(Number(row.eventYear), row)
        const eligibleYears = eventYears.filter((year) => latestJobs.has(year) || logsByYear.has(year))
        const completedYears = eligibleYears.filter((year) => latestJobs.get(year)?.status === "complete")
        const hasRunning = eligibleYears.some((year) => ["queued", "running"].includes(String(latestJobs.get(year)?.status ?? "")))
        const logsCollected = eligibleYears.reduce((sum, year) => sum + Number(logsByYear.get(year)?.logsCollected ?? 0), 0)
        const totalHits = completedYears.length
          ? completedYears.reduce((sum, year) => sum + Number(logsByYear.get(year)?.totalHits ?? 0), 0)
          : null
        const lastCollectedAt = eligibleYears.map((year) => logsByYear.get(year)?.lastCollectedAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null
        const coverage = eligibleYears.length > 0 && completedYears.length === eligibleYears.length ? "complete"
          : completedYears.length > 0 || logsCollected > 0 ? "partial"
            : hasRunning ? "collecting" : "not_collected"
        const perYearMetrics: HalloweenEventMetrics[] = []
        for (const year of completedYears) {
          const yearly = await loadHalloweenEventMetricsForPlayers(db, year, [targetId])
          const metrics = yearly.get(targetId)
          if (metrics) perYearMetrics.push(metrics)
        }
        const metrics = perYearMetrics.length ? sumHalloweenEventMetrics(perYearMetrics) : null
        const lastJob = Array.from(latestJobs.values()).sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0] ?? null
        return jsonResponse({
          member,
          collection: {
            status: coverage === "complete" ? "complete" : coverage === "partial" ? "partial" : coverage === "collecting" ? "running" : String(lastJob?.status ?? "not_collected"),
            coverage,
            logsCollected,
            totalHits,
            lastCollectedAt,
            completedEventYears: completedYears,
            recordedEventYears: eligibleYears,
            lastError: lastJob?.lastError ?? null,
            updatedAt: lastJob?.updatedAt ?? null,
          },
          dailyActivity: daily.results ?? [],
          metrics,
          logs: (logs.results ?? []).map((row) => {
            let parsed: unknown = null
            try { parsed = JSON.parse(String(row.logJson ?? "null")) } catch { parsed = null }
            let labels: unknown = []
            try { labels = JSON.parse(String(row.labelsJson ?? "[]")) } catch { labels = [] }
            return { eventYear: Number(row.eventYear), logId: row.logId, timestamp: row.timestamp, title: row.title, category: row.category, labels, isHit: row.isHit === 1, details: parsed }
          }),
        }, 200, origin)
      }
      const [job, logs, daily] = await Promise.all([
        db.prepare("SELECT status, logs_collected AS logsCollected, pages_collected AS pagesCollected, last_error AS lastError, updated_at AS updatedAt, completed_at AS completedAt FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? ORDER BY updated_at DESC LIMIT 1")
          .bind(targetId, yearValue).first<Record<string, unknown>>(),
        db.prepare("SELECT log_id AS logId, event_timestamp AS timestamp, log_type_id AS logTypeId, category, title, labels_json AS labelsJson, is_hit AS isHit, log_json AS logJson, collected_at AS collectedAt FROM halloween_event_logs WHERE player_id = ? AND event_year = ? ORDER BY event_timestamp DESC, log_id DESC LIMIT 250")
          .bind(targetId, yearValue).all<Record<string, unknown>>(),
        db.prepare("SELECT date(event_timestamp, 'unixepoch') AS eventDay, SUM(is_hit) AS totalHits, COUNT(*) AS relevantLogs FROM halloween_event_logs WHERE player_id = ? AND event_year = ? GROUP BY date(event_timestamp, 'unixepoch') ORDER BY eventDay")
          .bind(targetId, yearValue).all<Record<string, unknown>>(),
      ])
      const metrics = job?.status === "complete"
        ? (await loadHalloweenEventMetricsForPlayers(db, yearValue, [targetId])).get(targetId) ?? null
        : null
      return jsonResponse({
        member,
        collection: job ? { ...job, coverage: job.status === "complete" ? "complete" : job.status === "failed" ? Number(job.logsCollected ?? 0) > 0 ? "partial" : "not_collected" : "collecting" } : { status: "not_collected", coverage: "not_collected" },
        dailyActivity: daily.results ?? [],
        metrics,
        logs: (logs.results ?? []).map((row) => {
          let parsed: unknown = null
          try { parsed = JSON.parse(String(row.logJson ?? "null")) } catch { parsed = null }
          let labels: unknown = []
          try { labels = JSON.parse(String(row.labelsJson ?? "[]")) } catch { labels = [] }
          return { eventYear: yearValue, logId: row.logId, timestamp: row.timestamp, title: row.title, category: row.category, labels, isHit: row.isHit === 1, details: parsed }
        }),
      }, 200, origin)
    }
    if (url.pathname === "/api/me/halloween/collect" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const body: unknown = await request.json().catch(() => null)
      const yearValue = isRecord(body) ? Number(body.year) : new Date().getUTCFullYear()
      if (!Number.isInteger(yearValue) || yearValue < 2000 || yearValue > 2100) return jsonResponse({ error: "A valid Halloween event year is required." }, 400, origin)
      const db = requireDb(env)
      const [key, centralConsent] = await Promise.all([
        db.prepare("SELECT player_id FROM halloween_historical_keys WHERE player_id = ?")
          .bind(session.player_id).first<{ player_id: string }>(),
        db.prepare("SELECT historical_collection_enabled AS enabled FROM portal_user_consents WHERE player_id = ?")
          .bind(session.player_id).first<{ enabled: number }>(),
      ])
      const portalKey = Number(centralConsent?.enabled) === 1
        ? await getHalloweenHistoricalCollectionKey(env, session.player_id)
        : null
      if (!key || !portalKey) return jsonResponse({ error: "Enable Halloween historical collection with your saved portal API key before collecting logs." }, 409, origin)
      await ensureHalloweenEventDefinition(env, session.player_id, yearValue)
      const event = await db.prepare("SELECT start_at AS startAt, end_at AS endAt, historical_collection_enabled AS enabled FROM halloween_event_windows WHERE event_year = ?")
        .bind(yearValue).first<{ startAt: string; endAt: string; enabled: number }>()
      if (!event || event.enabled !== 1) return jsonResponse({ error: "Historical collection is not enabled for this event year." }, 409, origin)
      const personal = await getHalloweenMemberEventWindow(env, session.player_id, yearValue)
      if (!personal?.window.configured || !personal.window.startAt || !personal.window.endAt) {
        return jsonResponse({ error: "Select your personal Trick or Treat start time before collecting historical logs." }, 409, origin)
      }
      const cursorTs = Math.floor(Date.parse(personal.window.startAt) / 1000)
      if (!Number.isFinite(cursorTs) || Date.parse(personal.window.endAt) <= Date.parse(personal.window.startAt)) {
        return jsonResponse({ error: "The personal event window is invalid." }, 409, origin)
      }
      const now = new Date().toISOString()

      // Event logs and detailed attacks have independent permissions, cursors
      // and retry states. A previously completed log archive must not prevent
      // a newly added Revitalize collection from running.
      const [activeLog, finishedLog, existingAttack] = await Promise.all([
        db.prepare("SELECT job_id AS jobId, status, logs_collected AS logsCollected FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? AND status IN ('queued', 'running') ORDER BY updated_at DESC LIMIT 1")
          .bind(session.player_id, yearValue).first<{ jobId: string; status: string; logsCollected: number }>(),
        db.prepare("SELECT job_id AS jobId, status, logs_collected AS logsCollected FROM halloween_collection_jobs WHERE player_id = ? AND event_year = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT 1")
          .bind(session.player_id, yearValue).first<{ jobId: string; status: string; logsCollected: number }>(),
        db.prepare("SELECT job_id AS jobId, status, attacks_reviewed AS attacksReviewed, outcomes_version AS outcomesVersion FROM halloween_attack_metrics_jobs WHERE player_id = ? AND event_year = ? LIMIT 1")
          .bind(session.player_id, yearValue).first<{ jobId: string; status: string; attacksReviewed: number; outcomesVersion: number }>(),
      ])

      let logJobId = activeLog?.jobId ?? finishedLog?.jobId ?? ""
      let logStatus = activeLog?.status ?? finishedLog?.status ?? "not_started"
      let logQueueError = ""
      if (!activeLog && !finishedLog) {
        logJobId = crypto.randomUUID()
        logStatus = "queued"
        await db.prepare("INSERT INTO halloween_collection_jobs (job_id, player_id, event_year, status, cursor_ts, window_start_at, window_end_at, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)")
          .bind(logJobId, session.player_id, yearValue, cursorTs, personal.window.startAt, personal.window.endAt, now, now).run()
        try {
          await sendHalloweenCollectionJob(env, logJobId)
        } catch {
          logStatus = "failed"
          logQueueError = "The Halloween event-log collection queue is unavailable."
          await db.prepare("UPDATE halloween_collection_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("The background collection queue is unavailable. Try again later.", new Date().toISOString(), logJobId).run()
        }
      }

      let attackJobId = existingAttack?.jobId ?? ""
      let attackStatus = existingAttack?.status ?? "not_started"
      let attackQueueError = ""
      if (!existingAttack || ["failed", "cancelled"].includes(existingAttack.status) ||
          (existingAttack.status === "complete" && Number(existingAttack.outcomesVersion ?? 0) < 1)) {
        attackJobId = existingAttack?.jobId ?? crypto.randomUUID()
        attackStatus = "queued"
        if (existingAttack) {
          await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'queued', cursor_url = NULL, window_start_at = ?, window_end_at = ?, pages_collected = 0, attacks_reviewed = 0, successful_attacks = 0, lost_stalemated_attacks = 0, outcomes_version = 0, revitalize_procs = 0, revitalize_chances_json = '{}', last_error = NULL, completed_at = NULL, updated_at = ? WHERE job_id = ?")
            .bind(personal.window.startAt, personal.window.endAt, now, attackJobId).run()
        } else {
          await db.prepare("INSERT INTO halloween_attack_metrics_jobs (job_id, player_id, event_year, status, window_start_at, window_end_at, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)")
            .bind(attackJobId, session.player_id, yearValue, personal.window.startAt, personal.window.endAt, now, now).run()
        }
        try {
          await sendHalloweenAttackMetricsJob(env, attackJobId)
        } catch {
          attackStatus = "failed"
          attackQueueError = "The detailed attack collection queue is unavailable."
          await db.prepare("UPDATE halloween_attack_metrics_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ?")
            .bind("The detailed attack collection queue is unavailable. Try again later.", new Date().toISOString(), attackJobId).run()
        }
      }

      const errors = [logQueueError, attackQueueError].filter(Boolean)
      const alreadyComplete = logStatus === "complete" && attackStatus === "complete"
      return jsonResponse({
        queued: !alreadyComplete && errors.length === 0,
        resumed: Boolean(activeLog || (existingAttack && ["queued", "running"].includes(existingAttack.status))),
        alreadyComplete,
        logCollection: { jobId: logJobId || null, status: logStatus, logsCollected: Number(activeLog?.logsCollected ?? finishedLog?.logsCollected ?? 0) },
        attackCollection: { jobId: attackJobId || null, status: attackStatus, attacksReviewed: Number(existingAttack?.attacksReviewed ?? 0) },
        error: errors.length ? errors.join(" ") : undefined,
      }, errors.length ? 503 : alreadyComplete ? 200 : 202, origin)
    }
        if (url.pathname === "/api/auth/company-key" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      try {
        const body: unknown = await request.json().catch(() => null)
        const submittedKey = isRecord(body) && typeof body.apiKey === "string" ? body.apiKey.trim() : ""
        const portalKey = await savedKey(env, session.player_id)
        const isSecondary = Boolean(submittedKey && submittedKey !== portalKey)
        const apiKey = submittedKey || portalKey || ""
        if (!apiKey || apiKey.length > 256 || /\s/.test(apiKey)) {
          return jsonResponse({ error: submittedKey ? "Enter a valid company API key." : "Your saved portal API key is missing. Sign in again with your Torn key." }, 409, origin)
        }
        // A secondary company key may belong to a different Torn player than
        // the signed-in portal account. The company profile returned by Torn
        // is the authority for this connection; persistence remains scoped to
        // the authenticated portal player and the returned company ID.
        const validated = await validateCompanyKey(env, apiKey, session.player_id)
        await persistCompanyConnection(env, session.player_id, apiKey, validated, false, !isSecondary)
        const root = isRecord(validated.profile) && isRecord(validated.profile.company) ? validated.profile.company : isRecord(validated.profile) && isRecord(validated.profile.profile) ? validated.profile.profile : {}
        const type = isRecord(root.type) ? root.type : {}
        return jsonResponse({
          saved: true,
          secondary: isSecondary,
          companyId: validated.companyId,
          companyName: typeof root.name === "string" ? root.name : `Company #${validated.companyId}`,
          companyType: typeof type.name === "string" ? type.name : null,
          lastFour: apiKey.slice(-4),
        }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }
    if (url.pathname === "/api/auth/company-key" && request.method === "DELETE") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const companyId = url.searchParams.get("companyId") ?? ""
      if (!/^\d{1,12}$/.test(companyId) || !Number.isSafeInteger(Number(companyId)) || Number(companyId) <= 0) return jsonResponse({ error: "A valid company ID is required." }, 400, origin)
      const db = requireDb(env)
      const companyKey = await savedCompanyApiKey(env, session.player_id, companyId)
      if (!companyKey) return jsonResponse({ error: "No saved API key exists for this company." }, 404, origin)
      const loginKey = await savedKey(env, session.player_id)
      if (loginKey && loginKey === companyKey) return jsonResponse({ error: "This company connection is your primary portal key, not a secondary key." }, 409, origin)
      if (loginKey) {
        try {
          const loginCompany = await validateCompanyKey(env, loginKey, session.player_id)
          if (String(loginCompany.companyId) === companyId) {
            // Removing the secondary credential should fall back to the primary
            // portal key if it can read this same company.
            await saveCompanyApiKey(env, session.player_id, Number(companyId), loginKey, loginCompany.profile)
            return jsonResponse({ deleted: true, companyId, companyDataRetained: true, companyKeySaved: true, portalKeyStillProvidesAccess: true }, 200, origin)
          }
        } catch { /* The primary portal key cannot access this company; remove only the selected secondary key. */ }
      }
      const legacyKey = await savedCompanyKey(env, session.player_id)
      if (legacyKey === companyKey) await db.prepare("DELETE FROM company_keys WHERE player_id = ?").bind(session.player_id).run()
      await db.prepare("DELETE FROM company_api_keys WHERE player_id = ? AND company_id = ?").bind(session.player_id, companyId).run()
      const keyMeta = await companyKeyMeta(env, session.player_id)
      return jsonResponse({ deleted: true, companyId, companyDataRetained: true, companyKeySaved: keyMeta.saved, portalKeyStillProvidesAccess: false }, 200, origin)
    }
    if (url.pathname === "/api/auth/key" && request.method === "DELETE") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const previousPortalKey = await savedKey(env, session.player_id).catch(() => null)
      await invalidateMemberKeyDependents(env, session.player_id, previousPortalKey)
      await requireDb(env).prepare("DELETE FROM api_keys WHERE player_id = ?").bind(session.player_id).run()
      return jsonResponse({ deleted: true, companyDataRetained: true, featureConnectionsReset: true }, 200, origin)
    }
    if (url.pathname === "/api/auth/sign-out-all" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const result = await requireDb(env).prepare("DELETE FROM sessions WHERE player_id = ?").bind(session.player_id).run()
      return jsonResponse({ signedOutEverywhere: true, sessionsRevoked: Number(result.meta?.changes ?? 0) }, 200, origin)
    }
    if (url.pathname === "/api/auth/sign-out" && request.method === "POST") {
      const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
      if (token && env.DB) await requireDb(env).prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run()
      return jsonResponse({ signedOut: true }, 200, origin)
    }
    if (url.pathname === "/api/dashboard-members" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const rows = await requireDb(env).prepare("SELECT p.player_id AS playerId, p.player_name AS playerName, p.faction_verified_at AS membershipVerifiedAt, (SELECT c.company_name FROM companies c WHERE c.player_id = p.player_id ORDER BY c.fetched_at DESC LIMIT 1) AS companyName, (SELECT c.company_type FROM companies c WHERE c.player_id = p.player_id ORDER BY c.fetched_at DESC LIMIT 1) AS companyType, (SELECT c.profile_json FROM companies c WHERE c.player_id = p.player_id ORDER BY c.fetched_at DESC LIMIT 1) AS profileJson, (SELECT f.company_type_id FROM faction_member_cache f WHERE f.player_id = p.player_id AND f.is_director = 1 ORDER BY f.updated_at DESC LIMIT 1) AS cachedCompanyTypeId, (SELECT f.company_name FROM faction_member_cache f WHERE f.player_id = p.player_id AND f.is_director = 1 ORDER BY f.updated_at DESC LIMIT 1) AS cachedCompanyName, (SELECT f.company_type FROM faction_member_cache f WHERE f.player_id = p.player_id AND f.is_director = 1 ORDER BY f.updated_at DESC LIMIT 1) AS cachedCompanyType FROM players p LEFT JOIN dashboard_member_status st ON st.player_id = p.player_id WHERE p.faction_id = ? AND st.disabled_at IS NULL ORDER BY p.player_name COLLATE NOCASE").bind(NAUGHTY_SOULS_FACTION_ID).all<Record<string, unknown>>()
      const members = (rows.results ?? []).map((row) => {
        let profile: unknown = null
        try { profile = typeof row.profileJson === "string" ? JSON.parse(row.profileJson) : row.profileJson } catch { profile = null }
        const root = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : isRecord(profile) ? profile : {}
        const type = isRecord(root.type) ? root.type : {}
        const typeId = type.id ?? root.company_type_id ?? root.type_id ?? row.cachedCompanyTypeId ?? null
        return {
          playerId: String(row.playerId),
          playerName: String(row.playerName ?? "Dashboard member"),
          companyName: row.companyName == null ? (row.cachedCompanyName == null ? null : String(row.cachedCompanyName)) : String(row.companyName),
          companyType: row.companyType == null ? (row.cachedCompanyType == null ? null : String(row.cachedCompanyType)) : String(row.companyType),
          companyTypeId: typeof typeId === "number" || typeof typeId === "string" ? typeId : null,
        }
      })
      return jsonResponse({ members, updatedAt: new Date().toISOString() }, 200, origin)
    }
    if (url.pathname === "/api/me/data-sharing" && (request.method === "GET" || request.method === "POST")) {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
      if (request.method === "GET") {
        const rows = await db.prepare("SELECT p.player_id AS playerId, p.player_name AS directorName, COALESCE(NULLIF((SELECT c.company_name FROM companies c WHERE c.player_id = p.player_id ORDER BY c.fetched_at DESC LIMIT 1), ''), (SELECT f.company_name FROM faction_member_cache f WHERE f.player_id = p.player_id AND f.is_director = 1 ORDER BY f.updated_at DESC LIMIT 1)) AS companyName, COALESCE(NULLIF((SELECT c.company_type FROM companies c WHERE c.player_id = p.player_id ORDER BY c.fetched_at DESC LIMIT 1), ''), (SELECT f.company_type FROM faction_member_cache f WHERE f.player_id = p.player_id AND f.is_director = 1 ORDER BY f.updated_at DESC LIMIT 1)) AS companyType, COALESCE(r.share_financial_data, 0) AS shareFinancialData, COALESCE(r.share_employee_data, 0) AS shareEmployeeData, COALESCE(r.share_trend_data, 0) AS shareTrendData FROM players p LEFT JOIN company_sharing_recipients r ON r.recipient_player_id = p.player_id AND r.owner_player_id = ? WHERE p.player_id != ? ORDER BY p.player_name COLLATE NOCASE").bind(session.player_id, session.player_id).all<Record<string, unknown>>()
        const recipients = (rows.results ?? []).map((row) => ({ playerId: String(row.playerId), directorName: String(row.directorName ?? "Dashboard member"), companyName: row.companyName == null ? null : String(row.companyName), companyType: row.companyType == null ? null : String(row.companyType), shareFinancialData: row.shareFinancialData === 1, shareEmployeeData: row.shareEmployeeData === 1, shareTrendData: row.shareTrendData === 1 }))
        return jsonResponse({ recipients, updatedAt: new Date().toISOString() }, 200, origin)
      }
      const body: unknown = await request.json().catch(() => null)
      const supplied = isRecord(body) ? body : {}
      const recipientId = positiveId(supplied.recipientId)
      if (!recipientId || recipientId === session.player_id) return jsonResponse({ error: "Select another dashboard member to manage sharing." }, 400, origin)
      const target = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(recipientId).first<{ player_id: string }>()
      if (!target) return jsonResponse({ error: "That member does not have a dashboard account." }, 404, origin)
      const permissions = { shareFinancialData: supplied.shareFinancialData === true, shareEmployeeData: supplied.shareEmployeeData === true, shareTrendData: supplied.shareTrendData === true }
      const now = new Date().toISOString()
      await db.prepare("INSERT INTO company_sharing_recipients (owner_player_id, recipient_player_id, share_financial_data, share_employee_data, share_trend_data, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_player_id, recipient_player_id) DO UPDATE SET share_financial_data = excluded.share_financial_data, share_employee_data = excluded.share_employee_data, share_trend_data = excluded.share_trend_data, updated_at = excluded.updated_at").bind(session.player_id, recipientId, Number(permissions.shareFinancialData), Number(permissions.shareEmployeeData), Number(permissions.shareTrendData), now).run()
      return jsonResponse({ recipient: { playerId: recipientId, ...permissions }, updatedAt: now }, 200, origin)
    }
    if (url.pathname === "/api/faction/activity" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        type RosterRun = { runId: string; capturedAt: string; scheduledAt: string; memberCount: number }
        type ActivityRosterRow = {
          userId: string; name: string | null; position: string | null; level: number | null
          lastActionStatus: string | null; lastActionTimestamp: number | null
          statusDescription: string | null; statusDetails: string | null; statusState: string | null
          statusUntil: string | null; reviveSetting: string | null
          isOnWall: number | null; isInOc: number | null; hasEarlyDischarge: number | null
        }
        type ActivityChangeRow = ActivityRosterRow & {
          capturedAt: string; previousCapturedAt: string | null; previousName: string | null
          previousPosition: string | null; previousLastActionStatus: string | null
          previousStatusDescription: string | null; previousStatusDetails: string | null
          previousStatusState: string | null; previousStatusUntil: string | null
          previousReviveSetting: string | null; previousIsOnWall: number | null
          previousIsInOc: number | null; previousHasEarlyDischarge: number | null
        }
        type MembershipChange = { userId: string; memberName: string | null; firstSeenAt: string; leftObservedAt: string | null }
        type ActivityEvent = {
          id: string; eventType: string; occurredAt: string; userId: string; memberName: string
          detail: string; previousValue: string | null; currentValue: string | null
        }

        const requestedDays = Number(url.searchParams.get("days") || "30")
        const rangeDays: 7 | 30 | 90 = requestedDays === 7 ? 7 : requestedDays === 90 ? 90 : 30
        const samplingIntervalSeconds = rangeDays === 7 ? 3600 : rangeDays === 30 ? 4 * 3600 : 24 * 3600
        const generatedAt = new Date().toISOString()
        const rangeStartAt = new Date(Date.now() - rangeDays * DAY * 1000).toISOString()
        const sampledRunRows = await db.prepare(
          "SELECT runId, capturedAt, scheduledAt, memberCount FROM (SELECT s.run_id AS runId, s.captured_at AS capturedAt, s.scheduled_at AS scheduledAt, s.member_count AS memberCount, ROW_NUMBER() OVER (PARTITION BY CAST(strftime('%s', s.captured_at) AS INTEGER) / ? ORDER BY s.captured_at DESC, s.run_id DESC) AS sampleRank FROM faction_roster_snapshots s JOIN faction_performance_collection_runs c ON c.run_id = s.run_id AND c.status = 'completed' WHERE s.faction_id = ? AND s.captured_at >= ?) WHERE sampleRank = 1 ORDER BY capturedAt DESC, runId DESC LIMIT 181"
        ).bind(samplingIntervalSeconds, factionId, rangeStartAt).all<RosterRun>()
        const allSampledRuns = sampledRunRows.results ?? []
        const historyTruncated = allSampledRuns.length > 180
        const runs = allSampledRuns.slice(0, 180)
        const latest = runs[0] ?? null
        const previous = runs[1] ?? null
        const samplingIntervalHours = samplingIntervalSeconds / 3600
        if (!latest) {
          return jsonResponse({
            factionId: factionId, generatedAt, comparisonStatus: "waiting_for_roster",
            latestRoster: null, previousRoster: null, historyRangeDays: rangeDays,
            samplingIntervalHours, sampledSnapshotCount: 0, oldestSampledAt: null, historyTruncated: false,
            eventCount: 0, totalObservedEventCount: 0, eventsTruncated: false, eventCounts: {}, events: [],
            inactivityCounts: { normal: 0, inactive_24h: 0, inactive_72h: 0, unknown: 0 },
            inactivityMembers: [],
            memberProfile: null,
            memberEvents: [],
            memberEventsTruncated: false,
            memberTrend: { memberId: null, memberName: null, sampleCount: 0, knownSampleCount: 0, points: [] },
          }, 200, origin, { "cache-control": "private, max-age=30" })
        }

        const latestRowsResult = await db.prepare(
          "SELECT user_id AS userId, name, position, level, last_action_status AS lastActionStatus, last_action_timestamp AS lastActionTimestamp, status_description AS statusDescription, status_details AS statusDetails, status_state AS statusState, status_until AS statusUntil, revive_setting AS reviveSetting, is_on_wall AS isOnWall, is_in_oc AS isInOc, has_early_discharge AS hasEarlyDischarge FROM faction_member_roster_snapshots WHERE run_id = ? ORDER BY name COLLATE NOCASE, user_id"
        ).bind(latest.runId).all<ActivityRosterRow>()
        const latestRows = latestRowsResult.results ?? []
        // A current member whose canonical Torn status.description is exactly
        // "Fallen" is omitted from this activity view. Historical snapshots and
        // membership intervals are deliberately retained unchanged.
        const currentFallenUserIds = currentFallenFactionMemberIds(latestRows)
        const visibleLatestRows = latestRows.filter((member) => !currentFallenUserIds.has(String(member.userId)))

        const sampledRunsCte = [
          "WITH bucketed_runs AS (",
          " SELECT s.run_id AS runId, s.captured_at AS capturedAt, s.scheduled_at AS scheduledAt, s.member_count AS memberCount,",
          "        ROW_NUMBER() OVER (PARTITION BY CAST(strftime('%s', s.captured_at) AS INTEGER) / ? ORDER BY s.captured_at DESC, s.run_id DESC) AS sampleRank",
          " FROM faction_roster_snapshots s",
          " JOIN faction_performance_collection_runs c ON c.run_id = s.run_id AND c.status = 'completed'",
          " WHERE s.faction_id = ? AND s.captured_at >= ?",
          "), selected_runs AS (",
          " SELECT runId, capturedAt, scheduledAt, memberCount FROM bucketed_runs",
          " WHERE sampleRank = 1 ORDER BY capturedAt DESC, runId DESC LIMIT 180",
          ")",
        ].join("\n")
        const changeColumns = [
          "m.user_id AS userId", "m.name AS name", "m.position AS position", "m.level AS level",
          "m.last_action_status AS lastActionStatus", "m.last_action_timestamp AS lastActionTimestamp",
          "m.status_description AS statusDescription", "m.status_details AS statusDetails",
          "m.status_state AS statusState", "m.status_until AS statusUntil", "m.revive_setting AS reviveSetting",
          "m.is_on_wall AS isOnWall", "m.is_in_oc AS isInOc", "m.has_early_discharge AS hasEarlyDischarge",
          "r.capturedAt AS capturedAt",
          "LAG(r.capturedAt) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousCapturedAt",
          "LAG(m.name) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousName",
          "LAG(m.position) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousPosition",
          "LAG(m.last_action_status) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousLastActionStatus",
          "LAG(m.status_description) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousStatusDescription",
          "LAG(m.status_details) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousStatusDetails",
          "LAG(m.status_state) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousStatusState",
          "LAG(m.status_until) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousStatusUntil",
          "LAG(m.revive_setting) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousReviveSetting",
          "LAG(m.is_on_wall) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousIsOnWall",
          "LAG(m.is_in_oc) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousIsInOc",
          "LAG(m.has_early_discharge) OVER (PARTITION BY m.user_id ORDER BY r.capturedAt ASC, m.run_id ASC) AS previousHasEarlyDischarge",
        ]
        const changeSql = sampledRunsCte +
          ", history AS (SELECT " + changeColumns.join(", ") +
          " FROM faction_member_roster_snapshots m JOIN selected_runs r ON r.runId = m.run_id)" +
          " SELECT * FROM history WHERE previousCapturedAt IS NOT NULL AND (" +
          " lastActionStatus IS NOT previousLastActionStatus OR statusDescription IS NOT previousStatusDescription OR" +
          " statusDetails IS NOT previousStatusDetails OR statusState IS NOT previousStatusState OR statusUntil IS NOT previousStatusUntil OR" +
          " reviveSetting IS NOT previousReviveSetting OR isOnWall IS NOT previousIsOnWall OR isInOc IS NOT previousIsInOc OR" +
          " hasEarlyDischarge IS NOT previousHasEarlyDischarge OR position IS NOT previousPosition)" +
          " ORDER BY capturedAt DESC, userId LIMIT 4000"
        const [changeRows, intervalRows] = await Promise.all([
          db.prepare(changeSql).bind(samplingIntervalSeconds, factionId, rangeStartAt).all<ActivityChangeRow>(),
          db.prepare(
            "SELECT user_id AS userId, member_name AS memberName, first_seen_at AS firstSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id = ? AND ((first_seen_at > ? AND first_seen_at <= ?) OR (left_observed_at > ? AND left_observed_at <= ?)) ORDER BY COALESCE(left_observed_at, first_seen_at) DESC, user_id"
          ).bind(factionId, rangeStartAt, latest.capturedAt, rangeStartAt, latest.capturedAt).all<MembershipChange>(),
        ])

        const events: ActivityEvent[] = []
        const pushEvent = (
          eventType: string, occurredAt: string, userId: string, memberName: string | null, detail: string,
          previousValue: string | null = null, currentValue: string | null = null,
        ) => {
          if (!occurredAt) return
          events.push({
            id: [eventType, userId, occurredAt].join(":"), eventType, occurredAt, userId,
            memberName: memberName || "Unknown member", detail, previousValue, currentValue,
          })
        }
        const normalizeBoolean = (value: unknown): string => value === 1 || value === true || value === "1"
          ? "Yes"
          : value === 0 || value === false || value === "0"
            ? "No"
            : "Unknown"
        const displayValue = (value: unknown): string => value == null || String(value).trim() === ""
          ? "Unknown"
          : String(value)
        for (const interval of intervalRows.results ?? []) {
          if (interval.firstSeenAt > rangeStartAt && interval.firstSeenAt <= latest.capturedAt) {
            pushEvent("member_added", interval.firstSeenAt, String(interval.userId), interval.memberName,
              "First observed in a completed faction roster.")
          }
          if (interval.leftObservedAt && interval.leftObservedAt > rangeStartAt && interval.leftObservedAt <= latest.capturedAt) {
            pushEvent("member_removed", interval.leftObservedAt, String(interval.userId), interval.memberName,
              "Departure observed by the faction roster collector.")
          }
        }
        for (const current of changeRows.results ?? []) {
          const userId = String(current.userId)
          const memberName = current.name || current.previousName
          const occurredAt = String(current.capturedAt)
          const oldActivity = displayValue(current.previousLastActionStatus)
          const newActivity = displayValue(current.lastActionStatus)
          if (oldActivity !== newActivity) {
            pushEvent("activity_changed", occurredAt, userId, memberName,
              "Public last-action state changed between sampled completed rosters.", oldActivity, newActivity)
          }
          const statusSummary = (row: { statusDescription: string | null; statusState: string | null; statusDetails: string | null }) =>
            [row.statusDescription, row.statusState, row.statusDetails].map(value => value?.trim() || "").filter(Boolean).join(" · ") || "Unknown"
          const oldStatus = statusSummary({
            statusDescription: current.previousStatusDescription,
            statusState: current.previousStatusState,
            statusDetails: current.previousStatusDetails,
          })
          const newStatus = statusSummary(current)
          if (oldStatus !== newStatus || displayValue(current.previousStatusUntil) !== displayValue(current.statusUntil)) {
            const oldTimer = displayValue(current.previousStatusUntil)
            const newTimer = displayValue(current.statusUntil)
            const oldLabel = oldTimer === "Unknown" ? oldStatus : oldStatus + " · " + oldTimer
            const newLabel = newTimer === "Unknown" ? newStatus : newStatus + " · " + newTimer
            pushEvent("status_changed", occurredAt, userId, memberName,
              "Public member status or timer changed between sampled completed rosters.", oldLabel, newLabel)
          }
          const flagChanges: Array<[string, string, unknown, unknown]> = [
            ["wall_changed", "Wall status", current.previousIsOnWall, current.isOnWall],
            ["oc_changed", "Organized crime status", current.previousIsInOc, current.isInOc],
            ["early_discharge_changed", "Early-discharge status", current.previousHasEarlyDischarge, current.hasEarlyDischarge],
          ]
          for (const [eventType, label, from, to] of flagChanges) {
            if (normalizeBoolean(from) !== normalizeBoolean(to)) {
              pushEvent(eventType, occurredAt, userId, memberName, label + " changed.", normalizeBoolean(from), normalizeBoolean(to))
            }
          }
          const oldRevive = displayValue(current.previousReviveSetting)
          const newRevive = displayValue(current.reviveSetting)
          if (oldRevive !== newRevive) {
            pushEvent("revive_setting_changed", occurredAt, userId, memberName,
              "Configured faction revive setting changed.", oldRevive, newRevive)
          }
          const oldPosition = displayValue(current.previousPosition)
          const newPosition = displayValue(current.position)
          if (oldPosition !== newPosition) {
            pushEvent("position_changed", occurredAt, userId, memberName, "Faction position changed.", oldPosition, newPosition)
          }
        }

        const eventScanTruncated = (changeRows.results?.length ?? 0) >= 4000
        const visibleEvents = excludeCurrentFallenFactionEvents(events, currentFallenUserIds)
        const orderedEvents = visibleEvents.sort((a, b) =>
          Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id)
        ).slice(0, 500)
        const eventCounts = Object.fromEntries(Array.from(new Set(orderedEvents.map(event => event.eventType)))
          .map(eventType => [eventType, orderedEvents.filter(event => event.eventType === eventType).length]))

        const inactivityMembers = visibleLatestRows.map((member) => {
          const timestamp = typeof member.lastActionTimestamp === "number" && Number.isSafeInteger(member.lastActionTimestamp)
            ? member.lastActionTimestamp
            : null
          const assessment = classifyFactionInactivity(timestamp, generatedAt)
          return {
            userId: String(member.userId), name: member.name || "Unknown member", position: member.position,
            level: member.level, lastActionStatus: member.lastActionStatus, lastActionAt: assessment.lastActionAt,
            elapsedSeconds: assessment.elapsedSeconds, classification: assessment.classification,
            statusDescription: member.statusDescription, statusDetails: member.statusDetails,
            statusState: member.statusState, statusUntil: member.statusUntil, reviveSetting: member.reviveSetting,
            isOnWall: member.isOnWall == null ? null : Number(member.isOnWall) === 1,
            isInOc: member.isInOc == null ? null : Number(member.isInOc) === 1,
            hasEarlyDischarge: member.hasEarlyDischarge == null ? null : Number(member.hasEarlyDischarge) === 1,
          }
        }).sort((a, b) => (b.elapsedSeconds ?? -1) - (a.elapsedSeconds ?? -1) || a.name.localeCompare(b.name))
        const inactivityCounts = {
          normal: inactivityMembers.filter(member => member.classification === "normal").length,
          inactive_24h: inactivityMembers.filter(member => member.classification === "inactive_24h").length,
          inactive_72h: inactivityMembers.filter(member => member.classification === "inactive_72h").length,
          unknown: inactivityMembers.filter(member => member.classification === "unknown").length,
        }
        const requestedMemberId = (url.searchParams.get("memberId") || "").trim()
        const selectedMember = (requestedMemberId ? inactivityMembers.find(member => member.userId === requestedMemberId) : null) ??
          inactivityMembers.find(member => member.classification !== "unknown") ?? inactivityMembers[0] ?? null
        let memberTrend: {
          memberId: string | null; memberName: string | null; sampleCount: number; knownSampleCount: number
          points: Array<{ capturedAt: string; lastActionAt: string | null; lastActionStatus: string | null; elapsedSeconds: number | null; classification: "normal" | "inactive_24h" | "inactive_72h" | "unknown" }>
        } = { memberId: null, memberName: null, sampleCount: 0, knownSampleCount: 0, points: [] }
        if (selectedMember) {
          const trendRows = await db.prepare(
            sampledRunsCte +
            " SELECT r.capturedAt AS capturedAt, m.last_action_timestamp AS lastActionTimestamp, m.last_action_status AS lastActionStatus" +
            " FROM selected_runs r JOIN faction_member_roster_snapshots m ON m.run_id = r.runId" +
            " WHERE m.user_id = ? ORDER BY r.capturedAt ASC, r.runId ASC"
          ).bind(samplingIntervalSeconds, factionId, rangeStartAt, selectedMember.userId).all<{
            capturedAt: string; lastActionTimestamp: number | null; lastActionStatus: string | null
          }>()
          const points = (trendRows.results ?? []).map((row) => {
            const timestamp = typeof row.lastActionTimestamp === "number" && Number.isSafeInteger(row.lastActionTimestamp)
              ? row.lastActionTimestamp
              : null
            const assessment = classifyFactionInactivity(timestamp, row.capturedAt)
            return {
              capturedAt: String(row.capturedAt), lastActionAt: assessment.lastActionAt,
              lastActionStatus: row.lastActionStatus, elapsedSeconds: assessment.elapsedSeconds,
              classification: assessment.classification,
            }
          })
          memberTrend = {
            memberId: selectedMember.userId, memberName: selectedMember.name,
            sampleCount: points.length, knownSampleCount: points.filter(point => point.classification !== "unknown").length, points,
          }
        }
        const allSelectedMemberEvents = selectedMember
          ? visibleEvents.filter((event) => event.userId === selectedMember.userId)
          : []
        const memberEvents = allSelectedMemberEvents.slice(0, 10)
        const memberEventsTruncated = allSelectedMemberEvents.length > memberEvents.length || eventScanTruncated
        const memberInterval = selectedMember ? await db.prepare(
          "SELECT estimated_joined_at AS estimatedJoinedAt, first_seen_at AS firstSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id = ? AND user_id = ? ORDER BY first_seen_at DESC LIMIT 1"
        ).bind(factionId, selectedMember.userId).first<Record<string, unknown>>() : null
        const memberProfile = selectedMember ? {
          ...selectedMember,
          rosterCapturedAt: latest.capturedAt,
          estimatedJoinedAt: memberInterval?.estimatedJoinedAt == null ? null : String(memberInterval.estimatedJoinedAt),
          firstSeenAt: memberInterval?.firstSeenAt == null ? null : String(memberInterval.firstSeenAt),
          leftObservedAt: memberInterval?.leftObservedAt == null ? null : String(memberInterval.leftObservedAt),
          observedChangeCount: allSelectedMemberEvents.length,
          lastObservedChangeAt: memberEvents[0]?.occurredAt ?? null,
          memberEventsTruncated,
        } : null
        return jsonResponse({
          factionId: factionId, generatedAt,
          comparisonStatus: previous ? "compared" : "waiting_for_previous_roster",
          latestRoster: { ...latest, memberCount: visibleLatestRows.length }, previousRoster: previous,
          historyRangeDays: rangeDays, samplingIntervalHours, sampledSnapshotCount: runs.length,
          oldestSampledAt: runs[runs.length - 1]?.capturedAt ?? null, historyTruncated,
          eventCount: orderedEvents.length, totalObservedEventCount: visibleEvents.length,
          eventsTruncated: visibleEvents.length > orderedEvents.length || eventScanTruncated,
          eventScanTruncated,
          eventCounts, events: orderedEvents, inactivityCounts, inactivityMembers, memberTrend,
          memberProfile, memberEvents, memberEventsTruncated,
        }, 200, origin, { "cache-control": "private, max-age=30" })
      } catch {
        return jsonResponse({ error: "Faction activity history is unavailable. Verify the completed roster snapshots and faction membership intervals." }, 503, origin)
      }
    }
    if (url.pathname === "/api/faction/weekly-history" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        const weeks = url.searchParams.get("weekStart")
        if (!weeks) {
          const reports = await db.prepare(
            "SELECT week_start_at AS weekStartAt, week_end_at AS weekEndAt, report_status AS status, member_count AS memberCount, complete_member_count AS completeMemberCount, stats_start_captured_at AS statsStartCapturedAt, stats_end_captured_at AS statsEndCapturedAt, gym_start_captured_at AS gymStartCapturedAt, gym_end_captured_at AS gymEndCapturedAt, summary_json AS summaryJson, finalized_at AS finalizedAt FROM faction_weekly_reports WHERE faction_id = ? ORDER BY week_start_at DESC LIMIT 26"
          ).bind(factionId).all<Record<string, unknown>>()
          return jsonResponse({
            reports: (reports.results ?? []).map((row) => ({
              weekStartAt: row.weekStartAt,
              weekEndAt: row.weekEndAt,
              status: row.status,
              memberCount: row.memberCount,
              completeMemberCount: row.completeMemberCount,
              statsStartCapturedAt: row.statsStartCapturedAt,
              statsEndCapturedAt: row.statsEndCapturedAt,
              gymStartCapturedAt: row.gymStartCapturedAt,
              gymEndCapturedAt: row.gymEndCapturedAt,
              summary: parseStoredJson(row.summaryJson),
              finalizedAt: row.finalizedAt,
            })),
          }, 200, origin, { "cache-control": "private, max-age=30" })
        }

        const weekStartMs = Date.parse(weeks)
        if (!Number.isFinite(weekStartMs) || !isWeeklyFactionBoundary(weekStartMs) || new Date(weekStartMs).toISOString() !== weeks) {
          return jsonResponse({ error: "Select a valid weekly report boundary." }, 400, origin)
        }
        const metricParam = (url.searchParams.get("metric") || "xantaken").trim()
        const allowedMetrics = [...WEEKLY_METRIC_NAMES, "gymEnergy", "battleStatsGained", "battleStatsChangePercent"] as readonly string[]
        const metric: FactionWeeklyRankingMetric = allowedMetrics.includes(metricParam) ? metricParam as FactionWeeklyRankingMetric : "xantaken"
        const currentReport = await db.prepare(
          "SELECT week_start_at AS weekStartAt, week_end_at AS weekEndAt, report_status AS status, member_count AS memberCount, complete_member_count AS completeMemberCount, summary_json AS summaryJson, finalized_at AS finalizedAt FROM faction_weekly_reports WHERE faction_id = ? AND week_start_at = ?"
        ).bind(factionId, weeks).first<Record<string, unknown>>()
        if (!currentReport) return jsonResponse({ error: "That completed weekly report is not available." }, 404, origin)
        const snapshotMetricColumns = WEEKLY_METRIC_NAMES.flatMap((name) => [
          "b." + name + " AS starting_" + name,
          "e." + name + " AS ending_" + name,
        ]).join(", ")
        const loadRows = async (weekStartAt: string) => db.prepare(
          "SELECT r.user_id AS userId, r.member_name AS name, r.position, r.level, r.participation, r.result_status AS status, r.metrics_json AS metricsJson, r.starting_networth AS startingNetworth, r.ending_networth AS endingNetworth, r.gym_energy AS gymEnergy, r.known_metric_count AS knownMetricCount, r.anomaly_metrics_json AS anomalyMetricsJson, r.baseline_captured_at AS baselineCapturedAt, r.ending_captured_at AS endingCapturedAt, r.ending_is_boundary AS endingIsBoundary, r.baseline_snapshot_id AS baselineSnapshotId, r.ending_snapshot_id AS endingSnapshotId, r.gym_baseline_captured_at AS gymEnergyBaselineCapturedAt, r.gym_ending_captured_at AS gymEnergyEndingCapturedAt, r.gym_ending_is_boundary AS gymEnergyEndingIsBoundary, " + snapshotMetricColumns + ", gb.gym_energy_total AS startingGymEnergy, ge.gym_energy_total AS endingGymEnergy " +
          "FROM faction_weekly_member_results r " +
          "LEFT JOIN faction_member_stat_snapshots b ON b.snapshot_id = r.baseline_snapshot_id AND b.faction_id = r.faction_id AND b.user_id = r.user_id " +
          "LEFT JOIN faction_member_stat_snapshots e ON e.snapshot_id = r.ending_snapshot_id AND e.faction_id = r.faction_id AND e.user_id = r.user_id " +
          "LEFT JOIN faction_gym_energy_snapshots gb ON gb.snapshot_id = (SELECT g.snapshot_id FROM faction_gym_energy_snapshots g WHERE g.faction_id = r.faction_id AND g.user_id = r.user_id AND g.captured_at = r.gym_baseline_captured_at AND g.collection_status != 'failed' ORDER BY g.snapshot_id DESC LIMIT 1) " +
          "LEFT JOIN faction_gym_energy_snapshots ge ON ge.snapshot_id = (SELECT g.snapshot_id FROM faction_gym_energy_snapshots g WHERE g.faction_id = r.faction_id AND g.user_id = r.user_id AND g.captured_at = r.gym_ending_captured_at AND g.collection_status != 'failed' ORDER BY g.snapshot_id DESC LIMIT 1) " +
          "WHERE r.faction_id = ? AND r.week_start_at = ? ORDER BY r.member_name COLLATE NOCASE, r.user_id"
        ).bind(factionId, weekStartAt).all<Record<string, unknown>>()

        const mapStoredMember = (row: Record<string, unknown>): WeeklyMemberResult => {
          const rawMetrics = parseStoredJson(row.metricsJson)
          const metrics = Object.fromEntries(WEEKLY_METRIC_NAMES.map((name) => [
            name,
            isRecord(rawMetrics) && typeof rawMetrics[name] === "number" && Number.isFinite(rawMetrics[name]) ? rawMetrics[name] : null,
          ])) as WeeklyMemberResult["metrics"]
          const rawAnomalies = parseStoredJson(row.anomalyMetricsJson)
          const anomalyMetrics = Array.isArray(rawAnomalies)
            ? rawAnomalies.filter((value): value is WeeklyRankingMetric => typeof value === "string" && (value === "gymEnergy" || (WEEKLY_METRIC_NAMES as readonly string[]).includes(value)))
            : []
          const optionalNumber = (value: unknown) => value === null || value === undefined ? null : Number.isFinite(Number(value)) ? Number(value) : null
          const startingMetrics = Object.fromEntries(WEEKLY_METRIC_NAMES.map((name) => [name, optionalNumber(row["starting_" + name])])) as WeeklyMemberResult["startingMetrics"]
          const endingMetrics = Object.fromEntries(WEEKLY_METRIC_NAMES.map((name) => [name, optionalNumber(row["ending_" + name])])) as WeeklyMemberResult["endingMetrics"]
          return {
            userId: String(row.userId),
            name: String(row.name ?? "Unknown member"),
            position: typeof row.position === "string" ? row.position : null,
            level: optionalNumber(row.level),
            participation: row.participation === "full_week" || row.participation === "partial_week" ? row.participation : "unknown",
            status: row.status === "complete" || row.status === "partial" || row.status === "incomplete" || row.status === "waiting_for_baseline" || row.status === "waiting_for_update" || row.status === "anomaly" ? row.status : "incomplete",
            metrics,
            startingMetrics,
            endingMetrics,
            startingGymEnergy: optionalNumber(row.startingGymEnergy),
            endingGymEnergy: optionalNumber(row.endingGymEnergy),
            startingNetworth: optionalNumber(row.startingNetworth),
            endingNetworth: optionalNumber(row.endingNetworth),
            gymEnergy: optionalNumber(row.gymEnergy),
            knownMetricCount: Number(row.knownMetricCount ?? 0),
            anomalyMetrics,
            baselineCapturedAt: typeof row.baselineCapturedAt === "string" ? row.baselineCapturedAt : null,
            endingCapturedAt: typeof row.endingCapturedAt === "string" ? row.endingCapturedAt : null,
            baselineSnapshotId: optionalNumber(row.baselineSnapshotId),
            endingSnapshotId: optionalNumber(row.endingSnapshotId),
            endingIsBoundary: Number(row.endingIsBoundary) === 1,
            gymEnergyBaselineCapturedAt: typeof row.gymEnergyBaselineCapturedAt === "string" ? row.gymEnergyBaselineCapturedAt : null,
            gymEnergyEndingCapturedAt: typeof row.gymEnergyEndingCapturedAt === "string" ? row.gymEnergyEndingCapturedAt : null,
            gymEnergyEndingIsBoundary: Number(row.gymEnergyEndingIsBoundary) === 1,
          }
        }
        const loadTornStatsSnapshots = async (weekStartAt: string, weekEndAt: string): Promise<TornStatsCollectionSnapshot[]> => {
          const rows = await db.prepare(
            "SELECT run_id AS runId, scheduled_at AS scheduledAt, captured_at AS capturedAt, members_json AS membersJson FROM faction_tornstats_snapshots WHERE faction_id = ? AND status = 'completed' AND scheduled_at >= ? AND scheduled_at <= ? ORDER BY scheduled_at, captured_at",
          ).bind(factionId, weekStartAt, weekEndAt).all<{ runId: string; scheduledAt: string; capturedAt: string; membersJson: string }>()
          return parseTornStatsCollectionSnapshots(rows.results ?? [])
        }
        const currentRows = await loadRows(weeks)
        const currentTornStatsSnapshots = await loadTornStatsSnapshots(weeks, String(currentReport.weekEndAt))
        const currentMembersWithBattleStats = withWeeklyBattleStats(
          (currentRows.results ?? []).map(mapStoredMember),
          currentTornStatsSnapshots,
          weeks,
          String(currentReport.weekEndAt),
          new Date().toISOString(),
        )
        const currentMembers = rankFactionWeeklyMembers(currentMembersWithBattleStats, metric)
        const compareTo = url.searchParams.get("compareTo")
        let priorReport: Record<string, unknown> | null = null
        let priorRanked = new Map<string, WeeklyMemberWithBattleStats & { rank: number | null }>()
        if (compareTo) {
          const compareMs = Date.parse(compareTo)
          if (!Number.isFinite(compareMs) || !isWeeklyFactionBoundary(compareMs) || new Date(compareMs).toISOString() !== compareTo || compareMs >= weekStartMs) {
            return jsonResponse({ error: "Choose an earlier completed weekly report to compare." }, 400, origin)
          }
          priorReport = await db.prepare(
            "SELECT week_start_at AS weekStartAt, week_end_at AS weekEndAt, report_status AS status, finalized_at AS finalizedAt FROM faction_weekly_reports WHERE faction_id = ? AND week_start_at = ?"
          ).bind(factionId, compareTo).first<Record<string, unknown>>()
          if (!priorReport) return jsonResponse({ error: "The comparison report is not available." }, 404, origin)
          const previousRows = await loadRows(compareTo)
          const previousTornStatsSnapshots = await loadTornStatsSnapshots(compareTo, String(priorReport.weekEndAt))
          const previousMembersWithBattleStats = withWeeklyBattleStats(
            (previousRows.results ?? []).map(mapStoredMember),
            previousTornStatsSnapshots,
            compareTo,
            String(priorReport.weekEndAt),
            new Date().toISOString(),
          )
          priorRanked = new Map(rankFactionWeeklyMembers(previousMembersWithBattleStats, metric)
            .map((member) => [member.userId, member]))
        }
        const members = currentMembers.map((member) => {
          const previous = priorRanked.get(member.userId)
          const metricValue = factionWeeklyMetricValue(member, metric)
          const previousValue = previous ? factionWeeklyMetricValue(previous, metric) : null
          const hasValues = metricValue !== null && previousValue !== null
          return {
            ...member,
            comparison: {
              previousValue,
              weeklyChange: hasValues ? metricValue - previousValue : null,
              previousRank: previous?.rank ?? null,
              rankMovement: member.rank !== null && previous?.rank !== null && previous?.rank !== undefined ? previous.rank - member.rank : null,
            },
          }
        })
        return jsonResponse({
          report: {
            weekStartAt: currentReport.weekStartAt,
            weekEndAt: currentReport.weekEndAt,
            status: currentReport.status,
            memberCount: currentReport.memberCount,
            completeMemberCount: currentReport.completeMemberCount,
            summary: parseStoredJson(currentReport.summaryJson),
            finalizedAt: currentReport.finalizedAt,
          },
          comparedReport: priorReport,
          selectedMetric: metric,
          members,
        }, 200, origin, { "cache-control": "private, max-age=60" })
      } catch {
        return jsonResponse({ error: "Weekly history storage is unavailable. Apply migration 0021 and verify the weekly report finalizer." }, 503, origin)
      }
    }
    if (url.pathname === "/api/faction/weekly-rankings" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        const nowMs = Date.now()
        const week = weeklyFactionWindow(nowMs)
        const previousWeekStartAt = new Date(weeklyFactionPreviousBoundaryStart(Date.parse(week.startAt))).toISOString()
        const requestedMetric = (url.searchParams.get("metric") || "xantaken").trim()
        const allowedRankingMetrics = [...WEEKLY_METRIC_NAMES, "gymEnergy", "battleStatsGained", "battleStatsChangePercent"] as readonly string[]
        const selectedMetric: FactionWeeklyRankingMetric = allowedRankingMetrics.includes(requestedMetric)
          ? requestedMetric as FactionWeeklyRankingMetric
          : "xantaken"
        const [membersRows, boundary, statRows, gymRows, tornStatsRows, previousResultRows] = await Promise.all([
          db.prepare(
            "SELECT user_id AS userId, member_name AS name, position, level, estimated_joined_at AS estimatedJoinedAt, first_seen_at AS firstSeenAt, left_observed_at AS leftObservedAt FROM faction_membership_intervals WHERE faction_id = ? AND first_seen_at < ? AND (left_observed_at IS NULL OR left_observed_at > ?) ORDER BY member_name COLLATE NOCASE, user_id"
          ).bind(factionId, week.endAt, week.startAt).all<WeeklyMembership>(),
          db.prepare(
            "SELECT b.stats_run_id AS statsRunId, b.gym_energy_run_id AS gymEnergyRunId, sr.status AS statsStatus, gr.status AS gymEnergyStatus, sr.completed_at AS statsCompletedAt, gr.completed_at AS gymEnergyCompletedAt, (SELECT MIN(s.captured_at) FROM faction_member_stat_snapshots s WHERE s.run_id = b.stats_run_id) AS statsCapturedAt, (SELECT MIN(g.captured_at) FROM faction_gym_energy_snapshots g WHERE g.run_id = b.gym_energy_run_id) AS gymEnergyCapturedAt FROM faction_weekly_boundary_runs b LEFT JOIN faction_performance_collection_runs sr ON sr.run_id = b.stats_run_id LEFT JOIN faction_performance_collection_runs gr ON gr.run_id = b.gym_energy_run_id WHERE b.faction_id = ? AND b.boundary_at = ?"
          ).bind(factionId, week.startAt).first<Record<string, unknown>>(),
          db.prepare(
            "SELECT snapshot_id AS snapshotId, run_id AS runId, user_id AS userId, captured_at AS capturedAt, scheduled_at AS scheduledAt, collection_status AS collectionStatus, xantaken, lsdtaken, drugsused, overdosed, alcoholused, boostersused, energydrinkused, refills, statenhancersused, networth, cantaken, exttaken, kettaken, opitaken, shrtaken, spetaken, pcptaken, victaken FROM faction_member_stat_snapshots WHERE faction_id = ? AND captured_at >= ? AND captured_at <= ? ORDER BY user_id, captured_at, snapshot_id"
          ).bind(factionId, week.startAt, week.generatedAt).all<WeeklySnapshot>(),
          db.prepare(
            "SELECT snapshot_id AS snapshotId, run_id AS runId, user_id AS userId, captured_at AS capturedAt, gym_energy_total AS gymEnergyTotal, collection_status AS collectionStatus FROM faction_gym_energy_snapshots WHERE faction_id = ? AND captured_at >= ? AND captured_at <= ? ORDER BY user_id, captured_at, snapshot_id"
          ).bind(factionId, week.startAt, week.generatedAt).all<WeeklySnapshot>(),
          db.prepare(
            "SELECT run_id AS runId, scheduled_at AS scheduledAt, captured_at AS capturedAt, status, members_json AS membersJson, member_count AS memberCount, battle_stats_member_count AS battleStatsMemberCount, fresh_battle_stats_member_count AS freshBattleStatsMemberCount, personal_stats_fallback_count AS personalStatsFallbackCount, missing_personal_stats_count AS missingPersonalStatsCount FROM faction_tornstats_snapshots WHERE faction_id = ? AND scheduled_at >= ? AND scheduled_at <= ? ORDER BY scheduled_at, captured_at"
          ).bind(factionId, week.startAt, week.endAt).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT user_id AS userId, metrics_json AS metricsJson, starting_networth AS startingNetworth, gym_energy AS gymEnergy FROM faction_weekly_member_results WHERE faction_id = ? AND week_start_at = ? AND result_status NOT IN ('incomplete', 'waiting_for_baseline', 'waiting_for_update', 'anomaly')"
          ).bind(factionId, previousWeekStartAt).all<Record<string, unknown>>(),
        ])
        const statSnapshots = statRows.results ?? []
        const gymSnapshots = gymRows.results ?? []
        const calculatedBase = (membersRows.results ?? []).map((member) => calculateWeeklyMemberResult({
          member,
          statSnapshots,
          gymSnapshots,
          weekStart: week.startAt,
          weekEnd: week.endAt,
          now: week.generatedAt,
          statsBoundaryRunId: boundary?.statsRunId == null ? null : String(boundary.statsRunId),
          gymBoundaryRunId: boundary?.gymEnergyRunId == null ? null : String(boundary.gymEnergyRunId),
        }))
        const tornRows = (tornStatsRows.results ?? []).filter((row) =>
          row.status === "completed" && typeof row.capturedAt === "string" && typeof row.scheduledAt === "string",
        )
        const tornStatsSnapshots = parseTornStatsCollectionSnapshots(tornRows.map((row) => ({
          runId: String(row.runId),
          scheduledAt: String(row.scheduledAt),
          capturedAt: String(row.capturedAt),
          membersJson: String(row.membersJson ?? "[]"),
        })))
        const calculated = withWeeklyBattleStats(
          calculatedBase,
          tornStatsSnapshots,
          week.startAt,
          week.endAt,
          week.generatedAt,
        )
        const members = rankFactionWeeklyMembers(calculated, selectedMetric)
        const previousValuesByMetric = new Map<string, Array<{ userId: string; value: number }>>()
        const priorMetricNames = [...WEEKLY_METRIC_NAMES, "gymEnergy", "networthPercent"] as const
        for (const metric of priorMetricNames) previousValuesByMetric.set(metric, [])
        for (const row of previousResultRows.results ?? []) {
          const rawMetrics = parseStoredJson(row.metricsJson)
          for (const metric of WEEKLY_METRIC_NAMES) {
            const value = isRecord(rawMetrics) && typeof rawMetrics[metric] === "number" && Number.isFinite(rawMetrics[metric])
              ? rawMetrics[metric] as number
              : null
            if (value !== null) previousValuesByMetric.get(metric)?.push({ userId: String(row.userId), value })
          }
          const gymEnergy = row.gymEnergy === null || row.gymEnergy === undefined ? null : Number(row.gymEnergy)
          if (typeof gymEnergy === "number" && Number.isFinite(gymEnergy)) {
            previousValuesByMetric.get("gymEnergy")?.push({ userId: String(row.userId), value: gymEnergy })
          }
          const priorNetworth = isRecord(rawMetrics) && typeof rawMetrics.networth === "number" && Number.isFinite(rawMetrics.networth)
            ? rawMetrics.networth : null
          const startingNetworth = row.startingNetworth === null || row.startingNetworth === undefined ? null : Number(row.startingNetworth)
          if (priorNetworth !== null && typeof startingNetworth === "number" && Number.isFinite(startingNetworth) && startingNetworth > 0) {
            previousValuesByMetric.get("networthPercent")?.push({ userId: String(row.userId), value: priorNetworth / startingNetworth * 100 })
          }
        }
        const previousRanksByMetric = new Map<string, Map<string, number>>()
        for (const [metric, rows] of previousValuesByMetric) {
          const sorted = rows.slice().sort((a, b) => b.value - a.value || a.userId.localeCompare(b.userId))
          const rankMap = new Map<string, number>()
          let priorValue: number | null = null
          let priorRank = 0
          sorted.forEach((row, index) => {
            const rank = priorValue === row.value ? priorRank : index + 1
            rankMap.set(row.userId, rank)
            priorValue = row.value
            priorRank = rank
          })
          previousRanksByMetric.set(metric, rankMap)
        }
        const membersWithPreviousRanks = members.map(member => ({
          ...member,
          previousRanks: Object.fromEntries(priorMetricNames.map(metric => [
            metric,
            previousRanksByMetric.get(metric)?.get(member.userId) ?? null,
          ])),
        }))
        const statSummary = Object.fromEntries(WEEKLY_METRIC_NAMES.map((metric) => {
          const known = calculated.map((member) => member.metrics[metric]).filter((value): value is number => value !== null)
          return [metric, { total: known.reduce((sum, value) => sum + value, 0), knownMembers: known.length }]
        }))
        const knownGymEnergy = calculated.map((member) => member.gymEnergy).filter((value): value is number => value !== null)
        const knownBattleStatsGained = calculated.map((member) => member.battleStats.battleStatsGained)
          .filter((value): value is number => value !== null)
        const knownBattleStatsPercent = calculated.map((member) => member.battleStats.battleStatsChangePercent)
          .filter((value): value is number => value !== null)
        const latestTornStatsRow = tornRows[tornRows.length - 1]
        const summary = {
          ...statSummary,
          gymEnergy: { total: knownGymEnergy.reduce((sum, value) => sum + value, 0), knownMembers: knownGymEnergy.length },
          battleStatsGained: {
            total: knownBattleStatsGained.reduce((sum, value) => sum + value, 0),
            knownMembers: knownBattleStatsGained.length,
          },
          battleStatsChangePercent: {
            average: knownBattleStatsPercent.length
              ? knownBattleStatsPercent.reduce((sum, value) => sum + value, 0) / knownBattleStatsPercent.length
              : null,
            knownMembers: knownBattleStatsPercent.length,
          },
        }
        return jsonResponse({
          factionId: factionId,
          generatedAt: week.generatedAt,
          week,
          selectedMetric,
          boundary: boundary ? (() => {
            const statsCapturedAt = boundary.statsCapturedAt == null ? null : String(boundary.statsCapturedAt)
            const gymEnergyCapturedAt = boundary.gymEnergyCapturedAt == null ? null : String(boundary.gymEnergyCapturedAt)
            const statsTimingDeviationSeconds = statsCapturedAt ? Math.round((Date.parse(statsCapturedAt) - Date.parse(week.startAt)) / 1000) : null
            const gymEnergyTimingDeviationSeconds = gymEnergyCapturedAt ? Math.round((Date.parse(gymEnergyCapturedAt) - Date.parse(week.startAt)) / 1000) : null
            return {
              scheduledAt: week.startAt,
              statsStatus: boundary.statsStatus ?? "queued",
              gymEnergyStatus: boundary.gymEnergyStatus ?? "queued",
              statsCompletedAt: boundary.statsCompletedAt ?? null,
              gymEnergyCompletedAt: boundary.gymEnergyCompletedAt ?? null,
              statsCapturedAt,
              gymEnergyCapturedAt,
              statsTimingDeviationSeconds,
              gymEnergyTimingDeviationSeconds,
              statsLate: statsTimingDeviationSeconds === null ? null : statsTimingDeviationSeconds > 300,
              gymEnergyLate: gymEnergyTimingDeviationSeconds === null ? null : gymEnergyTimingDeviationSeconds > 300,
            }
          })() : { scheduledAt: week.startAt, statsStatus: "not_scheduled", gymEnergyStatus: "not_scheduled", statsCompletedAt: null, gymEnergyCompletedAt: null, statsCapturedAt: null, gymEnergyCapturedAt: null, statsTimingDeviationSeconds: null, gymEnergyTimingDeviationSeconds: null, statsLate: null, gymEnergyLate: null },
          tornStatsCollection: {
            status: !(await loadOrganizationCredential(env, factionId, "tornstats").catch(() => null)
              || env.TORNSTATS_API_KEY?.trim())
              ? "not_configured"
              : latestTornStatsRow
                ? "available"
                : "awaiting_first_snapshot",
            lastCapturedAt: latestTornStatsRow?.capturedAt ?? null,
            memberCount: latestTornStatsRow?.memberCount ?? null,
            battleStatsMemberCount: latestTornStatsRow?.battleStatsMemberCount ?? null,
            freshBattleStatsMemberCount: latestTornStatsRow?.freshBattleStatsMemberCount ?? null,
            personalStatsFallbackCount: latestTornStatsRow?.personalStatsFallbackCount ?? null,
            missingPersonalStatsCount: latestTornStatsRow?.missingPersonalStatsCount ?? null,
          },
          summary,
          completeMembers: calculated.filter((member) => member.status === "complete").length,
          totalMembers: calculated.length,
          members: membersWithPreviousRanks,
        }, 200, origin, { "cache-control": "private, max-age=30" })
      } catch {
        return jsonResponse({ error: "Weekly ranking storage is not initialized or is temporarily unavailable. Apply the latest faction-performance and TornStats migrations, then verify the collection queue." }, 503, origin)
      }
    }


    if (url.pathname === "/api/faction/rw-rankings" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      const now = Date.now()
      const forceRefresh = url.searchParams.get("refresh") === "1"
      const cached = await db.prepare(
        "SELECT wars_json AS warsJson, member_count AS memberCount, war_count AS warCount, captured_at AS capturedAt, cache_status AS cacheStatus, last_error AS lastError FROM faction_ranked_war_cache WHERE faction_id = ?"
      ).bind(factionId).first<Record<string, unknown>>()
      const cachedAt = cached?.capturedAt == null ? NaN : Date.parse(String(cached.capturedAt))
      const cacheAgeMs = Number.isFinite(cachedAt) ? now - cachedAt : Number.POSITIVE_INFINITY
      const cacheFresh = cacheAgeMs < 6 * 60 * 60 * 1000
      const cacheRetryDelay = cached?.cacheStatus === "partial" ? 30 * 60 * 1000 : 6 * 60 * 60 * 1000
      const cachedData = cached ? parseStoredJson(cached.warsJson) : null
      if (!forceRefresh && isRecord(cachedData) && Array.isArray(cachedData.wars) && Array.isArray(cachedData.members) &&
          (cached?.cacheStatus === "complete" ? cacheFresh : cacheAgeMs < cacheRetryDelay)) {
        return jsonResponse({
          ...cachedData,
          cache: { status: cacheFresh ? "fresh" : "stale", capturedAt: cached?.capturedAt ?? null, ageSeconds: Math.floor(cacheAgeMs / 1000) },
        }, 200, origin, { "cache-control": "private, max-age=300" })
      }

      const apiKey = await loadOrganizationCredential(env, factionId, "torn")
        ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) || null : null)
      if (!apiKey) {
        if (isRecord(cachedData)) return jsonResponse({
          ...cachedData,
          cache: { status: "stale", capturedAt: cached?.capturedAt ?? null, warning: "Faction Torn API credential is unavailable; showing the last cached war matrix." },
        }, 200, origin, { "cache-control": "private, max-age=60" })
        return jsonResponse({ error: "A Torn API credential is not configured for this faction in Organization → API Connections." }, 503, origin)
      }

      try {
        const client = createTornApiClient(env, apiKey, "faction-ranked-war-rankings")
        const history = await client.getFactionRankedWars(factionId, 20, 0)
        const warSummaries = parseRankedWarHistory(history, 20)
        if (!warSummaries.length) throw new Error("Torn returned no ranked-war history for this faction.")
        const reports = []
        const failedWarIds: string[] = []
        for (let index = 0; index < warSummaries.length; index += 1) {
          const war = warSummaries[index]
          try {
            const payload = await client.getFactionRankedWarReport(war.warId)
            const report = parseRankedWarReport(payload, factionId, war)
            if (report) reports.push(report)
            else failedWarIds.push(war.warId)
          } catch {
            failedWarIds.push(war.warId)
          }
          if (index + 1 < warSummaries.length) await new Promise(resolve => setTimeout(resolve, 350))
        }
        if (!reports.length) throw new Error("Torn did not return any usable Ranked War reports for Naughty Souls.")
        const matrix = buildRankedWarMatrix(reports)
        const capturedAt = new Date().toISOString()
        const result = {
          factionId: factionId,
          generatedAt: capturedAt,
          source: "Torn API v2 faction rankedwars + rankedwarreport",
          wars: matrix.wars,
          members: matrix.members,
          summary: {
            memberCount: matrix.members.length,
            warCount: matrix.wars.length,
            requestedWarCount: warSummaries.length,
            failedWarIds,
            status: failedWarIds.length ? "partial" : "complete",
          },
        }
        const serialized = asJson(result)
        await db.prepare(
          "INSERT INTO faction_ranked_war_cache (faction_id, wars_json, member_count, war_count, captured_at, cache_status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(faction_id) DO UPDATE SET wars_json = excluded.wars_json, member_count = excluded.member_count, war_count = excluded.war_count, captured_at = excluded.captured_at, cache_status = excluded.cache_status, last_error = excluded.last_error"
        ).bind(factionId, serialized, matrix.members.length, matrix.wars.length, capturedAt, failedWarIds.length ? "partial" : "complete",
          failedWarIds.length ? "One or more ranked-war reports could not be collected." : null).run()
        return jsonResponse({
          ...result,
          cache: { status: "refreshed", capturedAt, ageSeconds: 0 },
        }, 200, origin, { "cache-control": "private, max-age=300" })
      } catch {
        if (isRecord(cachedData)) return jsonResponse({
          ...cachedData,
          cache: { status: "stale", capturedAt: cached?.capturedAt ?? null, warning: "Torn ranked-war refresh failed; showing the last cached matrix." },
        }, 200, origin, { "cache-control": "private, max-age=60" })
        return jsonResponse({ error: "Ranked War history could not be collected. Verify the Torn service key and the rankedwarreport selection." }, 503, origin)
      }
    }
    if (url.pathname === "/api/faction/weekly-battle-stats" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        const now = Date.now()
        const weekStartParam = url.searchParams.get("weekStart")
        const parsedStart = weekStartParam ? Date.parse(weekStartParam) : Date.parse(weeklyFactionWindow(now).startAt)
        if (!Number.isFinite(parsedStart) || !isWeeklyFactionBoundary(parsedStart)) {
          return jsonResponse({ error: "Select a valid Sunday 7:10 PM fixed-EST report boundary (Monday 00:10 UTC)." }, 400, origin)
        }
        const weekStartAt = new Date(parsedStart).toISOString()
        const weekEndAt = new Date(weeklyFactionWindowEnd(parsedStart)).toISOString()
        const previousWeekStartAt = new Date(weeklyFactionPreviousBoundaryStart(parsedStart)).toISOString()
        const [memberRows, snapshotRows, runRows] = await Promise.all([
          db.prepare(
            "SELECT user_id AS userId, MAX(member_name) AS name, MAX(position) AS position, MAX(level) AS level FROM faction_membership_intervals WHERE faction_id = ? AND first_seen_at < ? AND (left_observed_at IS NULL OR left_observed_at > ?) GROUP BY user_id ORDER BY name COLLATE NOCASE, user_id"
          ).bind(factionId, weekEndAt, weekStartAt).all<{ userId: string; name: string | null; position: string | null; level: number | null }>(),
          db.prepare(
            "SELECT user_id AS userId, boundary_at AS boundaryAt, member_name AS memberName, strength, defense, speed, dexterity, total, spy_type AS spyType, spy_difference AS spyDifference, spy_timestamp_seconds AS spyTimestampSeconds, spy_age_seconds AS spyAgeSeconds, personal_stats_json AS personalStatsJson, personal_stats_timestamp_seconds AS personalStatsTimestampSeconds, personal_stats_count AS personalStatsCount, collected_at AS collectedAt, collection_status AS collectionStatus FROM faction_battle_stat_snapshots WHERE faction_id = ? AND boundary_at >= ? AND boundary_at <= ? ORDER BY boundary_at, user_id"
          ).bind(factionId, previousWeekStartAt, weekEndAt).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT boundary_at AS boundaryAt, status, available_count AS availableCount, partial_count AS partialCount, unavailable_count AS unavailableCount, next_index AS nextIndex, json_array_length(target_user_ids_json) AS targetCount, completed_at AS completedAt, last_error AS lastError FROM faction_battle_stats_collection_runs WHERE faction_id = ? AND boundary_at IN (?, ?) ORDER BY boundary_at"
          ).bind(factionId, weekStartAt, weekEndAt).all<Record<string, unknown>>(),
        ])
        const snapshotsByUser = new Map<string, Record<string, unknown>[]>()
        for (const row of snapshotRows.results ?? []) {
          const userId = String(row.userId)
          const list = snapshotsByUser.get(userId) ?? []
          list.push(row)
          snapshotsByUser.set(userId, list)
        }
        const selectSnapshot = (
          userId: string,
          startAt: string,
          endAt: string,
          direction: "earliest" | "latest",
          includeEnd = false,
        ): Record<string, unknown> | undefined => {
          const startMs = Date.parse(startAt)
          const endMs = Date.parse(endAt)
          const candidates = (snapshotsByUser.get(userId) ?? []).filter(row => {
            const capturedAt = Date.parse(String(row.boundaryAt))
            return Number.isFinite(capturedAt) && capturedAt >= startMs &&
              (includeEnd ? capturedAt <= endMs : capturedAt < endMs)
          }).sort((a, b) => Date.parse(String(a.boundaryAt)) - Date.parse(String(b.boundaryAt)))
          if (!candidates.length) return undefined
          return direction === "earliest" ? candidates[0] : candidates[candidates.length - 1]
        }
        const priorEndAt = new Date(Date.parse(previousWeekStartAt) + FACTION_STATS_COLLECTION_INTERVAL_MS).toISOString()
        const startEndAt = new Date(Date.parse(weekStartAt) + FACTION_STATS_COLLECTION_INTERVAL_MS).toISOString()
        const latestAllowedAt = new Date(Math.min(now, Date.parse(weekEndAt))).toISOString()
        const previousMap = new Map<string, Record<string, unknown>>()
        const startMap = new Map<string, Record<string, unknown>>()
        const endMap = new Map<string, Record<string, unknown>>()
        for (const member of memberRows.results ?? []) {
          const userId = String(member.userId)
          const previous = selectSnapshot(userId, previousWeekStartAt, priorEndAt, "earliest")
          const start = selectSnapshot(userId, weekStartAt, startEndAt, "earliest")
          const end = selectSnapshot(userId, weekStartAt, latestAllowedAt, "latest", true)
          if (previous) previousMap.set(userId, previous)
          if (start) startMap.set(userId, start)
          if (end) endMap.set(userId, end)
        }
        const parseSnapshot = (row: Record<string, unknown> | undefined): TornStatsBattleSnapshot | null => {
          if (!row) return null
          const number = (value: unknown): number | null => value === null || value === undefined ? null : Number.isFinite(Number(value)) ? Number(value) : null
          return {
            userId: String(row.userId),
            strength: number(row.strength) ?? undefined,
            defense: number(row.defense) ?? undefined,
            speed: number(row.speed) ?? undefined,
            dexterity: number(row.dexterity) ?? undefined,
            total: number(row.total) ?? undefined,
            sourceTimestampSeconds: number(row.spyTimestampSeconds),
            collectionStatus: String(row.collectionStatus) as TornStatsBattleSnapshot["collectionStatus"],
          }
        }
        const parsePersonal = (row: Record<string, unknown> | undefined) => {
          const raw = parseStoredJson(row?.personalStatsJson)
          if (!Array.isArray(raw)) return []
          return raw.filter((value): value is { label: string; amount: number; difference: number | null; source?: string; timestampSeconds?: number | null } =>
            isRecord(value) && typeof value.label === "string" && typeof value.amount === "number" &&
            Number.isFinite(value.amount) && (value.difference === null || typeof value.difference === "number") &&
            (value.source === undefined || typeof value.source === "string") &&
            (value.timestampSeconds === undefined || value.timestampSeconds === null || typeof value.timestampSeconds === "number"),
          )
        }
        const personalStatsSourceIsFresh = (row: Record<string, unknown> | undefined): boolean => {
          if (!row || typeof row.personalStatsTimestampSeconds !== "number" || typeof row.collectedAt !== "string") return false
          const collectedAtMs = Date.parse(row.collectedAt)
          if (!Number.isFinite(collectedAtMs)) return false
          return isPersonalStatsTimestampFresh(
            row.personalStatsTimestampSeconds,
            Math.floor(collectedAtMs / 1000),
            TORNSTATS_PERSONAL_STATS_MAX_AGE_SECONDS,
          )
        }
        const personalStatValueIsFresh = (
          stat: { timestampSeconds?: number | null },
          row: Record<string, unknown> | undefined,
        ): boolean => {
          if (!row || typeof row.collectedAt !== "string") return false
          const collectedAtMs = Date.parse(row.collectedAt)
          if (!Number.isFinite(collectedAtMs)) return false
          const timestamp = stat.timestampSeconds ?? (typeof row.personalStatsTimestampSeconds === "number" ? row.personalStatsTimestampSeconds : null)
          return isPersonalStatsTimestampFresh(
            timestamp,
            Math.floor(collectedAtMs / 1000),
            TORNSTATS_PERSONAL_STATS_MAX_AGE_SECONDS,
          )
        }
        const members = (memberRows.results ?? []).map(member => {
          const previous = parseSnapshot(previousMap.get(String(member.userId)))
          const start = parseSnapshot(startMap.get(String(member.userId)))
          const end = parseSnapshot(endMap.get(String(member.userId)))
          const result = calculateReferenceWeeklyBattleStats(String(member.userId), start, end)
          const priorResult = calculateReferenceWeeklyBattleStats(String(member.userId), previous, start)
          const previousRow = previousMap.get(String(member.userId))
          const startRow = startMap.get(String(member.userId))
          const endRow = endMap.get(String(member.userId))
          const previousPersonalFresh = personalStatsSourceIsFresh(previousRow)
          const startPersonalFresh = personalStatsSourceIsFresh(startRow)
          const endPersonalFresh = personalStatsSourceIsFresh(endRow)
          const previousPersonal = parsePersonal(previousRow)
          const startPersonal = parsePersonal(startRow)
          const endPersonal = parsePersonal(endRow)
          const previousByLabel = new Map(previousPersonal.map(item => [item.label, item]))
          const startByLabel = new Map(startPersonal.map(item => [item.label, item]))
          const endByLabel = new Map(endPersonal.map(item => [item.label, item]))
          const personalLabels = Array.from(new Set([...previousByLabel.keys(), ...startByLabel.keys(), ...endByLabel.keys()])).sort()
          const personalStats = personalLabels.map(label => {
            const previousItem = previousByLabel.get(label)
            const startItem = startByLabel.get(label)
            const endItem = endByLabel.get(label)
            return {
              label,
              startingAmount: startItem?.amount ?? null,
              endingAmount: endItem?.amount ?? null,
              weeklyChange: startItem && endItem && personalStatValueIsFresh(startItem, startRow) && personalStatValueIsFresh(endItem, endRow)
                ? endItem.amount - startItem.amount : null,
              previousWeeklyChange: previousItem && startItem && personalStatValueIsFresh(previousItem, previousRow) && personalStatValueIsFresh(startItem, startRow)
                ? startItem.amount - previousItem.amount : null,
              startingDifference: startItem?.difference ?? null,
              endingDifference: endItem?.difference ?? null,
            }
          })
          return {
            ...result,
            name: member.name ?? "Unknown member",
            position: member.position,
            level: member.level,
            personalStats,
            personalStatsStartCount: startPersonal.length,
            personalStatsEndCount: endPersonal.length,
            source: {
              startingSpyType: startRow?.spyType ?? null,
              endingSpyType: endRow?.spyType ?? null,
              startingSpyDifference: startRow?.spyDifference ?? null,
              endingSpyDifference: endRow?.spyDifference ?? null,
              startingSpyAgeSeconds: startRow?.spyAgeSeconds ?? null,
              endingSpyAgeSeconds: endRow?.spyAgeSeconds ?? null,
              startingPersonalStatsFresh: startPersonalFresh,
              endingPersonalStatsFresh: endPersonalFresh,
              previousPersonalStatsFresh: previousPersonalFresh,
              startingCollectedAt: startRow?.collectedAt ?? null,
              endingCollectedAt: endRow?.collectedAt ?? null,
              startingCollectionStatus: startRow?.collectionStatus ?? "not_collected",
              endingCollectionStatus: endRow?.collectionStatus ?? "not_collected",
              previousTotalGained: priorResult.gained?.total ?? null,
              previousPercentageGained: priorResult.percentageGained,
            },
          }
        })
        const totalGainedRanks = rankBattleStatsMembers(members, "totalGained")
        const percentageRanks = rankBattleStatsMembers(members, "percentageGained")
        const totalRankMap = new Map(totalGainedRanks.map(member => [member.userId, member.currentRank]))
        const percentageRankMap = new Map(percentageRanks.map(member => [member.userId, member.currentRank]))
        const previousRankMembers = members.map(member => ({
          ...calculateReferenceWeeklyBattleStats(member.userId, parseSnapshot(previousMap.get(member.userId)), parseSnapshot(startMap.get(member.userId))),
          name: member.name,
          position: member.position,
        }))
        const previousTotalRankMap = new Map(rankBattleStatsMembers(previousRankMembers, "totalGained").map(member => [member.userId, member.currentRank]))
        const previousPercentageRankMap = new Map(rankBattleStatsMembers(previousRankMembers, "percentageGained").map(member => [member.userId, member.currentRank]))
        const rankRows = (metric: "totalGained" | "percentageGained") => {
          const ranks = metric === "totalGained" ? totalRankMap : percentageRankMap
          const previousRanks = metric === "totalGained" ? previousTotalRankMap : previousPercentageRankMap
          return members.slice().sort((a, b) => {
            const rankA = ranks.get(a.userId), rankB = ranks.get(b.userId)
            if (rankA == null && rankB == null) return a.name.localeCompare(b.name)
            if (rankA == null) return 1
            if (rankB == null) return -1
            return rankA - rankB
          }).map(member => ({ ...member, rank: ranks.get(member.userId) ?? null, previousRank: previousRanks.get(member.userId) ?? null }))
        }
        const runByBoundary = Object.fromEntries((runRows.results ?? []).map(row => [String(row.boundaryAt), row]))
        const known = members.filter(member => member.status === "complete")
        const labelCoverage = new Map<string, number>()
        for (const member of members) for (const stat of member.personalStats) {
          if (stat.weeklyChange !== null) labelCoverage.set(stat.label, (labelCoverage.get(stat.label) ?? 0) + 1)
        }
        return jsonResponse({
          factionId: factionId,
          generatedAt: new Date(now).toISOString(),
          week: {
            startAt: weekStartAt,
            endAt: weekEndAt,
            millisecondsRemaining: Math.max(0, Date.parse(weekEndAt) - now),
            secondsRemaining: Math.max(0, Math.floor((Date.parse(weekEndAt) - now) / 1000)),
          },
          collection: {
            starting: runByBoundary[weekStartAt] ?? null,
            ending: runByBoundary[weekEndAt] ?? null,
            source: "TornStats /spy/user",
            personalStatsCapturedWithSpyRequests: true,
          },
          summary: {
            memberCount: members.length,
            completeBattleStatsMembers: known.length,
            staleSpyMembers: members.filter(member => member.source.startingCollectionStatus === "stale" || member.source.endingCollectionStatus === "stale").length,
            unknownSpyFreshnessMembers: members.filter(member => member.source.startingCollectionStatus === "freshness_unknown" || member.source.endingCollectionStatus === "freshness_unknown").length,
            stalePersonalStatsMembers: members.filter(member => !member.source.startingPersonalStatsFresh || !member.source.endingPersonalStatsFresh).length,
            battleStatsCoverage: members.length ? known.length / members.length : 0,
            personalStatLabels: Array.from(labelCoverage, ([label, knownMembers]) => ({ label, knownMembers }))
              .sort((a, b) => a.label.localeCompare(b.label)),
          },
          rankings: {
            totalGained: rankRows("totalGained"),
            percentageGained: rankRows("percentageGained"),
          },
          members,
        }, 200, origin, { "cache-control": "private, max-age=30" })
      } catch {
        return jsonResponse({ error: "TornStats weekly battle-stat storage is unavailable. Apply migration 0042 and verify the faction Donor Key in Organization → API Connections." }, 503, origin)
      }
    }
    if (url.pathname === "/api/faction/performance" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        const [collectionRows, rosterHeader, rosterRows, statRows, gymRows, privateLiveRows, liveStatusCacheRow] = await Promise.all([
          db.prepare(
            "SELECT collection_kind AS collectionKind, last_success_at AS lastSuccessAt, last_run_id AS lastRunId, last_error AS lastError, updated_at AS updatedAt FROM faction_performance_collection_state WHERE faction_id = ? ORDER BY collection_kind",
          ).bind(factionId).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT s.run_id AS runId, s.captured_at AS capturedAt, s.scheduled_at AS scheduledAt, s.member_count AS memberCount FROM faction_roster_snapshots s JOIN faction_performance_collection_runs c ON c.run_id = s.run_id AND c.status = 'completed' WHERE s.faction_id = ? ORDER BY s.captured_at DESC LIMIT 1",
          ).bind(factionId).first<Record<string, unknown>>(),
          db.prepare(
            "SELECT m.user_id AS userId, m.name, m.position, m.level, m.days_in_faction AS daysInFaction, m.captured_at AS rosterCapturedAt, m.last_action_status AS lastActionStatus, m.last_action_timestamp AS lastActionTimestamp, m.last_action_relative AS lastActionRelative, m.status_description AS statusDescription, m.status_details AS statusDetails, m.status_state AS statusState, m.status_until AS statusUntil, m.status_color AS statusColor, m.is_revivable AS isRevivable, m.revive_setting AS reviveSetting, m.is_on_wall AS isOnWall, m.is_in_oc AS isInOc, m.has_early_discharge AS hasEarlyDischarge FROM faction_member_roster_snapshots m JOIN faction_roster_snapshots r ON r.run_id = m.run_id JOIN faction_performance_collection_runs c ON c.run_id = r.run_id AND c.status = 'completed' WHERE r.faction_id = ? AND r.run_id = (SELECT s.run_id FROM faction_roster_snapshots s JOIN faction_performance_collection_runs cr ON cr.run_id = s.run_id AND cr.status = 'completed' WHERE s.faction_id = ? ORDER BY s.captured_at DESC LIMIT 1) ORDER BY m.name COLLATE NOCASE, m.user_id",
          ).bind(factionId, factionId).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT s.user_id AS userId, s.captured_at AS statsCapturedAt, s.collection_status AS statsCollectionStatus, s.xantaken, s.lsdtaken, s.drugsused, s.overdosed, s.alcoholused, s.boostersused, s.energydrinkused, s.refills, s.statenhancersused, s.networth, s.cantaken, s.exttaken, s.kettaken, s.opitaken, s.shrtaken, s.spetaken, s.pcptaken, s.victaken, s.missing_metrics_json AS missingMetricsJson FROM faction_member_stat_snapshots s WHERE s.faction_id = ? AND NOT EXISTS (SELECT 1 FROM faction_member_stat_snapshots newer WHERE newer.faction_id = s.faction_id AND newer.user_id = s.user_id AND (newer.captured_at > s.captured_at OR (newer.captured_at = s.captured_at AND newer.snapshot_id > s.snapshot_id)))",
          ).bind(factionId).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT g.user_id AS userId, g.captured_at AS gymEnergyCapturedAt, g.gym_energy_total AS gymEnergyTotal, g.in_faction AS gymEnergyInFaction, g.collection_status AS gymEnergyCollectionStatus FROM faction_gym_energy_snapshots g WHERE g.faction_id = ? AND NOT EXISTS (SELECT 1 FROM faction_gym_energy_snapshots newer WHERE newer.faction_id = g.faction_id AND newer.user_id = g.user_id AND (newer.captured_at > g.captured_at OR (newer.captured_at = g.captured_at AND newer.snapshot_id > g.snapshot_id)))",
          ).bind(factionId).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT s.player_id AS userId, s.captured_at AS privateCapturedAt, s.bars_json AS barsJson, s.cooldowns_json AS cooldownsJson, s.networth_json AS networthJson, s.source_timestamps_json AS sourceTimestampsJson, k.include_networth AS includeNetworth, k.last_error AS lastError, COALESCE(pc.private_data_visibility, 'self') AS privateDataVisibility FROM faction_member_private_live_snapshots s JOIN member_private_live_keys k ON k.player_id = s.player_id AND k.faction_id = s.faction_id AND k.share_with_faction = 1 LEFT JOIN dashboard_member_status st ON st.player_id = s.player_id LEFT JOIN portal_user_consents pc ON pc.player_id = s.player_id WHERE s.faction_id = ? AND st.disabled_at IS NULL",
          ).bind(factionId).all<Record<string, unknown>>(),
          db.prepare(
            "SELECT captured_at AS capturedAt, member_count AS memberCount, members_json AS membersJson, last_attempt_at AS lastAttemptAt, last_error AS lastError FROM faction_live_member_status_cache WHERE faction_id = ?",
          ).bind(factionId).first<Record<string, unknown>>(),
        ])
        let liveStatusMembers = parseStoredFactionLiveStatusMembers(parseStoredJson(liveStatusCacheRow?.membersJson))
        let liveStatusCapturedAt = liveStatusCacheRow?.capturedAt == null ? null : String(liveStatusCacheRow.capturedAt)
        let liveStatusLastAttemptAt = liveStatusCacheRow?.lastAttemptAt == null ? null : String(liveStatusCacheRow.lastAttemptAt)
        let liveStatusLastError = liveStatusCacheRow?.lastError == null ? null : String(liveStatusCacheRow.lastError)
        let liveStatusMemberCount = Number(liveStatusCacheRow?.memberCount ?? liveStatusMembers.length)
        const liveStatusRequested = url.searchParams.get("liveStatus") === "1"
        if (liveStatusRequested && shouldRefreshFactionLiveStatus(liveStatusLastAttemptAt)) {
          const attemptedAt = new Date().toISOString()
          const retryAfter = new Date(Date.now() - FACTION_LIVE_STATUS_REFRESH_INTERVAL_MS).toISOString()
          // A conditional upsert is the per-faction lease: concurrent viewers can
          // trigger at most one Torn request and one latest-row write per 5-minute window.
          const claim = await db.prepare(
            "INSERT INTO faction_live_member_status_cache (faction_id, last_attempt_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(faction_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, updated_at = excluded.updated_at WHERE faction_live_member_status_cache.last_attempt_at IS NULL OR faction_live_member_status_cache.last_attempt_at <= ?",
          ).bind(factionId, attemptedAt, attemptedAt, retryAfter).run()
          if (Number(claim.meta?.changes ?? 0) > 0) {
            liveStatusLastAttemptAt = attemptedAt
            const apiKey = await loadOrganizationCredential(env, factionId, "torn").catch(() => null)
              ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) || null : null)
            try {
              if (!apiKey) throw new Error("A valid Torn API credential is not configured for this faction.")
              const refreshedMembers = parseFactionRosterResponse(
                await createTornApiClient(env, apiKey, "faction-live-member-status").getFactionMembersForRoster(),
              )
              if (!refreshedMembers.length) throw new Error("Torn returned an empty faction roster; the last live-status capture was preserved.")
              const capturedAt = new Date().toISOString()
              const serializedMembers = asJson(refreshedMembers)
              await db.prepare(
                "UPDATE faction_live_member_status_cache SET captured_at = ?, member_count = ?, members_json = ?, last_error = NULL, updated_at = ? WHERE faction_id = ? AND last_attempt_at = ?",
              ).bind(capturedAt, refreshedMembers.length, serializedMembers, capturedAt, factionId, attemptedAt).run()
              liveStatusMembers = refreshedMembers
              liveStatusCapturedAt = capturedAt
              liveStatusMemberCount = refreshedMembers.length
              liveStatusLastError = null
            } catch (error) {
              liveStatusLastError = error instanceof Error && error.message === "A valid Torn API credential is not configured for this faction."
                ? error.message
                : factionCollectionSafeError(error).summary
              await db.prepare(
                "UPDATE faction_live_member_status_cache SET last_error = ?, updated_at = ? WHERE faction_id = ? AND last_attempt_at = ?",
              ).bind(liveStatusLastError, new Date().toISOString(), factionId, attemptedAt).run()
            }
          }
        }
        const liveStatus = {
          freshness: getFactionLiveStatusFreshness(liveStatusCapturedAt),
          capturedAt: liveStatusCapturedAt,
          ageSeconds: getFactionLiveStatusAgeSeconds(liveStatusCapturedAt),
          lastAttemptAt: liveStatusLastAttemptAt,
          lastError: liveStatusLastError,
          memberCount: liveStatusMemberCount,
          refreshIntervalSeconds: Math.floor(FACTION_LIVE_STATUS_REFRESH_INTERVAL_MS / 1000),
        }
        const statsByUser = new Map((statRows.results ?? []).map((row) => [String(row.userId), row]))
        const gymByUser = new Map((gymRows.results ?? []).map((row) => [String(row.userId), row]))
        const candidatePrivateLiveRows = privateLiveRows.results ?? []
        const needsFactionAccess = candidatePrivateLiveRows.some(row =>
          String(row.userId) !== session.player_id && normalizePrivateDataVisibility(row.privateDataVisibility) === "faction_access",
        )
        const viewerHasFactionAccess = needsFactionAccess && await memberHasFactionApiAccess(env, session.player_id)
        const visiblePrivateLiveRows = candidatePrivateLiveRows.filter(row => {
          if (String(row.userId) === session.player_id) return true
          const visibility = normalizePrivateDataVisibility(row.privateDataVisibility)
          return visibility === "faction_members" || (visibility === "faction_access" && viewerHasFactionAccess)
        })
        const privateLiveByUser = new Map(visiblePrivateLiveRows.map((row) => [String(row.userId), row]))
        const liveStatusRows: Array<Record<string, unknown>> = liveStatusMembers.length
          ? liveStatusMembers.map((member) => ({ ...member, rosterCapturedAt: liveStatusCapturedAt ?? "" }))
          : rosterRows.results ?? []
        const members = liveStatusRows.map((roster) => {
          const userId = String(roster.userId)
          let missingMetrics: unknown = []
          const stats = statsByUser.get(userId) ?? null
          if (stats?.missingMetricsJson) {
            try { missingMetrics = JSON.parse(String(stats.missingMetricsJson)) as unknown } catch { missingMetrics = [] }
          }
          return {
            ...roster,
            name: String(roster.name ?? "Unknown member"),
            isRevivable: roster.isRevivable == null ? null : roster.isRevivable === true || Number(roster.isRevivable) === 1,
            isOnWall: roster.isOnWall == null ? null : roster.isOnWall === true || Number(roster.isOnWall) === 1,
            isInOc: roster.isInOc == null ? null : roster.isInOc === true || Number(roster.isInOc) === 1,
            hasEarlyDischarge: roster.hasEarlyDischarge == null ? null : roster.hasEarlyDischarge === true || Number(roster.hasEarlyDischarge) === 1,
            stats: stats ? { ...stats, missingMetrics } : null,
            gymEnergy: gymByUser.get(userId) ?? null,
            privateLive: (() => {
              const live = privateLiveByUser.get(userId)
              if (!live) return null
              return {
                capturedAt: String(live.privateCapturedAt ?? ""),
                bars: parseStoredJson(live.barsJson),
                cooldowns: parseStoredJson(live.cooldownsJson),
                networth: Number(live.includeNetworth) === 1 ? parseStoredJson(live.networthJson) : null,
                sourceTimestamps: parseStoredJson(live.sourceTimestampsJson),
              }
            })(),
          }
        })
        const collection = (collectionRows.results ?? []).map((row) => ({
          collectionKind: String(row.collectionKind),
          lastSuccessAt: row.lastSuccessAt == null ? null : String(row.lastSuccessAt),
          lastRunId: row.lastRunId == null ? null : String(row.lastRunId),
          lastError: row.lastError == null ? null : String(row.lastError),
          updatedAt: String(row.updatedAt ?? ""),
        }))
        return jsonResponse({
          factionId: factionId,
          generatedAt: new Date().toISOString(),
          roster: rosterHeader ?? null,
          collection,
          liveStatus,
          members,
        }, 200, origin, { "cache-control": "private, no-store" })
      } catch {
        return jsonResponse({
          error: "Faction performance or live-status storage is not initialized or is temporarily unavailable. Apply the latest faction-performance migration and verify the collection worker.",
        }, 503, origin)
      }
    }

    if (url.pathname === "/api/faction/stats" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const db = requireDb(env)
      try {
        const [snapshot, state] = await Promise.all([
          db.prepare(
            "SELECT run_id AS runId, captured_at AS capturedAt, scheduled_at AS scheduledAt, collection_status AS status, stats_json AS statsJson, missing_stat_names_json AS missingStatNamesJson, unexpected_stat_names_json AS unexpectedStatNamesJson, returned_stat_count AS returnedStatCount FROM faction_stats_snapshots WHERE faction_id = ? ORDER BY captured_at DESC, snapshot_id DESC LIMIT 1"
          ).bind(factionId).first<Record<string, unknown>>(),
          db.prepare(
            "SELECT last_success_at AS lastSuccessAt, last_run_id AS lastRunId, last_error AS lastError, updated_at AS updatedAt FROM faction_stats_collection_state WHERE faction_id = ?"
          ).bind(factionId).first<Record<string, unknown>>(),
        ])
        const stats = snapshot ? filterCurrentFactionStats(parseStoredJson(snapshot.statsJson)) : []
        const deprecatedNames = new Set<string>(DEPRECATED_FACTION_STAT_NAMES)
        const retainedStatNames = (value: unknown): string[] => Array.isArray(value)
          ? value.filter((name): name is string => typeof name === "string" && !deprecatedNames.has(name))
          : []
        return jsonResponse({
          factionId: factionId,
          generatedAt: new Date().toISOString(),
          snapshot: snapshot ? {
            runId: String(snapshot.runId),
            capturedAt: String(snapshot.capturedAt),
            scheduledAt: String(snapshot.scheduledAt),
            status: String(snapshot.status),
            returnedStatCount: stats.length,
          } : null,
          stats,
          missingStatNames: snapshot ? retainedStatNames(parseStoredJson(snapshot.missingStatNamesJson)) : [],
          unexpectedStatNames: snapshot ? retainedStatNames(parseStoredJson(snapshot.unexpectedStatNamesJson)) : [],
          collection: state ? {
            lastSuccessAt: state.lastSuccessAt == null ? null : String(state.lastSuccessAt),
            lastRunId: state.lastRunId == null ? null : String(state.lastRunId),
            lastError: state.lastError == null ? null : String(state.lastError),
            updatedAt: String(state.updatedAt ?? ""),
          } : null,
        }, 200, origin, { "cache-control": "private, max-age=30" })
      } catch {
        return jsonResponse({
          error: "Faction stats storage is not initialized or is temporarily unavailable. Apply migration 0022 and verify the faction stats collector.",
        }, 503, origin)
      }
    }
    if (url.pathname === "/api/faction/shared-company-data" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
      const rows = await db.prepare("SELECT c.player_id AS playerId, p.player_name AS directorName, c.company_id AS companyId, c.company_name AS companyName, c.company_type AS companyType, c.profile_json AS profileJson, c.employees_json AS employeesJson, c.fetched_at AS fetchedAt, f.stock_json AS stockJson, s.share_financial_data AS shareFinancialData, s.share_employee_data AS shareEmployeeData, s.share_trend_data AS shareTrendData FROM company_sharing_recipients s JOIN companies c ON c.player_id = s.owner_player_id JOIN players p ON p.player_id = c.player_id LEFT JOIN company_financials f ON f.player_id = c.player_id AND f.company_id = c.company_id WHERE s.recipient_player_id = ? AND (s.share_financial_data = 1 OR s.share_employee_data = 1) ORDER BY c.company_type, c.company_name").bind(session.player_id).all<Record<string, unknown>>()
      const shared = (rows.results ?? []).flatMap((row) => {
        try {
          const profilePayload = JSON.parse(String(row.profileJson)) as unknown
          const profile = companyProfileRoot(profilePayload)
          const companyType = isRecord(profile.type) && typeof profile.type.name === "string" ? profile.type.name : String(row.companyType ?? "Unknown")
          const rowTypeValue = isRecord(profile.type) ? profile.type.id : null
          const rowTypeId = typeof rowTypeValue === "number" ? rowTypeValue : typeof rowTypeValue === "string" && /^\d+$/.test(rowTypeValue) ? Number(rowTypeValue) : null
          const result: Record<string, unknown> = {
            playerId: String(row.playerId), directorName: String(row.directorName ?? "Faction member"),
            companyId: String(row.companyId), companyName: String(profile.name ?? row.companyName ?? `Company #${row.companyId}`),
            companyType, companyTypeId: rowTypeId, fetchedAt: String(row.fetchedAt),
            shareFinancialData: row.shareFinancialData === 1, shareEmployeeData: row.shareEmployeeData === 1, shareTrendData: row.shareTrendData === 1,
          }
          if (row.shareFinancialData === 1) {
            const adBudgetKeys = ["advertisement_budget", "advertising_budget", "advertising_budget_daily", "ad_budget", "daily_ad_budget", "advertising"]
            const findAdBudget = (value: unknown, depth: number): number | null => {
              if (!isRecord(value) || depth > 5) return null
              for (const key of adBudgetKeys) if (typeof value[key] === "number" && Number.isFinite(value[key])) return value[key] as number
              for (const child of Object.values(value)) { const found = findAdBudget(child, depth + 1); if (found !== null) return found }
              return null
            }
            const adBudget = findAdBudget(profile, 0)
            if (adBudget !== null) result.adBudget = adBudget
            if (row.stockJson) {
              const stockPayload = JSON.parse(String(row.stockJson)) as unknown
              const stockRoot = isRecord(stockPayload) && Array.isArray(stockPayload.stock) ? stockPayload.stock : Array.isArray(stockPayload) ? stockPayload : isRecord(stockPayload) && isRecord(stockPayload.stock) ? Object.values(stockPayload.stock) : []
              result.stock = stockRoot.filter(isRecord).map((item) => {
                const sharedItem: Record<string, unknown> = {}
                if (typeof item.name === "string") sharedItem.name = item.name
                for (const key of ["in_stock", "quantity", "amount"]) if (typeof item[key] === "number" && Number.isFinite(item[key])) { sharedItem.quantity = item[key]; break }
                for (const key of ["price", "sell_price", "selling_price", "price_per_unit", "cost", "unit_cost", "cost_per_unit"]) if (typeof item[key] === "number" && Number.isFinite(item[key])) { sharedItem.unitPrice = item[key]; break }
                return sharedItem
              })
            }
          }
          if (row.shareEmployeeData === 1) {
            const employeesPayload = JSON.parse(String(row.employeesJson)) as unknown
            const employeeRoot = isRecord(employeesPayload) && Array.isArray(employeesPayload.employees) ? employeesPayload.employees : Array.isArray(employeesPayload) ? employeesPayload : isRecord(employeesPayload) && isRecord(employeesPayload.employees) ? Object.values(employeesPayload.employees) : []
            result.employees = employeeRoot.filter(isRecord).map((employee) => {
              const item: Record<string, unknown> = {}
              if (typeof employee.name === "string") item.name = employee.name
              const position = isRecord(employee.position) ? employee.position.name : employee.position_name ?? employee.position
              if (typeof position === "string") item.position = position
              const stats = isRecord(employee.stats) ? employee.stats : {}
              const normalizedStats: Record<string, number> = {}
              const statFields: Array<[string, string]> = [["MAN", "manual_labor"], ["INT", "intelligence"], ["END", "endurance"]]
              for (const [shortName, sourceName] of statFields) if (typeof stats[sourceName] === "number" && Number.isFinite(stats[sourceName])) normalizedStats[shortName] = stats[sourceName] as number
              if (Object.keys(normalizedStats).length) item.stats = normalizedStats
              const effectiveness = isRecord(employee.effectiveness) ? employee.effectiveness.total : employee.effectiveness
              const totalEffectiveness = [effectiveness, employee.effectiveness_total, employee.total_effectiveness].find((value) => typeof value === "number" && Number.isFinite(value))
              if (typeof totalEffectiveness === "number") item.effectiveness = totalEffectiveness
              const wage = [employee.wage, employee.salary].find((value) => typeof value === "number" && Number.isFinite(value))
              if (typeof wage === "number") item.wage = wage
              return item
            })
          }
          return [result]
        } catch { return [] }
      })
      return jsonResponse({ companies: shared, generatedAt: new Date().toISOString(), scope: "explicitly shared with this dashboard user" }, 200, origin)
    }
    if (url.pathname === "/api/rankings" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      // Faction view is intentionally private to the signed-in dashboard user.
      // Do not scan/render every connected user's companies here.
      const rows = await requireDb(env).prepare("SELECT c.player_id, c.company_id, c.company_name, c.company_type, c.profile_json, c.fetched_at, p.player_name FROM companies c JOIN players p ON p.player_id = c.player_id WHERE c.player_id = ? ORDER BY c.fetched_at DESC").bind(session.player_id).all()
      const companies = (rows.results ?? []).flatMap((row) => {
        try {
          const profile = JSON.parse(String(row.profile_json)) as unknown
          const root = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : isRecord(profile) ? profile : {}
          const income = isRecord(root.income) ? root.income : {}
          const type = isRecord(root.type) ? root.type : {}
          const weeklyIncome = typeof income.weekly === "number" && Number.isFinite(income.weekly) ? income.weekly : null
          const dailyIncome = typeof income.daily === "number" && Number.isFinite(income.daily) ? income.daily : null
          const rating = typeof root.rating === "number" && Number.isFinite(root.rating) ? root.rating : null
          return [{ companyId: String(row.company_id), companyName: String(root.name ?? row.company_name ?? `Company #${row.company_id}`), companyType: String(type.name ?? row.company_type ?? "Unknown"), companyTypeId: type.id ?? null, starRating: rating, weeklyIncome, dailyIncome, averageDailyIncome: weeklyIncome === null ? null : weeklyIncome / 7, directorName: String(row.player_name ?? "Unknown director"), playerId: String(row.player_id), fetchedAt: String(row.fetched_at) }]
        } catch { return [] }
      }).sort((a, b) => (b.weeklyIncome ?? -1) - (a.weeklyIncome ?? -1))
      return jsonResponse({ companies, generatedAt: new Date().toISOString(), source: "Dashboard-connected Naughty Souls companies", scope: "faction", incomeDataUpdatesAt: "18:10 UTC daily", starRatingUpdatesAt: "18:10 UTC Sundays" }, 200, origin)
    }
    if (url.pathname === "/api/faction/directors" && (request.method === "GET" || request.method === "POST")) {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      try {
        if (request.method === "POST") {
          const serviceKey = await loadOrganizationCredential(env, factionId, "torn")
            ?? (factionId === NAUGHTY_SOULS_FACTION_ID ? workerServiceTornApiKey(env) : null)
          if (!serviceKey) return jsonResponse({ error: "A valid Torn API credential is not configured for this faction in Organization → API Connections." }, 503, origin)
          const synced = await syncFactionDirectorDirectory(env, serviceKey, 20, false, false, false, false, undefined, factionId)
          const weeklyCounts = await getWeeklyFactionStarCounts(env, factionId)
          const factionDb = requireDb(env)
          const starIncome = await getLatestGlobalStarIncomeBufferSnapshot(factionDb)
          const globalCompanyRanks = await getLatestGlobalCompanyRankRows(factionDb)
          return jsonResponse({ ...synced, syncing: false, ...weeklyCounts, ...starIncome, globalCompanyRanks, generatedAt: new Date().toISOString(), source: "Live Torn API directory refresh" }, 200, origin)
        }
        const factionDb = requireDb(env)
        const rows = await factionDb.prepare("SELECT player_id AS playerId, player_name AS directorName, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, company_rating AS starRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, updated_at AS fetchedAt FROM faction_member_cache WHERE faction_id = ? AND is_director = 1 ORDER BY company_type ASC, weekly_income DESC").bind(factionId).all<Record<string, unknown>>()
        let directors = rows.results ?? []
        let directorySource = "Daily cached Torn API snapshots"
        const latest = await factionDb.prepare("SELECT reporting_day AS reportingDay, MAX(source_fetched_at) AS sourceFetchedAt, COUNT(*) AS snapshotCount FROM faction_company_rank_snapshots WHERE faction_id = ? AND reporting_day = (SELECT MAX(reporting_day) FROM faction_company_rank_snapshots WHERE faction_id = ?) GROUP BY reporting_day").bind(factionId, factionId).first<{ reportingDay: string | null; sourceFetchedAt: string | null; snapshotCount: number }>()
        const newestCheck = await factionDb.prepare("SELECT MAX(checked_at) AS checkedAt FROM faction_member_cache WHERE faction_id = ? AND is_director = 1").bind(factionId).first<{ checkedAt: string | null }>()
        const snapshotAt = latest?.sourceFetchedAt ? Date.parse(latest.sourceFetchedAt) : 0
        const directoryAt = newestCheck?.checkedAt ? Date.parse(newestCheck.checkedAt) : 0
        const usePersisted = Boolean(latest?.reportingDay) && (!directors.length || !Number.isFinite(directoryAt) || directoryAt < snapshotAt || directors.length < Number(latest?.snapshotCount ?? 0))
        if (latest?.reportingDay && usePersisted) {
          const fallback = await factionDb.prepare("SELECT player_id AS playerId, director_name AS directorName, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, star_rating AS starRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, source_fetched_at AS fetchedAt, member_checked_at AS memberCheckedAt, faction_rank AS factionRank, type_rank AS typeRank FROM faction_company_rank_snapshots WHERE faction_id = ? AND reporting_day = ? ORDER BY faction_rank ASC").bind(factionId, latest.reportingDay).all<Record<string, unknown>>()
          directors = fallback.results ?? []
          directorySource = "Persisted daily faction-ranking snapshot fallback"
        }
        const weeklyCounts = await getWeeklyFactionStarCounts(env, factionId)
        const starIncome = await getLatestGlobalStarIncomeBufferSnapshot(factionDb)
        const globalCompanyRanks = await getLatestGlobalCompanyRankRows(factionDb)
        const generatedAt = directors.map((director) => String(director.fetchedAt ?? "")).filter(Boolean).sort().at(-1) || weeklyCounts.weeklyStarCountsCapturedAt || ""
        return jsonResponse({ directors, processed: 0, pending: 0, syncing: false, ...weeklyCounts, ...starIncome, globalCompanyRanks, generatedAt, source: directorySource }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }
    if (url.pathname === "/api/faction/compare" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const factionId = String(session.faction_id ?? "")
      if (!await isActiveOrganizationFaction(env, factionId)) return jsonResponse({ error: "This faction does not have an active organization workspace." }, 403, origin)
      const playerId = positiveId(url.searchParams.get("playerId"))
      if (!playerId) return jsonResponse({ error: "Select a valid faction director to compare." }, 400, origin)
      const db = requireDb(env)
      const director = await db.prepare("SELECT player_id AS playerId, player_name AS directorName, company_id AS companyId, company_name AS companyName, company_type AS companyType, company_type_id AS companyTypeId, company_rating AS starRating, daily_income AS dailyIncome, weekly_income AS weeklyIncome, updated_at AS fetchedAt FROM faction_member_cache WHERE player_id = ? AND faction_id = ? AND is_director = 1").bind(playerId, factionId).first<Record<string, unknown>>()
      if (!director) return jsonResponse({ error: "That faction member has not been confirmed as a company director yet. Refresh the faction directory and try again." }, 404, origin)
      await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
      let mayShareStock = playerId === session.player_id
      let mayShareTrends = playerId === session.player_id
      if (!mayShareStock || !mayShareTrends) {
        const sharing = await db.prepare("SELECT share_financial_data AS shareFinancialData, share_trend_data AS shareTrendData FROM company_sharing_recipients WHERE owner_player_id = ? AND recipient_player_id = ?").bind(playerId, session.player_id).first<{ shareFinancialData: number; shareTrendData: number }>()
        mayShareStock = sharing?.shareFinancialData === 1
        mayShareTrends = sharing?.shareTrendData === 1
      }
      const snapshots = await db.prepare("SELECT snapshot_day AS day, profile_json AS profileJson, stock_json AS stockJson, fetched_at AS fetchedAt FROM faction_director_snapshots WHERE player_id = ? AND company_id = ? AND faction_id = ? ORDER BY snapshot_day ASC LIMIT 120").bind(playerId, String(director.companyId), factionId).all<{ day: string; profileJson: string; stockJson: string | null; fetchedAt: string }>()
      const history = (snapshots.results ?? []).map((row) => {
        let root: Record<string, unknown> = {}
        let stock: unknown = null
        try { root = companyProfileRoot(JSON.parse(row.profileJson)) } catch { /* Ignore a corrupt historical snapshot. */ }
        try { stock = mayShareStock && row.stockJson ? JSON.parse(row.stockJson) : null } catch { /* Stock history is optional. */ }
        const income = isRecord(root.income) ? root.income : {}
        const profit = isRecord(root.profit) ? root.profit : {}
        const dailyProfit = [profit.daily, root.daily_profit, root.dailyProfit, root.profit_daily].find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined
        const stockRows = Array.isArray(stock) ? stock : isRecord(stock) && Array.isArray(stock.stock) ? stock.stock : []
        const stockQuantity = stockRows.reduce((sum, item) => { if (!isRecord(item)) return sum; const quantity = [item.in_stock, item.quantity, item.amount].find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined; return sum + (quantity ?? 0) }, 0)
        return { day: row.day, dailyIncome: typeof income.daily === "number" ? income.daily : null, weeklyIncome: typeof income.weekly === "number" ? income.weekly : null, dailyProfit: mayShareTrends ? dailyProfit ?? null : null, stockQuantity: stock === null ? null : stockQuantity, stock }
      })
      return jsonResponse({ director, history, stockHistoryAvailable: mayShareStock && history.some((row) => row.stock !== null), generatedAt: new Date().toISOString() }, 200, origin)
    }
    if (url.pathname === "/api/me/data-backup" && (request.method === "GET" || request.method === "POST")) {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      if (request.method === "POST" && !await readAdminBoolean(env, "historyImportEnabled", true)) return jsonResponse({ error: "History imports are disabled by the dashboard administrator." }, 409, origin)
      const db = requireDb(env)
      await db.prepare("CREATE TABLE IF NOT EXISTS user_page_data (player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, page_key TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (player_id, page_key))").run()
      await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
      const parseStored = (value: unknown): unknown => { try { return JSON.parse(String(value)) as unknown } catch { return null } }
      const allowedPages = new Set(["company", "employees", "charts", "rankings", "references", "settings", "dashboard-layout", "training-calibration"])
      const upsertPageData = async (pageKey: string, value: unknown) => {
        const now = new Date().toISOString()
        await db.prepare("INSERT INTO user_page_data (player_id, page_key, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, page_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at").bind(session.player_id, pageKey, asJson(value), now).run()
      }
      const restoreCompanies = async (value: unknown) => {
        if (!Array.isArray(value)) return
        for (const item of value.slice(0, 100)) {
          if (!isRecord(item)) continue
          const companyId = positiveId(item.companyId ?? item.company_id)
          if (!companyId) continue
          const existing = await db.prepare("SELECT company_name AS companyName, company_type AS companyType, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM companies WHERE player_id = ? AND company_id = ?").bind(session.player_id, companyId).first<Record<string, unknown>>()
          const profile = item.profile !== undefined ? item.profile : existing ? parseStored(existing.profileJson) : null
          const employees = item.employees !== undefined ? item.employees : existing ? parseStored(existing.employeesJson) : []
          if (profile === null) continue
          const profileRoot = companyProfileRoot(profile)
          const companyName = typeof item.companyName === "string" ? item.companyName : typeof profileRoot.name === "string" ? profileRoot.name : String(existing?.companyName ?? `Company #${companyId}`)
          const companyType = typeof item.companyType === "string" ? item.companyType : isRecord(profileRoot.type) && typeof profileRoot.type.name === "string" ? profileRoot.type.name : existing?.companyType == null ? null : String(existing.companyType)
          const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : String(existing?.fetchedAt ?? new Date().toISOString())
          await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at").bind(session.player_id, companyId, companyName, companyType, asJson(profile), asJson(employees), fetchedAt).run()
        }
      }
      const restoreFinancials = async (value: unknown) => {
        if (!Array.isArray(value)) return
        for (const item of value.slice(0, 100)) {
          if (!isRecord(item)) continue
          const companyId = positiveId(item.companyId ?? item.company_id)
          if (!companyId || item.stock === undefined) continue
          const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
          await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at").bind(session.player_id, companyId, asJson(item.stock), fetchedAt).run()
        }
      }
      const restoreSharing = async (value: unknown) => {
        if (!Array.isArray(value)) return
        await db.prepare("CREATE TABLE IF NOT EXISTS company_sharing_recipients (owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, recipient_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE, share_financial_data INTEGER NOT NULL DEFAULT 0 CHECK (share_financial_data IN (0, 1)), share_employee_data INTEGER NOT NULL DEFAULT 0 CHECK (share_employee_data IN (0, 1)), share_trend_data INTEGER NOT NULL DEFAULT 0 CHECK (share_trend_data IN (0, 1)), updated_at TEXT NOT NULL, PRIMARY KEY (owner_player_id, recipient_player_id), CHECK (owner_player_id != recipient_player_id))").run()
        for (const item of value.slice(0, 1000)) {
          if (!isRecord(item)) continue
          const recipientId = positiveId(item.recipientId ?? item.recipient_id ?? item.playerId)
          if (!recipientId || recipientId === session.player_id) continue
          const target = await db.prepare("SELECT player_id FROM players WHERE player_id = ?").bind(recipientId).first<{ player_id: string }>()
          if (!target) continue
          await db.prepare("INSERT INTO company_sharing_recipients (owner_player_id, recipient_player_id, share_financial_data, share_employee_data, share_trend_data, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_player_id, recipient_player_id) DO UPDATE SET share_financial_data = excluded.share_financial_data, share_employee_data = excluded.share_employee_data, share_trend_data = excluded.share_trend_data, updated_at = excluded.updated_at").bind(session.player_id, recipientId, Number(item.shareFinancialData === true || item.share_financial_data === 1), Number(item.shareEmployeeData === true || item.share_employee_data === 1), Number(item.shareTrendData === true || item.share_trend_data === 1), new Date().toISOString()).run()
        }
      }
      if (request.method === "GET") {
        const [companyRows, financialRows, snapshotRows, directorSnapshotRows, pageRows, sharingRows] = await Promise.all([
          db.prepare("SELECT company_id AS companyId, company_name AS companyName, company_type AS companyType, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM companies WHERE player_id = ? ORDER BY fetched_at DESC").bind(session.player_id).all<Record<string, unknown>>(),
          db.prepare("SELECT company_id AS companyId, stock_json AS stockJson, fetched_at AS fetchedAt FROM company_financials WHERE player_id = ? ORDER BY fetched_at DESC").bind(session.player_id).all<Record<string, unknown>>(),
          db.prepare("SELECT company_id AS companyId, profile_json AS profileJson, employees_json AS employeesJson, fetched_at AS fetchedAt FROM company_snapshots WHERE player_id = ? ORDER BY fetched_at ASC").bind(session.player_id).all<Record<string, unknown>>(),
          db.prepare("SELECT company_id AS companyId, snapshot_day AS snapshotDay, profile_json AS profileJson, stock_json AS stockJson, fetched_at AS fetchedAt FROM faction_director_snapshots WHERE player_id = ? ORDER BY snapshot_day ASC").bind(session.player_id).all<Record<string, unknown>>(),
          db.prepare("SELECT page_key AS pageKey, data_json AS dataJson, updated_at AS updatedAt FROM user_page_data WHERE player_id = ?").bind(session.player_id).all<Record<string, unknown>>(),
          db.prepare("SELECT recipient_player_id AS recipientId, share_financial_data AS shareFinancialData, share_employee_data AS shareEmployeeData, share_trend_data AS shareTrendData, updated_at AS updatedAt FROM company_sharing_recipients WHERE owner_player_id = ? ORDER BY recipient_player_id").bind(session.player_id).all<Record<string, unknown>>(),
        ])
        const companies = (companyRows.results ?? []).map((row) => ({ companyId: String(row.companyId), companyName: row.companyName == null ? null : String(row.companyName), companyType: row.companyType == null ? null : String(row.companyType), profile: parseStored(row.profileJson), employees: parseStored(row.employeesJson), fetchedAt: String(row.fetchedAt ?? "") }))
        const financials = (financialRows.results ?? []).map((row) => ({ companyId: String(row.companyId), stock: parseStored(row.stockJson), fetchedAt: String(row.fetchedAt ?? "") }))
        const companySnapshots = (snapshotRows.results ?? []).map((row) => ({ companyId: String(row.companyId), profile: parseStored(row.profileJson), employees: parseStored(row.employeesJson), fetchedAt: String(row.fetchedAt ?? "") }))
        const directorSnapshots = (directorSnapshotRows.results ?? []).map((row) => ({ playerId: session.player_id, companyId: String(row.companyId), snapshotDay: String(row.snapshotDay), profile: parseStored(row.profileJson), stock: parseStored(row.stockJson), fetchedAt: String(row.fetchedAt ?? "") }))
        const pageData = (pageRows.results ?? []).map((row) => ({ pageKey: String(row.pageKey), data: parseStored(row.dataJson), updatedAt: String(row.updatedAt ?? "") }))
        const sharingPreferences = (sharingRows.results ?? []).map((row) => ({ recipientId: String(row.recipientId), shareFinancialData: row.shareFinancialData === 1, shareEmployeeData: row.shareEmployeeData === 1, shareTrendData: row.shareTrendData === 1, updatedAt: String(row.updatedAt ?? "") }))
        const charts = pageData.find((row) => row.pageKey === "charts")?.data ?? null
        const rankings = pageData.find((row) => row.pageKey === "rankings")?.data ?? {}
        const references = pageData.find((row) => row.pageKey === "references")?.data ?? {}
        const dashboardLayout = pageData.find((row) => row.pageKey === "dashboard-layout")?.data ?? {}
        const trainingCalibration = pageData.find((row) => row.pageKey === "training-calibration")?.data ?? { version: 1, samples: {} }
        const settings = pageData.find((row) => row.pageKey === "settings")?.data ?? {}
        const backup = {
          format: "naughty-company-dashboard-backup", version: 1, exportedAt: new Date().toISOString(), player: { id: session.player_id, name: session.player_name },
          pages: {
            company: { companies, financials }, employees: { companies }, charts: { history: charts, companySnapshots, directorSnapshots },
            rankings, references, "dashboard-layout": dashboardLayout, "training-calibration": trainingCalibration, settings: { sharingPreferences, preferences: settings },
          },
          storage: { companies, financials, companySnapshots, directorSnapshots, pageData, sharingPreferences },
          excluded: ["Torn API keys and session tokens are intentionally never exported."],
        }
        return jsonResponse(backup, 200, origin, { "cache-control": "no-store" })
      }
      const rawBody = await request.text()
      if (rawBody.length > 10_000_000) return jsonResponse({ error: "The JSON backup is too large. Keep imports under 10 MB." }, 413, origin)
      let parsed: unknown
      try { parsed = JSON.parse(rawBody) as unknown } catch { return jsonResponse({ error: "Upload a valid JSON file." }, 400, origin) }
      if (!isRecord(parsed)) return jsonResponse({ error: "The JSON backup must contain an object at its root." }, 400, origin)
      const master = parsed.format === "naughty-company-dashboard-backup" && parsed.version === 1
      const pageKey = master ? "master" : typeof parsed.pageKey === "string" ? parsed.pageKey : typeof parsed.page === "string" ? parsed.page : "charts"
      if (!master && pageKey !== "master" && !allowedPages.has(pageKey)) return jsonResponse({ error: "Unknown dashboard page in this JSON backup." }, 400, origin)
      if (master) {
        const owner = isRecord(parsed.player) ? String(parsed.player.id ?? "") : ""
        if (!owner || owner !== session.player_id) return jsonResponse({ error: "This master backup belongs to a different dashboard account or has no account owner. Sign in to the matching account before restoring it." }, 403, origin)
        const storage = isRecord(parsed.storage) ? parsed.storage : {}
        const pages = isRecord(parsed.pages) ? parsed.pages : {}
        const chartPage = isRecord(pages.charts) ? pages.charts : {}
        const chartHistory = chartPage.history
        const storedPageData = Array.isArray(storage.pageData) ? storage.pageData : []
        const calibrationPageEntry = storedPageData.find((item) => isRecord(item) && item.pageKey === "training-calibration")
        const calibrationBackupValue = pages["training-calibration"] !== undefined
          ? pages["training-calibration"]
          : isRecord(calibrationPageEntry) ? calibrationPageEntry.data : undefined
        const validatedCalibrationBackup = calibrationBackupValue === undefined
          ? null
          : validateTrainingCalibrationProfile(calibrationBackupValue)
        if (validatedCalibrationBackup && !validatedCalibrationBackup.profile) {
          return jsonResponse({ error: "The Training Calculator calibration in this backup is invalid: " + (validatedCalibrationBackup.error || "invalid profile") }, 400, origin)
        }
        await restoreCompanies(storage.companies)
        await restoreFinancials(storage.financials)
        if (Array.isArray(storage.companySnapshots)) {
          for (const item of storage.companySnapshots.slice(0, 10000)) {
            if (!isRecord(item)) continue
            const companyId = positiveId(item.companyId)
            if (!companyId || item.profile === undefined) continue
            const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
            const exists = await db.prepare("SELECT snapshot_id FROM company_snapshots WHERE player_id = ? AND company_id = ? AND fetched_at = ? LIMIT 1").bind(session.player_id, companyId, fetchedAt).first<{ snapshot_id: number }>()
            if (!exists) await db.prepare("INSERT INTO company_snapshots (player_id, company_id, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?)").bind(session.player_id, companyId, asJson(item.profile), asJson(item.employees ?? []), fetchedAt).run()
          }
        }
        if (Array.isArray(storage.directorSnapshots)) {
          for (const item of storage.directorSnapshots.slice(0, 10000)) {
            if (!isRecord(item) || (item.playerId != null && String(item.playerId) !== session.player_id)) continue
            const companyId = positiveId(item.companyId)
            const day = typeof item.snapshotDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.snapshotDay) ? item.snapshotDay : null
            if (!companyId || !day || item.profile === undefined) continue
            const fetchedAt = typeof item.fetchedAt === "string" && !Number.isNaN(Date.parse(item.fetchedAt)) ? item.fetchedAt : new Date().toISOString()
            await db.prepare("INSERT OR IGNORE INTO faction_director_snapshots (player_id, company_id, snapshot_day, profile_json, stock_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?)").bind(session.player_id, companyId, day, asJson(item.profile), item.stock === undefined ? null : asJson(item.stock), fetchedAt).run()
          }
        }
        for (const item of storedPageData.slice(0, 20)) {
          if (!isRecord(item) || typeof item.pageKey !== "string" || !allowedPages.has(item.pageKey) || item.pageKey === "training-calibration") continue
          await upsertPageData(item.pageKey, item.data)
        }
        for (const key of ["rankings", "references", "settings", "dashboard-layout"] as const) if (pages[key] !== undefined) await upsertPageData(key, pages[key])
        if (validatedCalibrationBackup?.profile) await upsertPageData("training-calibration", validatedCalibrationBackup.profile)
        if (chartHistory !== undefined && chartHistory !== null) await upsertPageData("charts", chartHistory)
        const settingsPage = isRecord(pages.settings) ? pages.settings : {}
        await restoreSharing(storage.sharingPreferences ?? settingsPage.sharingPreferences)
        await restoreSharing(settingsPage.sharingPreferences)
        return jsonResponse({ imported: true, scope: "master", companies: Array.isArray(storage.companies) ? storage.companies.length : 0, message: "Your personal dashboard records were restored. API keys and sessions were left untouched." }, 200, origin)
      }
      const data = isRecord(parsed.data) ? parsed.data : parsed
      if (pageKey === "charts") {
        const companies = isRecord(data) && Array.isArray(data.companies) ? data.companies : null
        if (!companies || !companies.every((company) => isRecord(company) && (typeof company.companyId === "string" || typeof company.companyId === "number") && Array.isArray(company.history))) return jsonResponse({ error: "Chart imports must use the earlier history JSON format with a companies array and a history array for each company." }, 400, origin)
        await upsertPageData("charts", data)
      } else if (pageKey === "company" || pageKey === "employees") {
        if (!isRecord(data) || !Array.isArray(data.companies)) return jsonResponse({ error: "This page import must be a dashboard page JSON export containing a companies array." }, 400, origin)
        await restoreCompanies(data.companies)
        if (pageKey === "company") await restoreFinancials(data.financials)
      } else if (pageKey === "settings") {
        if (!isRecord(data)) return jsonResponse({ error: "Settings import must be a JSON object." }, 400, origin)
        if (Array.isArray(data.sharingPreferences)) await restoreSharing(data.sharingPreferences)
        await upsertPageData("settings", data)
      } else if (pageKey === "training-calibration") {
        const validated = validateTrainingCalibrationProfile(data)
        if (!validated.profile) return jsonResponse({ error: "The Training Calculator calibration import is invalid: " + (validated.error || "invalid profile") }, 400, origin)
        await upsertPageData("training-calibration", validated.profile)
      } else {
        await upsertPageData(pageKey, data)
      }
      return jsonResponse({ imported: true, page: pageKey, message: `Imported ${pageKey} JSON data.` }, 200, origin)
    }
    if (url.pathname === "/api/me/companies" && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const db = requireDb(env)
      const rows = await db.prepare("SELECT company_id, company_name, company_type, fetched_at FROM companies WHERE player_id = ? ORDER BY fetched_at DESC").bind(session.player_id).all<Record<string, unknown>>()
      const keys = await db.prepare("SELECT company_id, company_name, company_type, last_four, updated_at FROM company_api_keys WHERE player_id = ? ORDER BY updated_at DESC").bind(session.player_id).all<Record<string, unknown>>()
      const companyKeyRows = keys.results ?? []
      // The saved-company list is also used by members who have already
      // disconnected every company-specific key. In that case there is no
      // comparison to make, so do not decrypt the primary portal key merely
      // to render the records already persisted for this member.
      const portalKey = companyKeyRows.length ? await savedKey(env, session.player_id) : null
      const merged = new Map<string, Record<string, unknown>>()
      for (const row of rows.results ?? []) merged.set(String(row.company_id), row)
      for (const row of companyKeyRows) {
        const id = String(row.company_id)
        const current = merged.get(id)
        const companyKey = await savedCompanyApiKey(env, session.player_id, id)
        const usesPortalKey = Boolean(portalKey && companyKey === portalKey)
        merged.set(id, {
          company_id: id,
          company_name: current?.company_name ?? row.company_name,
          company_type: current?.company_type ?? row.company_type,
          fetched_at: current?.fetched_at ?? row.updated_at,
          has_api_key: true,
          key_last_four: row.last_four,
          key_updated_at: row.updated_at,
          uses_portal_key: usesPortalKey,
          can_remove_key: !usesPortalKey,
        })
      }
      return jsonResponse({ companies: Array.from(merged.values()).sort((a, b) => String(b.fetched_at ?? "").localeCompare(String(a.fetched_at ?? ""))) }, 200, origin)
    }
    const savedMatch = url.pathname.match(/^\/api\/me\/companies\/(\d+)$/)
    if (savedMatch && request.method === "GET") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      const id = Number(savedMatch[1])
      if (!Number.isSafeInteger(id) || id <= 0) return jsonResponse({ error: "Invalid company ID." }, 400, origin)
      const row = await requireDb(env).prepare("SELECT company_id, company_name, company_type, profile_json, employees_json, fetched_at FROM companies WHERE player_id = ? AND company_id = ?").bind(session.player_id, String(id)).first<Record<string, unknown>>()
      if (!row) return jsonResponse({ error: "No saved data for this company yet. Refresh it from the saved company key first." }, 404, origin)
      const financials = await requireDb(env).prepare("SELECT stock_json FROM company_financials WHERE player_id = ? AND company_id = ?").bind(session.player_id, String(id)).first<{ stock_json: string }>()
      const snapshots = await requireDb(env).prepare("SELECT profile_json, fetched_at FROM company_snapshots WHERE player_id = ? AND company_id = ? AND fetched_at >= ? ORDER BY fetched_at ASC").bind(session.player_id, String(id), new Date(Date.now() - 40 * DAY * 1000).toISOString()).all<{ profile_json: string; fetched_at: string }>()
      const incomeHistory = (snapshots.results ?? []).map((snapshot) => {
        const saved = JSON.parse(snapshot.profile_json) as Record<string, unknown>
        const profile = isRecord(saved.company) ? saved.company : isRecord(saved.profile) ? saved.profile : saved
        const income = isRecord(profile.income) ? profile.income : {}
        return { fetchedAt: snapshot.fetched_at, dailyIncome: typeof income.daily === "number" && Number.isFinite(income.daily) ? income.daily : null }
      }).filter((snapshot) => snapshot.dailyIncome !== null)
      return jsonResponse({ companyId: row.company_id, companyName: row.company_name, companyType: row.company_type, profile: JSON.parse(String(row.profile_json)), employees: JSON.parse(String(row.employees_json)), stock: financials ? JSON.parse(financials.stock_json) : null, incomeHistory, fetchedAt: row.fetched_at }, 200, origin)
    }
    if (url.pathname === "/api/company/refresh" && request.method === "POST") {
      const session = await authenticate(request, env)
      if (!session) return jsonResponse({ error: "Session expired. Sign in again with your Torn API key." }, 401, origin)
      if (!await readAdminBoolean(env, "manualRefreshEnabled", true)) return jsonResponse({ error: "Manual refreshes are disabled by the dashboard administrator." }, 409, origin)
      try {
        const refreshBody: unknown = await request.json().catch(() => null)
        const requestedId = isRecord(refreshBody) && (typeof refreshBody.companyId === "string" || typeof refreshBody.companyId === "number") ? String(refreshBody.companyId) : ""
        const companySpecificKey = requestedId
          ? await savedCompanyApiKey(env, session.player_id, requestedId)
          : null
        const apiKey = companySpecificKey || await savedKey(env, session.player_id)
        if (!apiKey) return jsonResponse({ error: requestedId ? "No portal or secondary company key is available for this company. Add a company-specific key in Account Settings." : "Your saved portal API key is missing. Sign in again with your own Torn key." }, 409, origin)
        const client = createTornApiClient(env, apiKey, "authenticated-company-refresh", session.player_id)
        const { profile, employees, stock } = await client.getCompanySelections()
        const companyId = companyIdFromPayload(profile)
        if (!companyId) return jsonResponse({ error: "Torn did not return a valid company ID for this API key's company profile." }, 502, origin)
        if (requestedId && String(companyId) !== requestedId) return jsonResponse({ error: "The saved key returned a different company ID than expected. No company data was changed." }, 409, origin)
        const profileObj = isRecord(profile) && isRecord(profile.company) ? profile.company : isRecord(profile) && isRecord(profile.profile) ? profile.profile : {}
        const companyName = typeof profileObj.name === "string" ? profileObj.name : `Company #${companyId}`
        const type = profileObj.type
        const companyType = isRecord(type) && typeof type.name === "string" ? type.name : null
        const now = new Date().toISOString()
        const db = requireDb(env)
        await db.prepare("INSERT INTO companies (player_id, company_id, company_name, company_type, profile_json, employees_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET company_name = excluded.company_name, company_type = excluded.company_type, profile_json = excluded.profile_json, employees_json = excluded.employees_json, fetched_at = excluded.fetched_at").bind(session.player_id, String(companyId), companyName, companyType, asJson(profile), asJson(employees), now).run()
        // On-demand refreshes update live caches only; immutable history is captured by approved snapshot paths.
        await db.prepare("INSERT INTO company_financials (player_id, company_id, stock_json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id, company_id) DO UPDATE SET stock_json = excluded.stock_json, fetched_at = excluded.fetched_at").bind(session.player_id, String(companyId), asJson(stock), now).run()
        await saveCompanyApiKey(env, session.player_id, companyId, apiKey, profile)
        return jsonResponse({ companyId, companyName, companyType, profile, employees, stock, fetchedAt: now }, 200, origin)
      } catch (error) { return tornError(error, origin) }
    }
    // Compatibility routes use the same key-scoped endpoints; path IDs are ignored intentionally.
    const legacyRoute = url.pathname.match(/^\/api\/company\/(?:\d+\/)?(profile|employees|stock)$/)
    if (legacyRoute && request.method === "GET") {
      const apiKey = request.headers.get("Authorization")?.match(/^ApiKey\s+(.+)$/i)?.[1]?.trim() ?? ""
      if (!apiKey) return jsonResponse({ error: "A Torn API key is required." }, 401, origin)
      try {
        const client = createTornApiClient(env, apiKey, "legacy-company-read")
        const data = legacyRoute[1] === "profile" ? await client.getCompanyProfile() : legacyRoute[1] === "employees" ? await client.getCompanyEmployees() : await client.getCompanyStock()
        return jsonResponse(data, 200, origin, { "cache-control": "private, no-store" })
      } catch (error) { return tornError(error, origin) }
    }
    return jsonResponse({ error: "Route not found." }, 404, origin)
    } finally {
      meter.finish({
        eventType: "fetch",
        requestId,
        method: request.method,
        route,
        durationMs: Math.max(0, Date.now() - requestStartedAt),
      })
    }
  },
}

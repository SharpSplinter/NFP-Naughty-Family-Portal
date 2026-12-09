export type TornStatsApiClientOptions = {
  apiKey: string
  baseUrl?: string
  fetcher?: typeof fetch
  timeoutMs?: number
}

export class TornStatsApiClientError extends Error {
  readonly status: number
  readonly retryAfter?: string
  readonly retryable: boolean

  constructor(message: string, options: { status: number; retryAfter?: string; retryable?: boolean }) {
    super(message)
    this.name = "TornStatsApiClientError"
    this.status = options.status
    this.retryAfter = options.retryAfter
    this.retryable = options.retryable ?? (options.status === 429 || options.status >= 500)
  }
}

export { TornStatsApiClientError as TornStatsApiError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export type TornStatsPersonalStat = {
  label: string
  amount: number
  difference: number | null
  source?: "faction" | "compare" | "torn-api"
  timestampSeconds?: number | null
}

export type TornStatsFactionMemberPersonalData = {
  userId: string
  memberName: string | null
  personalStats: TornStatsPersonalStat[]
  personalStatsTimestampSeconds: number | null
}

export type TornStatsUserData = {
  userId: string
  memberName: string | null
  battleStats: {
    strength: number
    defense: number
    speed: number
    dexterity: number
    total: number
  } | null
  spyType: string | null
  spyDifference: string | null
  spyTimestampSeconds: number | null
  spyAgeSeconds: number | null
  personalStats: TornStatsPersonalStat[]
  personalStatsTimestampSeconds: number | null
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function signedNumeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function timestampSeconds(value: unknown): number | null {
  if (typeof value === "string" && /^\d{9,12}$/.test(value.trim())) value = Number(value)
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null
}

function relativeAgeSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null
  const normalized = value.trim().toLowerCase()
  if (!normalized) return null
  if (/^(just now|moments ago|less than a minute ago)$/.test(normalized)) return 0
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s*ago/)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = match[2]
  const multiplier = unit.startsWith("sec") ? 1
    : unit.startsWith("min") ? 60
      : unit.startsWith("hour") || unit.startsWith("hr") ? 3600
        : unit.startsWith("day") ? 86400
          : unit.startsWith("week") ? 604800
            : unit.startsWith("month") ? 2592000
              : unit.startsWith("year") ? 31536000
                : null
  return multiplier === null ? null : Math.round(amount * multiplier)
}

function parsePersonalStats(value: unknown, source?: "faction" | "compare" | "torn-api", timestamp?: number | null): TornStatsPersonalStat[] {
  if (!isRecord(value)) return []
  const output: TornStatsPersonalStat[] = []
  for (const [label, raw] of Object.entries(value)) {
    if (!label.trim() || label.length > 100 || label.toLowerCase() === "timestamp") continue
    let amount: number | null = null
    let difference: number | null = null
    if (typeof raw === "number" || typeof raw === "string") {
      amount = numeric(raw)
    } else if (isRecord(raw)) {
      amount = numeric(raw.amount ?? raw.value)
      difference = signedNumeric(raw.difference)
    }
    if (amount === null) continue
    output.push({ label: label.trim(), amount, difference, ...(source ? { source } : {}), ...(timestamp === undefined ? {} : { timestampSeconds: timestamp }) })
  }
  return output.sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Parses the documented TornStats /spy/user response. The compare.data object
 * contains the member's available personal-stat amounts alongside spy data.
 * Preserve every numeric personal-stat field, not just the labels currently
 * used by the leaderboard, so future categories can reuse already-collected
 * snapshots without another API call.
 */
export function parseTornStatsUserResponse(payload: unknown, userId: string): TornStatsUserData | null {
  if (!/^[1-9]\d*$/.test(userId) || !isRecord(payload)) return null
  if (payload.status === false) return null

  const compare = isRecord(payload.compare) ? payload.compare : null
  const spy = compare && isRecord(compare.spy)
    ? compare.spy
    : isRecord(payload.spy) ? payload.spy : null
  const personalStatsTimestampSeconds = timestampSeconds(compare?.timestamp ?? payload.personalstats_timestamp)
  const personalStats = parsePersonalStats(compare?.data ?? payload.personalstats, "compare", personalStatsTimestampSeconds)

  let battleStats: TornStatsUserData["battleStats"] = null
  if (spy && spy.status !== false) {
    const strength = numeric(spy.strength)
    const defense = numeric(spy.defense)
    const speed = numeric(spy.speed)
    const dexterity = numeric(spy.dexterity)
    if (strength !== null && defense !== null && speed !== null && dexterity !== null) {
      battleStats = {
        strength,
        defense,
        speed,
        dexterity,
        total: numeric(spy.total) ?? strength + defense + speed + dexterity,
      }
    }
  }

  return {
    userId,
    memberName: typeof payload.name === "string"
      ? payload.name
      : typeof payload.player_name === "string" ? payload.player_name : null,
    battleStats,
    spyType: typeof spy?.type === "string" && spy.type.trim() ? spy.type.trim() : null,
    spyDifference: typeof spy?.difference === "string" ? spy.difference : null,
    spyTimestampSeconds: timestampSeconds(spy?.timestamp),
    spyAgeSeconds: relativeAgeSeconds(spy?.difference),
    personalStats,
    personalStatsTimestampSeconds,
  }
}

/**
 * The faction-spy endpoint supplies a fixed default personal-stat set for every
 * member. Its freshness timestamp is inside each member's personalstats object,
 * not at the top level of the response.
 */
export function parseTornStatsFactionSpyResponse(
  payload: unknown,
  factionId: string,
): Map<string, TornStatsFactionMemberPersonalData> {
  if (!/^[1-9]\d*$/.test(factionId) || !isRecord(payload)) return new Map()
  const faction = isRecord(payload.faction) ? payload.faction : payload
  const members = isRecord(faction.members) ? faction.members : null
  if (!members) return new Map()
  const result = new Map<string, TornStatsFactionMemberPersonalData>()
  for (const [key, raw] of Object.entries(members)) {
    if (!isRecord(raw)) continue
    const userId = String(raw.id ?? key)
    if (!/^[1-9]\d*$/.test(userId)) continue
    const personalstats = isRecord(raw.personalstats) ? raw.personalstats : null
    if (!personalstats) continue
    const personalStatsTimestampSeconds = timestampSeconds(personalstats.timestamp)
    const personalStats = parsePersonalStats(personalstats, "faction", personalStatsTimestampSeconds)
    result.set(userId, {
      userId,
      memberName: typeof raw.name === "string" ? raw.name : null,
      personalStats,
      personalStatsTimestampSeconds,
    })
  }
  return result
}

export class TornStatsApiClient {
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number

  constructor(options: TornStatsApiClientOptions) {
    const apiKey = options.apiKey.trim()
    if (!apiKey) throw new TornStatsApiClientError("A TornStats API key is required.", { status: 401, retryable: false })
    this.apiKey = apiKey
    this.baseUrl = (options.baseUrl ?? "https://www.tornstats.com/api/v2").replace(/\/$/, "")
    this.fetcher = options.fetcher ?? fetch.bind(globalThis)
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  async getFactionSpies(factionId: string | number): Promise<Record<string, unknown>> {
    if (!/^[1-9]\d*$/.test(String(factionId))) {
      throw new TornStatsApiClientError("Faction ID must be a positive integer.", { status: 400, retryable: false })
    }
    return this.request("/spy/faction/" + factionId)
  }

  async getFactionSpy(factionId: string | number): Promise<Record<string, unknown>> {
    return this.getFactionSpies(factionId)
  }

  async getUserSpy(userId: string | number): Promise<Record<string, unknown>> {
    if (!/^[1-9]\d*$/.test(String(userId))) {
      throw new TornStatsApiClientError("Torn user ID must be a positive integer.", { status: 400, retryable: false })
    }
    return this.request("/spy/user/" + userId)
  }

  async getUserData(userId: string): Promise<TornStatsUserData | null> {
    const payload = await this.getUserSpy(userId)
    if (payload.status === false) {
      const message = typeof payload.message === "string" ? payload.message.toLowerCase() : ""
      if (message.includes("rate") || message.includes("limit")) {
        throw new TornStatsApiClientError("TornStats rate limit reached.", { status: 429, retryable: true })
      }
    }
    return parseTornStatsUserResponse(payload, userId)
  }

  private async request(path: string): Promise<Record<string, unknown>> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetcher(
        this.baseUrl + "/" + encodeURIComponent(this.apiKey) + path,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      )
      const retryAfter = response.headers.get("Retry-After") ?? undefined
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        throw new TornStatsApiClientError(
          response.status === 429 ? "TornStats rate limit reached." : "TornStats request failed.",
          { status: response.status, retryAfter },
        )
      }
      if (!isRecord(payload)) {
        throw new TornStatsApiClientError("TornStats returned an invalid response.", { status: 502 })
      }
      // TornStats uses status=false for ordinary no-data responses as well as errors.
      // Preserve the payload so the caller can classify absent spy data per member.
      return payload
    } catch (error) {
      if (error instanceof TornStatsApiClientError) throw error
      if (error instanceof Error && error.name === "AbortError") {
        throw new TornStatsApiClientError("TornStats request timed out.", { status: 504 })
      }
      throw new TornStatsApiClientError("Could not reach TornStats.", { status: 502 })
    } finally {
      clearTimeout(timeout)
    }
  }
}

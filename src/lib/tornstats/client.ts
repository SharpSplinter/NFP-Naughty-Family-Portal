export type TornStatsBattleStats = {
  userId: string
  memberName: string | null
  strength: number
  defense: number
  speed: number
  dexterity: number
  total: number
  sourceTimestampSeconds: number | null
  sourceType: string | null
}

export class TornStatsApiError extends Error {
  readonly status: number
  readonly retryable: boolean

  constructor(message: string, status: number, retryable: boolean) {
    super(message)
    this.name = "TornStatsApiError"
    this.status = status
    this.retryable = retryable
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function timestampSeconds(value: unknown): number | null {
  if (typeof value === "string" && /^\d{9,12}$/.test(value.trim())) value = Number(value)
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null
}

/**
 * Parses only the spy/battle-stat portion of TornStats' documented
 * /api/v2/{key}/spy/user/{user_id} response. Compare/personal-stat fields are
 * deliberately ignored so the portal does not retain unrelated member data.
 */
export function parseTornStatsUserSpy(payload: unknown, userId: string): TornStatsBattleStats | null {
  if (!/^[1-9]\d*$/.test(userId) || !isRecord(payload)) return null
  const compare = isRecord(payload.compare) ? payload.compare : null
  const spy = compare && isRecord(compare.spy)
    ? compare.spy
    : isRecord(payload.spy) ? payload.spy : null
  if (!spy || compare?.status === false || spy.status === false) return null

  const strength = numeric(spy.strength)
  const defense = numeric(spy.defense)
  const speed = numeric(spy.speed)
  const dexterity = numeric(spy.dexterity)
  if (strength === null || defense === null || speed === null || dexterity === null) return null

  const suppliedTotal = numeric(spy.total)
  const total = suppliedTotal ?? strength + defense + speed + dexterity
  const sourceTimestampSeconds = timestampSeconds(
    compare?.timestamp ?? spy.timestamp ?? payload.timestamp,
  )
  const memberName = typeof payload.name === "string"
    ? payload.name
    : typeof payload.player_name === "string" ? payload.player_name : null
  const sourceType = typeof spy.type === "string" && spy.type.trim()
    ? spy.type.trim()
    : null

  return {
    userId,
    memberName,
    strength,
    defense,
    speed,
    dexterity,
    total,
    sourceTimestampSeconds,
    sourceType,
  }
}

export class TornStatsApiClient {
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number

  constructor(options: {
    apiKey: string
    baseUrl?: string
    fetcher?: typeof fetch
    timeoutMs?: number
  }) {
    const apiKey = options.apiKey.trim()
    if (!apiKey) throw new TornStatsApiError("TornStats API key is not configured.", 401, false)
    this.apiKey = apiKey
    this.baseUrl = (options.baseUrl ?? "https://www.tornstats.com/api/v2").replace(/\/$/, "")
    this.fetcher = options.fetcher ?? fetch.bind(globalThis)
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  async getUserSpy(userId: string): Promise<TornStatsBattleStats | null> {
    if (!/^[1-9]\d*$/.test(userId)) {
      throw new TornStatsApiError("TornStats member ID must be a positive integer.", 400, false)
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetcher(
        `${this.baseUrl}/${encodeURIComponent(this.apiKey)}/spy/user/${encodeURIComponent(userId)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      )
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500
        throw new TornStatsApiError(
          response.status === 429
            ? "TornStats rate limit reached."
            : response.status >= 500
              ? "TornStats is temporarily unavailable."
              : "TornStats rejected the configured API credential or request.",
          response.status,
          retryable,
        )
      }
      const payload: unknown = await response.json().catch(() => null)
      if (!isRecord(payload)) {
        throw new TornStatsApiError("TornStats returned an invalid response.", 502, true)
      }
      if (payload.status === false) {
        const message = typeof payload.message === "string" ? payload.message.toLowerCase() : ""
        if (message.includes("rate") || message.includes("limit")) {
          throw new TornStatsApiError("TornStats rate limit reached.", 429, true)
        }
        return null
      }
      return parseTornStatsUserSpy(payload, userId)
    } catch (error) {
      if (error instanceof TornStatsApiError) throw error
      if (error instanceof Error && error.name === "AbortError") {
        throw new TornStatsApiError("TornStats request timed out.", 504, true)
      }
      throw new TornStatsApiError("TornStats request failed.", 502, true)
    } finally {
      clearTimeout(timeout)
    }
  }
}

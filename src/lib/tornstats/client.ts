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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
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

  async getUserSpy(userId: string | number): Promise<Record<string, unknown>> {
    if (!/^[1-9]\d*$/.test(String(userId))) {
      throw new TornStatsApiClientError("Torn user ID must be a positive integer.", { status: 400, retryable: false })
    }
    return this.request("/spy/user/" + userId)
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

import { useEffect, useMemo, useRef, useState } from "react"
import { MetricCard, StatusBadge, WorkspaceHeader } from "./ui-primitives"
import type { ChristmasTownItemMetric, ChristmasTownMetrics } from "../../lib/christmas-town/metrics"

type ChristmasTownWorkspaceProps = {
  playerName: string
  onNavigate: (path: string) => void
  apiBase: string
  sessionToken: string
}

type ChristmasTownKeyStatus = {
  connected: boolean
  previouslyConsented: boolean
  key?: {
    lastFour: string
    accessLevel: string
    consentVersion: string
    consentedAt: string
    lastValidatedAt: string
  } | null
}

type ChristmasTownCollectionJob = {
  eventYear: number
  status: string
  pagesCollected: number
  logsCollected: number
  lastError: string | null
  windowStartAt: string
  windowEndAt: string
  updatedAt: string
}

type ChristmasTownCalendarEvent = {
  eventYear: number
  title: string
  startAt: string
  endAt: string
  nominalStartAt: string
  nominalEndAt: string
  fixedStartTime: boolean
  personalStartTimeDetected: boolean
}

type ChristmasTownArchivePayload = {
  fromDate: string
  toDate: string
  metrics: ChristmasTownMetrics
  market: {
    status: string
    snapshotAt: number | null
    pricedItemCount: number
    itemCount: number
    unpricedItemCount: number
  }
  collection: ChristmasTownCollectionJob[]
}

const todayUtc = () => new Date().toISOString().slice(0, 10)

function christmasTownAvailableYears(calendarEndAt: string | null): number[] {
  const currentYear = Number(todayUtc().slice(0, 4))
  // Historical collection is enabled only after the whole season closes. The
  // collector can then scan every day exactly once without missing later logs.
  const apiWindowKnown = Boolean(calendarEndAt && Number.isFinite(Date.parse(calendarEndAt)))
  const latestYear = apiWindowKnown && Date.now() >= Date.parse(calendarEndAt as string)
    ? currentYear
    : currentYear - 1
  return Array.from({ length: Math.max(0, latestYear - 2021 + 1) }, (_, index) => 2021 + index)
}

function christmasTownDateRange(yearScope: string, calendarEvent: ChristmasTownCalendarEvent | null): { from: string; to: string } {
  const today = todayUtc()
  if (yearScope === "all") return { from: "2021-12-01", to: today }
  const year = Number(yearScope)
  const seasonEnd = year + "-12-31"
  const calendarStart = calendarEvent?.eventYear === year ? calendarEvent.startAt.slice(0, 10) : year + "-12-01"
  return { from: calendarStart, to: seasonEnd > today ? today : seasonEnd }
}
const formatMoney = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : "$" + Math.round(value).toLocaleString()
const formatCount = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : Math.round(value).toLocaleString()
const formatStamp = (timestamp: number | null | undefined) =>
  timestamp === null || timestamp === undefined ? "—" : new Date(timestamp * 1000).toLocaleString()

const itemGroups: Array<{ key: ChristmasTownItemMetric["group"]; label: string }> = [
  { key: "chest", label: "Chest rewards" },
  { key: "minigame", label: "Minigame rewards" },
  { key: "santa", label: "Santa & Grotto" },
  { key: "present", label: "Presents & gifts" },
  { key: "coupon", label: "Prize coupon exchanges" },
  { key: "wheel", label: "Wheel rewards" },
  { key: "pot", label: "Christmas Town pot" },
  { key: "other", label: "Other finds" },
]

function christmasTownSeasonRows(fromDate: string, toDate: string, jobs: ChristmasTownCollectionJob[], currentEvent: ChristmasTownCalendarEvent | null = null) {
  const startMs = Date.parse(fromDate + "T00:00:00Z")
  const endMs = Date.parse(toDate + "T00:00:00Z") + 86400000
  const byYear = new Map(jobs.map(job => [job.eventYear, job]))
  const firstYear = Math.max(2021, new Date(startMs).getUTCFullYear() - 1)
  const lastYear = new Date(endMs).getUTCFullYear()
  const seasons: Array<{ year: number; status: string; job?: ChristmasTownCollectionJob }> = []
  for (let year = firstYear; year <= lastYear; year++) {
    const seasonStart = Date.UTC(year, 11, 1)
    const seasonEnd = Date.UTC(year + 1, 0, 1)
    if (seasonEnd <= startMs || seasonStart >= endMs) continue
    const job = byYear.get(year)
    const eventEndMs = currentEvent?.eventYear === year ? Date.parse(currentEvent.endAt) : Number.NaN
    const eventStartMs = currentEvent?.eventYear === year ? Date.parse(currentEvent.startAt) : Number.NaN
    const awaitingCompletion = !job && currentEvent?.eventYear === year && Number.isFinite(eventStartMs) && Number.isFinite(eventEndMs) && Date.now() >= eventStartMs && Date.now() < eventEndMs
    seasons.push({ year, status: job?.status ?? (awaitingCompletion ? "awaiting_season_completion" : "not_collected"), job })
  }
  return seasons
}

function SeasonCollectionStatus({
  fromDate,
  toDate,
  jobs,
  currentEvent,
}: {
  fromDate: string
  toDate: string
  jobs: ChristmasTownCollectionJob[]
  currentEvent: ChristmasTownCalendarEvent | null
}) {
  const seasons = christmasTownSeasonRows(fromDate, toDate, jobs, currentEvent)
  if (!seasons.length) return <p className="christmas-town-muted">No Christmas Town season falls inside this date range.</p>
  return (
    <div className="christmas-town-season-list">
      {seasons.map(season => (
        <div className="christmas-town-season-row" key={season.year}>
          <strong>{season.year} season</strong>
          <StatusBadge className={"christmas-town-state " + season.status.replace(/[^a-z_]/g, "")}>{season.status.replace(/_/g, " ")}</StatusBadge>
          <small>{season.job ? season.job.logsCollected.toLocaleString() + " logs · " + season.job.pagesCollected.toLocaleString() + " pages" : season.status === "awaiting_season_completion" ? "Collection opens after the event ends" : "Not collected"}</small>
        </div>
      ))}
    </div>
  )
}

function rewardLines(
  rewardsById: Record<string, number>,
  itemNames: Map<string, string>,
): Array<{ id: string; name: string; quantity: number }> {
  return Object.entries(rewardsById)
    .map(([id, quantity]) => ({ id, name: itemNames.get(id) ?? "Item #" + id, quantity }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const CHRISTMAS_GAME_GLYPHS: Record<string, string> = {
  present_pick: "🎁", spin_the_wheel: "🎡", garland_assemble: "🎀", santa_claws: "🧑‍🎄",
  gingerbread_men: "🍪", word_fixer: "🔤", hangman: "🧩", christmas_wreath: "❄",
  snowball_shooter: "☃", typocalypse: "⌨",
}
function christmasTownGameGlyph(key: string): string { return CHRISTMAS_GAME_GLYPHS[key] ?? "✦" }
function christmasTownOrnamentGlyph(name: string): string {
  const value = name.toLowerCase()
  if (/(tree|pine|fir)/.test(value)) return "🎄"
  if (/(wreath|garland)/.test(value)) return "❇"
  if (/(snow|frost|ice)/.test(value)) return "❄"
  if (/(gift|present|box)/.test(value)) return "🎁"
  if (/(bell|chime)/.test(value)) return "🔔"
  if (/(star|angel)/.test(value)) return "✧"
  if (/(candy|cane|sweet)/.test(value)) return "🍬"
  if (/(santa|snowman)/.test(value)) return "☃"
  return "✦"
}
export function ChristmasTownWorkspace({
  playerName,
  onNavigate,
  apiBase,
  sessionToken,
}: ChristmasTownWorkspaceProps) {
  const [selectedYear, setSelectedYear] = useState("all")
  const [calendarEvent, setCalendarEvent] = useState<ChristmasTownCalendarEvent | null>(null)
  const availableYears = christmasTownAvailableYears(calendarEvent?.endAt ?? null)
  const { from: appliedFromDate, to: appliedToDate } = christmasTownDateRange(selectedYear, calendarEvent)
  const [keyStatus, setKeyStatus] = useState<ChristmasTownKeyStatus | null>(null)
  const [archive, setArchive] = useState<ChristmasTownArchivePayload | null>(null)
  const [archiveLoadedRange, setArchiveLoadedRange] = useState("")
  const automaticCollectionKeyRef = useRef("")
  const archiveRequestRef = useRef(0)
  const [busy, setBusy] = useState(false)
  const [collectBusy, setCollectBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")

  const loadCalendarEvent = async () => {
    try {
      const response = await fetch(apiBase + "/api/me/christmas-town/calendar", {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const payload = await response.json() as { error?: string; event?: ChristmasTownCalendarEvent | null }
      if (!response.ok) throw new Error(payload.error || "Could not load Torn's Christmas Town calendar.")
      setCalendarEvent(payload.event ?? null)
    } catch {
      setCalendarEvent(null)
    }
  }

  const loadKeyStatus = async () => {
    const response = await fetch(apiBase + "/api/me/christmas-town/key", {
      headers: { Authorization: "Bearer " + sessionToken },
    })
    const payload = await response.json() as ChristmasTownKeyStatus & { error?: string }
    if (!response.ok) throw new Error(payload.error || "Could not load Christmas Town history permission.")
    setKeyStatus(payload)
  }

  const loadArchive = async (from = appliedFromDate, to = appliedToDate) => {
    const requestId = ++archiveRequestRef.current
    setBusy(true)
    setError("")
    try {
      const response = await fetch(
        apiBase + "/api/me/christmas-town/archive?from=" + encodeURIComponent(from) + "&to=" + encodeURIComponent(to),
        { headers: { Authorization: "Bearer " + sessionToken } },
      )
      const payload = await response.json() as ChristmasTownArchivePayload & { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not load your Christmas Town archive.")
      if (requestId !== archiveRequestRef.current) return
      setArchive(payload)
      setArchiveLoadedRange(from + "|" + to)
    } catch (caught) {
      if (requestId === archiveRequestRef.current) {
        setError(caught instanceof Error ? caught.message : "Could not load your Christmas Town archive.")
      }
    } finally {
      if (requestId === archiveRequestRef.current) setBusy(false)
    }
  }

  useEffect(() => {
    void loadKeyStatus().catch(caught => setError(caught instanceof Error ? caught.message : "Could not load history permission."))
  }, [apiBase, sessionToken])

  useEffect(() => {
    void loadCalendarEvent()
    const refreshCalendar = window.setInterval(() => { void loadCalendarEvent() }, 60_000)
    return () => window.clearInterval(refreshCalendar)
  }, [apiBase, sessionToken])

  useEffect(() => {
    void loadArchive(appliedFromDate, appliedToDate)
  }, [apiBase, sessionToken, appliedFromDate, appliedToDate])

  const collectHistory = async (from = appliedFromDate, to = appliedToDate, automatic = false) => {
    if (collectBusy) return
    setCollectBusy(true)
    setError("")
    setMessage("")
    try {
      const response = await fetch(apiBase + "/api/me/christmas-town/collect", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ fromDate: from, toDate: to }),
      })
      const payload = await response.json() as {
        error?: string
        queued?: boolean
        jobs?: Array<{ eventYear: number; status: string; logsCollected: number }>
      }
      if (!response.ok) throw new Error(payload.error || "Could not start Christmas Town collection.")
      const queued = (payload.jobs ?? []).filter(job => job.status === "queued").length
      const upcoming = (payload.jobs ?? []).filter(job => job.status === "upcoming").length
      const upcomingNote = upcoming
        ? " The current season is still open in Torn and will become collectible after its calendar window closes."
        : ""
      setMessage((queued
        ? automatic
          ? "Collection automatically started for Christmas Town " + (selectedYear === "all" ? "seasons" : selectedYear) + ". Progress will appear here as Torn logs are processed."
          : "Queued " + queued.toLocaleString() + " Christmas Town season(s) for collection. Progress will appear here as the logs are processed."
        : upcoming
          ? "The current Christmas Town season has not closed yet."
          : "The selected Christmas Town seasons are already up to date.") + upcomingNote)
      await loadArchive(from, to)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start Christmas Town collection.")
    } finally {
      setCollectBusy(false)
    }
  }

  useEffect(() => {
    if (selectedYear === "all" || !keyStatus?.connected || busy || collectBusy ||
        archiveLoadedRange !== appliedFromDate + "|" + appliedToDate || !archive) return
    const year = Number(selectedYear)
    if (!Number.isInteger(year)) return
    const job = archive.collection.find(item => item.eventYear === year)
    const expectedStart = calendarEvent?.eventYear === year
      ? calendarEvent.startAt
      : new Date(Date.UTC(year, 11, 1)).toISOString()
    const expectedEnd = calendarEvent?.eventYear === year
      ? calendarEvent.endAt
      : new Date(Date.UTC(year + 1, 0, 1)).toISOString()
    if (job?.status === "complete" && job.windowStartAt === expectedStart && job.windowEndAt === expectedEnd) return
    if (job && (job.status === "queued" || job.status === "running")) return
    const requestKey = year + ":" + (keyStatus.key?.consentedAt ?? keyStatus.key?.lastValidatedAt ?? "")
    if (automaticCollectionKeyRef.current === requestKey) return
    automaticCollectionKeyRef.current = requestKey
    // The authenticated endpoint reuses an active/completed job and queues only an
    // incomplete or failed season. All-time remains opt-in to avoid bulk collection.
    void collectHistory(appliedFromDate, appliedToDate, true)
  }, [selectedYear, keyStatus?.connected, keyStatus?.key?.consentedAt,
    archive, busy, collectBusy, archiveLoadedRange, appliedFromDate, appliedToDate, calendarEvent])

  const metrics = archive?.metrics ?? null
  const itemNames = useMemo(() => new Map([
    ...Object.entries(metrics?.itemNamesById ?? {}),
    ...(metrics?.items ?? []).map(item => [item.itemId, item.itemName] as [string, string]),
  ]), [metrics?.itemNamesById, metrics?.items])
  const groupedItems = useMemo(() => itemGroups.map(group => ({
    ...group,
    items: (metrics?.items ?? []).filter(item => item.group === group.key),
  })).filter(group => group.items.length > 0), [metrics?.items])
  const estimateMetricLabel = metrics?.unpricedItems ? "ESTIMATED MINIMUM VALUE" : "ESTIMATED ITEM VALUE"
  const estimateLabel = metrics?.estimatedValue === null || !metrics
    ? "—"
    : (metrics.unpricedItems > 0 ? "≥ " : "") + formatMoney(metrics.estimatedValue)
  const marketFreshness = archive?.market.snapshotAt
    ? (archive.market.status === "stale" ? "Market data may be stale · " : "Oldest market snapshot ") + formatStamp(archive.market.snapshotAt)
    : "Market snapshot unavailable"
  const selectedSeasonRows = useMemo(
    () => christmasTownSeasonRows(appliedFromDate, appliedToDate, archive?.collection ?? [], calendarEvent),
    [appliedFromDate, appliedToDate, archive?.collection, calendarEvent],
  )
  const allSelectedSeasonsComplete = selectedSeasonRows.length > 0 && selectedSeasonRows.every(season => season.status === "complete")
  const noConfirmedActivity = Boolean(metrics && metrics.logCount === 0 && !allSelectedSeasonsComplete)
  const confirmedNoActivity = Boolean(metrics && metrics.logCount === 0 && allSelectedSeasonsComplete)

  return (
    <main className="module-page christmas-town-module" aria-busy={busy}>
      <WorkspaceHeader brandSubtitle="EVENT ARCHIVE" onNavigate={onNavigate} />

      <section className="module-heading christmas-town-heading">
        <h1>Christmas Town</h1>
        <p>Your rewards, chests and minigames by season.</p>
      </section>

      <section className="season-year-filter christmas-town-year-filter" aria-label="Christmas Town historical scope">
        <div>
          <small>CHRISTMAS TOWN HISTORY SCOPE</small>
          <strong>{selectedYear === "all" ? "All time" : "Christmas Town " + selectedYear}</strong>
          <span>Showing {appliedFromDate} – {appliedToDate} · UTC</span>
        </div>
        <label htmlFor="christmas-town-year">Year
          <select id="christmas-town-year" value={selectedYear} onChange={event => { automaticCollectionKeyRef.current = ""; setSelectedYear(event.target.value) }} disabled={busy}>
            <option value="all">All time</option>
            {availableYears.map(year => <option key={year} value={String(year)}>{year}</option>)}
          </select>
        </label>
      </section>

      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      {message && <p className="settings-feedback success" role="status">{message}</p>}

      {keyStatus && !keyStatus.connected && (
        <section className="christmas-town-permission">
          <div>
            <small>PERSONAL HISTORY COLLECTION</small>
            <span>Personal history collection is controlled by your central portal data preferences. When enabled, the portal validates your member key and automatically queues eligible seasons.</span>
          </div>
          <button type="button" onClick={() => onNavigate("/setup")}>Review data preferences</button>
        </section>
      )}

      <section className="christmas-town-collection">
        <div>
          
          <h2>Historical collection</h2>
          <p>Past seasons use the full December window when their exact historical calendar times are unavailable. The current season becomes collectible after it closes; its exact window is detected from Torn's event calendar and your personal TCT start time.</p>
          {archive && <SeasonCollectionStatus fromDate={appliedFromDate} toDate={appliedToDate} jobs={archive.collection} currentEvent={calendarEvent} />}
        </div>
        <div className="christmas-town-collection-actions">
          <button type="button" className="secondary" onClick={() => void loadArchive()} disabled={busy}>Refresh stats ↻</button>
          <button type="button" onClick={() => void collectHistory()} disabled={!keyStatus?.connected || collectBusy}>
            {collectBusy ? "Queueing…" : "Collect selected seasons ↻"}
          </button>
        </div>
      </section>

      {busy && !archive ? <p className="christmas-town-loading">Loading your Christmas Town archive…</p> : noConfirmedActivity ? (
        <section className="christmas-town-panel christmas-town-empty">
          <h2>{selectedSeasonRows.length ? "Collection is needed for this date range" : "No Christmas Town season in this date range"}</h2>
          <p>{selectedSeasonRows.length
            ? "No activity is stored yet for this range, and collection is not complete. Start the seasonal collection above. Until every relevant season is complete, empty counters are not treated as confirmed zeroes."
            : "The selected dates do not overlap a Christmas Town seasonal window. Choose dates that include the December / January event period to see event activity."}</p>
        </section>
      ) : confirmedNoActivity ? (
        <section className="christmas-town-panel christmas-town-empty" role="status">
          <h2>No Christmas Town activity recorded</h2>
          <p>Collection is complete for every Christmas Town season in this range, and Torn returned no matching activity. These are confirmed zeroes, not missing or unfinished data.</p>
          {selectedSeasonRows.length > 0 && <p className="christmas-town-muted">Verified seasons: {selectedSeasonRows.map(season => season.year).join(", ")}.</p>}
        </section>
      ) : metrics ? (
        <>
          {!allSelectedSeasonsComplete && <p className="christmas-town-coverage-note">PARTIAL HISTORY · The figures below include only currently collected records. Any zeroes in this range remain provisional until all listed Christmas Town seasons show Complete.</p>}
          <section className="christmas-town-summary" aria-label="Christmas Town summary metrics">
            <MetricCard label="DAYS" value={formatCount(metrics.days)} detail="Across recorded activity" />
            <MetricCard label="ITEMS" value={formatCount(metrics.totalItems)} detail={formatCount(metrics.totalPricedItems) + " priced · " + formatCount(metrics.unpricedItems) + " without a quote"} />
            <MetricCard className="christmas-town-summary-value" label={estimateMetricLabel} value={estimateLabel} detail="Priced reward items only" />
            <MetricCard label="VALUE / DAY" value={formatMoney(metrics.estimatedValuePerDay)} detail="Average across recorded days" />
            <MetricCard label="VALUE / ITEM" value={formatMoney(metrics.estimatedValuePerItem)} detail="Priceless / unpriced items excluded" />
          </section>
          <p className="christmas-town-provenance">{marketFreshness}. This estimate uses Torn's globally cached item-market average prices, not live player listings. Missing prices are excluded rather than treated as zero.</p>

          <section className="christmas-town-panel">
            <div className="christmas-town-panel-heading"><div><h2>Minigames</h2></div><span>{formatCount(metrics.minigames.reduce((sum, game) => sum + game.count, 0))} recorded plays</span></div>
            <div className="christmas-town-game-grid">
              {metrics.minigames.map(game => (
                <article className={"christmas-town-game-tile christmas-town-game-" + game.key} key={game.key}>
                  <span className="christmas-town-game-art" aria-hidden="true">{christmasTownGameGlyph(game.key)}</span>
                  <div className="christmas-town-game-copy"><small>{game.label.toUpperCase()}</small><strong>{formatCount(game.count)}</strong><span>plays</span></div>
                </article>
              ))}
            </div>
          </section>

          <section className="christmas-town-overview-grid">
            <article className="christmas-town-panel">
              <h2>Hats</h2>
              <div className="christmas-town-big-number"><strong>{formatCount(metrics.hatsAdded)}</strong><span>hats added</span></div>
              {Object.entries(metrics.hatNames).length
                ? <div className="christmas-town-name-list">{Object.entries(metrics.hatNames).sort((a,b)=>b[1]-a[1]).map(([name,count])=><div key={name}><span>{name}</span><strong>{count}</strong></div>)}</div>
                : <p className="christmas-town-muted">No named hat additions were identified in the selected logs.</p>}
            </article>
            <article className="christmas-town-panel">
              <h2>Santa visits</h2>
              <div className="christmas-town-big-number"><strong>{formatCount(metrics.santaVisits)}</strong><span>visits</span></div>
              <p className="christmas-town-muted">Gift / present events: {formatCount(metrics.gifts)} · Other item finds: {formatCount(metrics.itemFinds)}</p>
            </article>

          </section>

          <section className="christmas-town-collectibles-grid">
            <article className="christmas-town-panel christmas-town-ornament-panel">
              <div className="christmas-town-panel-heading">
                <div><h2>Decorations</h2></div>
                <span>{formatCount(metrics.ornamentsAdded)} added</span>
              </div>
              <div className="christmas-town-ornament-summary">
                <strong>{formatCount(metrics.ornamentsAdded)}</strong>
                <div><span>ornaments added</span><small>{formatCount(metrics.ornamentsBought)} bought · {formatCount(metrics.ornamentsOther)} other finds</small></div>
              </div>
              {Object.entries(metrics.ornaments).length
                ? <div className="christmas-town-ornament-grid">
                    {Object.entries(metrics.ornaments).sort((a,b)=>b[1]-a[1]).map(([name,count], index) => (
                      <div className={"christmas-town-ornament-tile christmas-town-ornament-tone-" + (index % 6)} key={name}>
                        <span aria-hidden="true">{christmasTownOrnamentGlyph(name)}</span>
                        <strong>{name}</strong>
                        <small>×{formatCount(count)}</small>
                      </div>
                    ))}
                  </div>
                : <p className="christmas-town-muted">No ornament additions were identified in the selected logs.</p>}
            </article>
          </section>

          <section className="christmas-town-panel christmas-town-tier-panel">
              <div className="christmas-town-panel-heading"><div><h2>Keys & chests</h2></div><span>{formatCount(metrics.keysFound.bronze + metrics.keysFound.silver + metrics.keysFound.gold)} keys · {formatCount(metrics.chests.reduce((sum,chest)=>sum+chest.opened,0))} chests</span></div>
              <div className="christmas-town-tier-table" role="table" aria-label="Keys found and chests opened by tier">
                <div className="christmas-town-tier-row christmas-town-tier-head" role="row">
                  <span role="columnheader">Tier</span><span role="columnheader">Keys found</span><span role="columnheader">Chests opened</span><span role="columnheader">Items</span><span role="columnheader">Estimated value</span>
                </div>
                {([
                  { key: "bronze", label: "Bronze", glyph: "♙" },
                  { key: "silver", label: "Silver", glyph: "⚿" },
                  { key: "gold", label: "Gold", glyph: "🗝" },
                  { key: "combination", label: "Combination", glyph: "🔐" },
                ] as const).map(tier => {
                  const chest = metrics.chests.find(entry => entry.key === tier.key)
                  return <div className={"christmas-town-tier-row christmas-town-tier-" + tier.key} role="row" key={tier.key}>
                    <span className="christmas-town-tier-name" role="cell"><i aria-hidden="true">{tier.glyph}</i><strong>{tier.label}</strong></span>
                    <strong role="cell">{tier.key === "combination" ? "—" : formatCount(metrics.keysFound[tier.key])}</strong>
                    <strong role="cell">{formatCount(chest?.opened ?? 0)}</strong>
                    <strong role="cell">{formatCount(chest?.items ?? 0)}</strong>
                    <span className="christmas-town-tier-value" role="cell"><strong>{formatMoney(chest?.estimatedValue ?? null)}</strong><small>{formatMoney(chest?.valuePerChest ?? null)} / chest · {formatMoney(chest?.valuePerItem ?? null)} / item</small></span>
                  </div>
                })}
              </div>
              <div className="christmas-town-tier-best-worst">
                {metrics.chests.map(chest => <div key={chest.key}><strong>{chest.label}</strong><span>Best: {chest.best ? formatMoney(chest.best.estimatedValue) + " · " + formatStamp(chest.best.timestamp) : "—"}</span><span>Worst: {chest.worst ? formatMoney(chest.worst.estimatedValue) + " · " + formatStamp(chest.worst.timestamp) : "—"}</span></div>)}
              </div>
              <details className="fine-print"><summary>About these estimates</summary><p>Estimated values include only rewards with usable market averages. Ornament and Christmas Buck rewards are tallied separately.</p></details>
          </section>

          <section className="christmas-town-overview-grid christmas-town-currency-grid">
            <article className="christmas-town-panel">
              <h2>Season currency</h2>
              <div className="christmas-town-currency-pair">
                <div><small>GAINED</small><strong>{formatCount(metrics.christmasBucksGained)}</strong></div>
                <div><small>SPENT</small><strong>{formatCount(metrics.christmasBucksSpent)}</strong></div>
              </div>
              <div className="christmas-town-name-list">{Object.entries(metrics.christmasBucksSpentByItem).sort((a,b)=>b[1]-a[1]).map(([name,count])=><div key={name}><span>{name}</span><strong>{count}</strong></div>)}</div>
              {!Object.keys(metrics.christmasBucksSpentByItem).length && <p className="christmas-town-muted">No item purchases were identified in the selected log records.</p>}
            </article>
            <article className="christmas-town-panel">
              <h2>Coupon exchanges</h2>
              <div className="christmas-town-coupon-summary">
                <div><small>GAINED</small><strong>{formatCount(metrics.prizeCouponsGained)}</strong></div>
                <div><small>EXCHANGED</small><strong>{formatCount(metrics.prizeCouponsSpent)}</strong></div>
                <div><small>EXCHANGES</small><strong>{formatCount(metrics.prizeCouponsExchanged)}</strong></div>
              </div>
              <div className="christmas-town-big-number"><strong>{formatCount(metrics.prizeCouponItems)}</strong><span>items received in logged exchanges</span></div>
              <div className="christmas-town-name-list">{Object.entries(metrics.prizeCouponItemsById).map(([id,count])=><div key={id}><span>{itemNames.get(id) ?? "Item #" + id}</span><strong>{count}</strong></div>)}</div>
            </article>
          </section>

          <section className="christmas-town-panel">
            <div className="christmas-town-panel-heading"><div><h2>Pot activity</h2></div><span>{formatCount(metrics.pot.roundsWon)} rounds won</span></div>
            <div className="christmas-town-pot-grid">
              <div><small>ITEMS DEPOSITED</small><strong>{formatCount(metrics.pot.itemsDeposited)}</strong><span>{formatMoney(metrics.pot.depositValue)} estimated deposited value</span></div>
              <div><small>ITEMS WON</small><strong>{formatCount(metrics.pot.itemsWon)}</strong><span>{formatMoney(metrics.pot.wonValue)} estimated won value</span></div>
            </div>
            <div className="christmas-town-pot-lists">
              <div><strong>Deposited items</strong>{rewardLines(metrics.potDepositedById,itemNames).map(item=><span className="christmas-town-pot-item-card" key={item.id}>{item.name}<b>×{item.quantity}</b></span>)}</div>
              <div><strong>Won items</strong>{rewardLines(metrics.potWonById,itemNames).map(item=><span className="christmas-town-pot-item-card" key={item.id}>{item.name}<b>×{item.quantity}</b></span>)}</div>
            </div>
          </section>

          <section className="christmas-town-panel">
            <div className="christmas-town-panel-heading"><div><h2>Received items</h2></div><span>{formatCount(metrics.totalItems)} recorded</span></div>
            {groupedItems.length ? <div className="christmas-town-item-groups">
              {groupedItems.map(group => (
                <div className="christmas-town-item-group" key={group.key}>
                  <h3>{group.label}</h3>
                  {group.items.sort((a,b)=>(b.estimatedValue ?? -1)-(a.estimatedValue ?? -1)).map(item => (
                    <div className="christmas-town-item-row christmas-town-item-card" key={item.itemId}>
                      <div><strong>{item.itemName}</strong><small>{item.quantity.toLocaleString()} × {item.unitPrice === null ? "No usable market average" : formatMoney(item.unitPrice)}</small></div>
                      <strong>{formatMoney(item.estimatedValue)}</strong>
                    </div>
                  ))}
                </div>
              ))}
            </div> : <p className="christmas-town-muted">No received item IDs were identified in this date range.</p>}
            <details className="fine-print"><summary>About these estimates</summary><p>Market estimates cover item IDs identified in the stored logs. Missing item IDs, ornaments, Christmas Bucks and rewards without a usable market average are not assigned invented prices.</p></details>
          </section>
        </>
      ) : (
        <section className="christmas-town-panel christmas-town-empty">
          <h2>No Christmas Town records in this range yet</h2>
          <p>Enable your personal history permission, then collect the seasonal logs that overlap the selected dates. A true zero will be shown only after collection coverage is complete.</p>
        </section>
      )}
      <footer className="module-footer"><span>Signed in as {playerName} · {archive?.metrics.logCount.toLocaleString() ?? "0"} stored relevant logs</span></footer>
    </main>
  )
}

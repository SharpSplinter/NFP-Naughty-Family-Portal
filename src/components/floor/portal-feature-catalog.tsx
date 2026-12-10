import { useMemo, useState } from "react"

export type PortalFeatureSignal = {
  available?: boolean
  note?: string
  records?: number
  configured?: boolean
  snapshots?: number
  lastCapturedAt?: string | null
}
export type PortalFeatureSignalKey =
  | "factionWeekly" | "factionCompanyRankings" | "companyWorkspace"
  | "trainingCalculator" | "halloween" | "christmasTown" | "gymTraining" | "tornStats"
export type PortalFeatureSignals = Partial<Record<PortalFeatureSignalKey, PortalFeatureSignal>>

type FeatureStatus = "available" | "tenant-limited" | "member-private" | "not-configured" | "awaiting-data" | "planned" | "platform-only"
type Feature = {
  name: string
  description: string
  scope: string
  control: string
  status: FeatureStatus
  signalKey?: PortalFeatureSignalKey
  roadmap?: string
}
type Group = { title: string; description: string; features: Feature[] }

const groups: Group[] = [
  {
    title: "Faction intelligence",
    description: "Faction-level visibility, weekly reporting, activity, and competitive intelligence.",
    features: [
      { name: "Faction Dashboard and member roster", description: "Faction overview, verified roster, membership state, and shared intelligence.", scope: "Faction-scoped", control: "Organization → Portal Features", status: "tenant-limited", signalKey: "factionWeekly" },
      { name: "Faction Weekly reports and public-stat rankings", description: "The 18 public personal-stat counters, frozen membership cohorts, weekly comparisons, and gym-energy snapshots.", scope: "Faction-scoped", control: "Global → Weekly Boundaries", status: "tenant-limited", signalKey: "factionWeekly" },
      { name: "TornStats CORE and battle-stat snapshots", description: "Faction spies, Battle Stats Gained, percentage change, freshness checks, and targeted Torn personal-stat fallback.", scope: "Faction-scoped", control: "Organization → API Connections", status: "not-configured", signalKey: "tornStats" },
      { name: "Faction company directory and rankings", description: "Director directory, weekly star counts, global company-type ranks, and observed star-income benchmarks.", scope: "Faction-scoped", control: "Organization → Portal Features", status: "tenant-limited", signalKey: "factionCompanyRankings" },
      { name: "Faction activity and inactivity analytics", description: "Roster changes, membership history, inactivity classification, status changes, and activity timeline.", scope: "Faction-scoped", control: "Organization → Portal Features", status: "tenant-limited", signalKey: "factionWeekly" },
      { name: "Cyberdeck weekly rankings — 24 leaderboards", description: "CORE, COMBAT, PHARMA, and TRAVEL / CRIME / OTHER boards with rank movement and previous-rank columns.", scope: "Faction-scoped", control: "Faction Dashboard", status: "tenant-limited", roadmap: "Available for the currently supported faction dataset; additional organizations require the remaining legacy-data migration." },
      { name: "Ranked War hit matrix — latest 20 wars", description: "Member hits across recent wars, last-five / last-ten totals, opponent columns, and unknown cells when source data is missing.", scope: "Faction-scoped", control: "Faction Dashboard", status: "tenant-limited", roadmap: "Available for the currently supported faction dataset; additional organizations require the remaining legacy-data migration." },
      { name: "Legacy faction-data migration for additional tenants", description: "Move legacy public counters, finalized weekly reports, company directory data, and shared event archives to organization-scoped storage.", scope: "Multi-tenant foundation", control: "Platform migration work", status: "planned", roadmap: "Required before all legacy shared routes can be enabled for newly registered factions." },
    ],
  },
  {
    title: "Company intelligence",
    description: "Member-owned company operations, analytics, reference data, and collaboration.",
    features: [
      { name: "Company overview and financial performance", description: "Company profile, daily / weekly / monthly income, profit, stock valuation, and star-income progress.", scope: "Member-owned", control: "Company Dashboard → Overview", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Employees and effectiveness", description: "Employee roster, positions, work stats, wages, role fit, inactivity, addiction, and staffing-risk indicators.", scope: "Member-owned; sharing-controlled", control: "Company Dashboard → Employees", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Trends, charts, and historical comparisons", description: "Income, profit, stock, star-rating, and roster history with date-range comparisons and source timestamps.", scope: "Member-owned; sharing-controlled", control: "Company Dashboard → Trends & Charts", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Executive overview and customizable layout", description: "Decision-ready company summary, configurable widgets, display density, and content-width preferences.", scope: "Member-owned", control: "Company Dashboard → Executive / Layout", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Roster insights and performance insights", description: "Workforce capacity, role mix, tenure, skills, explainable performance findings, and follow-through tracking.", scope: "Member-owned", control: "Company Dashboard → Insights", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Position catalog and reference data", description: "Company-type position requirements and role reference lookups for staffing decisions.", scope: "Shared reference; member workspace", control: "Company Dashboard → Position Catalog", status: "available", signalKey: "companyWorkspace" },
      { name: "Faction rankings and global company benchmarks", description: "Faction director comparisons, company-type ranks, daily global snapshots, and star-level income buffers.", scope: "Faction context + member company", control: "Organization → Portal Features", status: "tenant-limited", signalKey: "factionCompanyRankings" },
      { name: "Automation center, alerts, and notifications", description: "Company monitoring, automation run history, alert rules, delivery settings, and failure diagnostics.", scope: "Member-owned", control: "Company Dashboard → Settings", status: "member-private", signalKey: "companyWorkspace" },
      { name: "API health and data freshness", description: "Worker / database health, connection state, latest captures, and source freshness visibility.", scope: "Member-owned diagnostics", control: "Company Dashboard → API Health", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Company data sharing", description: "Independent permissions for trends, stock / advertising details, and employee records.", scope: "Per-member consent", control: "Company Dashboard → Data Sharing", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Company import and export", description: "Page-level JSON transfer and full member-owned company history backups.", scope: "Member-owned", control: "Company Dashboard → Import / Export", status: "member-private", signalKey: "companyWorkspace" },
      { name: "Company API connections and saved companies", description: "Encrypted member credentials, multiple company connections, server-side validation, and connection repair.", scope: "Member-owned credentials", control: "Account Settings / Company Connections", status: "member-private", signalKey: "companyWorkspace" },
    ],
  },
  {
    title: "Personal tools and seasonal workspaces",
    description: "Personal history and planning. Organization membership never grants access to these underlying records.",
    features: [
      { name: "Training Calculator", description: "Energy supply, gym trains, happy jumps, long-term planning, Stat Enhancers, happiness, and perk calculations.", scope: "Private to each member", control: "Training Calculator", status: "member-private", signalKey: "trainingCalculator" },
      { name: "Training Calculator planning enhancements", description: "Synchronized stat selection, private history / calibration, refill planning, and stacked MCS energy blocks.", scope: "Private to each member", control: "Training Calculator", status: "member-private" },
      { name: "Gym Training History and calibration", description: "Private training logs, before / after stat values, energy and happiness evidence, and verified-log calibration.", scope: "Private to each member", control: "Training Calculator → Training History", status: "member-private", signalKey: "gymTraining" },
      { name: "Halloween live dashboard and historical archive", description: "Event-window selection, live standings, personal event metrics, historical years, and member event-log views.", scope: "Private by default; sharing-controlled where supported", control: "Halloween Dashboard", status: "member-private", signalKey: "halloween" },
      { name: "Christmas Town and personal event history", description: "Personal minigame records, chests, ornaments, currency, collectibles, and market-value history.", scope: "Private to each member", control: "Christmas Town", status: "member-private", signalKey: "christmasTown" },
      { name: "Private Live — bars, cooldowns, and optional networth", description: "Owner-triggered snapshots with explicit visibility settings and separate detailed-networth permission.", scope: "Private by default; opt-in visibility", control: "Account Settings", status: "member-private" },
      { name: "Account settings, consent, and privacy controls", description: "Policy acknowledgement, API-key authorization, personal-data visibility, connection management, and session security.", scope: "Per-member", control: "Account Settings", status: "available" },
      { name: "Weekly boundary schedule alignment", description: "Personal-stat and gym-energy reporting windows begin Sunday at 00:00 UTC; historical report keys remain stable.", scope: "Platform collection schedule", control: "Global → Weekly Boundaries", status: "platform-only" },
    ],
  },
  {
    title: "Administration and governance",
    description: "Authority is explicitly separated. Organization roles do not grant global platform privileges.",
    features: [
      { name: "Organization and faction registry", description: "Faction or alliance workspaces, one primary faction, sister factions, and unique faction ownership.", scope: "Organization administrators", control: "Organization → Factions & Sisters", status: "available" },
      { name: "Server-side Torn and TornStats API management", description: "Per-faction validation, AES-GCM encryption, masked key hints, disablement, and validation timestamps.", scope: "Organization administrators", control: "Organization → API Connections", status: "available" },
      { name: "Organization administrators and roles", description: "Verified leader onboarding, automatic sister-faction leader access, and audited role grants / revocations.", scope: "Organization owner / admin", control: "Organization → Admins & Roles", status: "available" },
      { name: "Global member access management", description: "Member search, account disable / restore, member details, and connection diagnostics.", scope: "Global platform administrator", control: "Global → Members", status: "platform-only" },
      { name: "Global administrators and verified Torn ID grants", description: "Grant and revoke global platform roles using the Torn ID of an existing active, recently faction-verified member. Global privileges remain separate from organization roles, and role changes are audited.", scope: "Global platform administrator; verified member target", control: "Global → Global Administrators", status: "platform-only" },
      { name: "Data and consent governance", description: "Policy version, acknowledgement coverage, sharing preferences, private collection jobs, and sanitized errors.", scope: "Global platform administrator", control: "Global → Data & Consent", status: "platform-only" },
      { name: "Operations and collection jobs", description: "Jobs, scheduled refreshes, automation runs, retry paths, and operational failure summaries.", scope: "Global platform administrator", control: "Global → Operations", status: "platform-only" },
      { name: "Weekly boundaries and report recovery", description: "Frozen cohorts, source timestamps, late / stale run state, immutable report locks, and controlled recovery.", scope: "Global platform administrator", control: "Global → Weekly Boundaries", status: "platform-only" },
      { name: "History and backups", description: "Record coverage, audited exports, restore previews, and member-scoped recovery.", scope: "Global platform administrator", control: "Global → History & Backups", status: "platform-only" },
      { name: "Global settings and maintenance controls", description: "Maintenance mode, manual refresh operations, and history import / restore controls.", scope: "Global platform administrator", control: "Global → Global Settings", status: "platform-only" },
      { name: "Audit log and private-live diagnostics", description: "Administrative actor / action history and sanitized metadata for opted-in live connections.", scope: "Global platform administrator", control: "Global → Audit Log / Private Live", status: "platform-only" },
    ],
  },
  {
    title: "Integrations and collection services",
    description: "Server-owned API integrations and background collection supporting multiple member and faction workspaces.",
    features: [
      { name: "Torn API member and faction integrations", description: "Member-owned keys for personal data and per-faction service credentials for shared faction collection.", scope: "Member and faction-scoped credentials", control: "Organization → API Connections", status: "available" },
      { name: "TornStats faction spy integration", description: "Per-faction spy requests, sample freshness, and immutable collection snapshots.", scope: "Faction-scoped credentials", control: "Organization → API Connections", status: "not-configured", signalKey: "tornStats" },
      { name: "Market and reference-price cache", description: "Shared market lookups use the server-side service integration rather than member login credentials.", scope: "Platform service", control: "Global → Operations", status: "platform-only" },
      { name: "Global company ranking snapshots", description: "Daily company-type benchmarks and tracked-company rank context used by Company and Faction Rankings.", scope: "Platform collection; faction display", control: "Global → Operations", status: "platform-only" },
      { name: "Scheduled workers, queue batches, and collection health", description: "Resumable collection, pacing, retry, and quota-aware queue processing.", scope: "Platform service", control: "Global → Operations", status: "platform-only" },
    ],
  },
]

const labels: Record<FeatureStatus, string> = {
  available: "Available",
  "tenant-limited": "Tenant-limited",
  "member-private": "Member-private",
  "not-configured": "Not configured",
  "awaiting-data": "Awaiting first data",
  planned: "Planned",
  "platform-only": "Platform-only",
}

function statusFor(feature: Feature, signals?: PortalFeatureSignals): FeatureStatus {
  const signal = feature.signalKey ? signals?.[feature.signalKey] : undefined
  if (!signal) return feature.status
  if (feature.signalKey === "tornStats") {
    if (signal.configured === false) return "not-configured"
    if (signal.configured === true) return Number(signal.snapshots || 0) > 0 ? "available" : "awaiting-data"
  }
  if (["halloween", "christmasTown", "gymTraining"].includes(feature.signalKey || "")) return "member-private"
  if (signal.available === false) return "tenant-limited"
  if (signal.available === true && ["tenant-limited", "not-configured"].includes(feature.status)) return "available"
  return feature.status
}

export function PortalFeatureCatalog({ signals }: { signals?: PortalFeatureSignals }) {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("all")
  const visibleGroups = useMemo(() => groups.map(group => ({
    ...group,
    features: group.features.filter(feature => {
      const status = statusFor(feature, signals)
      const haystack = [group.title, feature.name, feature.description, feature.scope, feature.control, feature.roadmap || ""].join(" ").toLowerCase()
      const queryMatches = !query.trim() || haystack.includes(query.trim().toLowerCase())
      const filterMatches = filter === "all"
        || (filter === "needs-attention" && ["tenant-limited", "not-configured", "awaiting-data"].includes(status))
        || (filter === "planned" && status === "planned")
        || filter === status
      return queryMatches && filterMatches
    }),
  })).filter(group => group.features.length), [filter, query, signals])
  const allFeatures = groups.flatMap(group => group.features)
  const counts = allFeatures.reduce<Record<string, number>>((result, feature) => {
    const status = statusFor(feature, signals)
    result[status] = (result[status] || 0) + 1
    return result
  }, {})

  return (
    <section className="portal-feature-catalog" aria-label="Portal feature inventory">
      <div className="portal-feature-catalog-heading">
        <div><h3>Portal capability map</h3><p>Current modules, personal-data boundaries, platform controls, and tracked roadmap work in one inventory.</p></div>
        <div className="portal-feature-catalog-controls">
          <label><span>Search features</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search feature, scope, or control…" /></label>
          <label><span>Show</span><select value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="all">All features</option><option value="needs-attention">Needs attention</option><option value="planned">Planned work</option>
            <option value="available">Available</option><option value="tenant-limited">Tenant-limited</option><option value="member-private">Member-private</option>
            <option value="not-configured">Not configured</option><option value="awaiting-data">Awaiting first data</option><option value="platform-only">Platform-only</option>
          </select></label>
        </div>
      </div>
      <div className="portal-feature-counts">
        <span><strong>{allFeatures.length}</strong><small>Tracked capabilities</small></span>
        <span><strong>{counts.available || 0}</strong><small>Available</small></span>
        <span><strong>{counts["tenant-limited"] || 0}</strong><small>Tenant-limited</small></span>
        <span><strong>{counts.planned || 0}</strong><small>Planned</small></span>
        <span><strong>{(counts["not-configured"] || 0) + (counts["awaiting-data"] || 0)}</strong><small>Configuration / data</small></span>
      </div>
      {visibleGroups.length ? visibleGroups.map(group => (
        <section className="portal-feature-group" key={group.title}>
          <div className="portal-feature-group-heading"><div><h4>{group.title}</h4><p>{group.description}</p></div><span>{group.features.length} capabilities</span></div>
          <div className="portal-feature-grid">
            {group.features.map(feature => {
              const status = statusFor(feature, signals)
              const signal = feature.signalKey ? signals?.[feature.signalKey] : undefined
              return (
                <article className="portal-feature-card" key={feature.name}>
                  <div className="portal-feature-card-heading"><h5>{feature.name}</h5><span className={"portal-feature-status " + status}>{labels[status]}</span></div>
                  <p>{feature.description}</p>
                  <div className="portal-feature-card-meta"><span>{feature.scope}</span><span>{feature.control}</span></div>
                  {feature.roadmap && <small className="portal-feature-note">{feature.roadmap}</small>}
                  {!feature.roadmap && signal?.note && <small className="portal-feature-note">{signal.note}</small>}
                  {feature.signalKey === "tornStats" && signal?.snapshots !== undefined && <small className="portal-feature-note">{signal.snapshots.toLocaleString()} completed faction snapshots · last capture {signal.lastCapturedAt || "not captured"}</small>}
                  {["halloween", "christmasTown", "gymTraining"].includes(feature.signalKey || "") && signal?.records !== undefined && <small className="portal-feature-note">{signal.records.toLocaleString()} collection jobs observed across member accounts; individual records remain private</small>}
                </article>
              )
            })}
          </div>
        </section>
      )) : <div className="empty-state">No portal features match this search and filter.</div>}
      <details className="fine-print"><summary>What the statuses mean</summary><p>Planned items are not represented as deployed. Tenant-limited means a legacy route or dataset is not yet migrated to the multi-faction organization boundary. Member-private means administrators can inspect capability and collection health only, not underlying personal records.</p></details>
    </section>
  )
}

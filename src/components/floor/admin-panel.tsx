import { useCallback, useEffect, useMemo, useState } from "react"
import { OrganizationAdminPanel } from "./organization-admin-panel"
import { PortalFeatureCatalog, type PortalFeatureSignals } from "./portal-feature-catalog"

type AdminTab = "overview" | "portal-features" | "organizations" | "members" | "private-live" | "data-governance" | "administrators" | "operations" | "history" | "settings" | "weekly-boundaries" | "audit"
type AdminSettings = { maintenanceMode: boolean; manualRefreshEnabled: boolean; historyImportEnabled: boolean }
type AdminWeeklyRunDiagnostic = {
  runId: string
  status: string
  scheduledAt: string | null
  startedAt: string | null
  completedAt: string | null
  lastEnqueuedAt: string | null
  updatedAt: string | null
  lastError: string | null
  targetMemberCount: number
  capturedMemberCount: number
  completeMemberCount: number
  firstCapturedAt: string | null
  lastCapturedAt: string | null
  timingDeviationSeconds: number | null
  late: boolean
  stale: boolean
  nextIndex: number
}
type AdminWeeklyReportReference = { weekStartAt: string; weekEndAt: string; status: string; finalizedAt: string }
type AdminWeeklyBoundary = {
  boundaryAt: string
  boundaryExists: boolean
  knownMemberCount: number
  status: string
  stats: AdminWeeklyRunDiagnostic | null
  gymEnergy: AdminWeeklyRunDiagnostic | null
  endingWeekReport: AdminWeeklyReportReference | null
  startingWeekReport: AdminWeeklyReportReference | null
  recoverable: boolean
  recoveryCollections: string[]
  recoveryReason: string | null
}
type Administrator = { playerId: string; playerName: string; grantedBy: string; grantedByName?: string | null; grantedAt?: string | null; revokedBy?: string | null; revokedByName?: string | null; revokedAt?: string | null; builtIn?: boolean }
type AdminMember = { playerId: string; playerName: string; createdAt?: string | null; updatedAt?: string | null; companyId: string | null; companyName: string | null; companyType: string | null; companyTypeId?: number | string | null; disabled: boolean; disabledAt?: string | null; disableReason?: string | null; loginKeySaved: boolean; companyKeyCount: number; snapshotCount: number }
type AdminJob = { jobId: string; jobType: string; targetPlayerId?: string | null; targetCompanyId?: string | null; status: string; createdAt: string; startedAt?: string | null; finishedAt?: string | null; errorMessage?: string | null; result?: unknown; refreshConfig?: AdminRefreshConfig | null }
type AutomationRun = { runId: string; triggerName: string; status: string; startedAt: string; finishedAt?: string | null; companiesChecked: number; companiesFailed: number; alertsCreated: number; errorSummary?: string | null }
type AutomationRange = "7" | "30" | "90" | "365" | "all"
type AutomationStatusFilter = "all" | "succeeded" | "partial" | "failed" | "running"
type AdminRefreshEndpoint = "company-profile" | "company-employees" | "company-stock" | "faction-directory"
type AdminRefreshScope = "all" | "selected"
type AdminRefreshConfig = { endpoints?: string[]; scope?: AdminRefreshScope; targetPlayerIds?: string[] }
const REFRESH_ENDPOINT_OPTIONS: Array<{ value: AdminRefreshEndpoint; label: string; endpoint: string; description: string; userScoped: boolean }> = [
  { value: "company-profile", label: "Company profile", endpoint: "GET /company/profile", description: "Company name, type, rating, income, and profile fields.", userScoped: true },
  { value: "company-employees", label: "Employees", endpoint: "GET /company/employees", description: "Current employee roster and employee details.", userScoped: true },
  { value: "company-stock", label: "Stock and financial data", endpoint: "GET /company/stock", description: "Current stock quantities and available financial fields.", userScoped: true },
  { value: "faction-directory", label: "Faction and director directory", endpoint: "GET /faction/members + /user/{id}/job", description: "Refresh the shared faction/director directory across all 35-member batches.", userScoped: false },
]
type AutomationInsights = { totalRuns: number; succeededRuns: number; failedRuns: number; partialRuns: number; runningRuns: number; completedRuns: number; successRate: number | null; avgDurationSeconds: number | null; companiesFailed: number; alertsCreated: number; latestRunAt?: string | null; recurringFailures: Array<{ errorSummary: string; occurrences: number }> }
type AuditEvent = { id: number; actorPlayerId: string; actorPlayerName: string; action: string; targetType?: string | null; targetId?: string | null; outcome: string; summary: string; createdAt: string; details?: unknown }
type MemberDetail = { member: AdminMember & { disabledAt?: string | null }; connections: { companies: Array<{ companyId: string; companyName?: string | null; companyType?: string | null; lastFour?: string; keyUpdatedAt?: string; fetchedAt?: string | null }>; loginKeySaved: boolean; legacyCompanyKeySaved: boolean }; history: { companySnapshots: number; directorSnapshots: number; pageRecords: number; financialRecords: number } }
type AdminPrivateLiveFreshness = "fresh" | "ageing" | "stale" | "no_capture"
type AdminPrivateLiveConnection = {
  playerId: string
  playerName: string
  includeNetworth: boolean
  lastValidatedAt: string | null
  lastAttemptAt: string | null
  lastCollectedAt: string | null
  snapshotCapturedAt: string | null
  ageMinutes: number | null
  freshness: AdminPrivateLiveFreshness
  lastError: string | null
}
type AdminPrivateLivePayload = {
  generatedAt: string
  collectionMode: "owner_triggered"
  freshnessPolicy: { freshThroughMinutes: number; ageingThroughMinutes: number }
  summary: { connectedCount: number; freshCount: number; ageingCount: number; staleCount: number; noCaptureCount: number; errorCount: number }
  connections: AdminPrivateLiveConnection[]
  truncated: boolean
}
type AdminDataGovernanceMember = {
  playerId: string
  playerName: string
  consentVersion: string | null
  policyVersion: string | null
  policyAcknowledgedAt: string | null
  preferencesUpdatedAt: string | null
  historicalCollectionEnabled: number
  primaryKeySaved: number
  secondaryCompanyKeyCount: number
  shareHalloweenHistory: number
  sharePrivateLive: number
  shareNetworth: number
  halloweenKeyConnected: number
  christmasTownKeyConnected: number
  gymTrainingKeyConnected: number
  halloweenJobStatus: string | null
  halloweenJobYear: number | null
  halloweenPagesCollected: number | null
  halloweenLogsCollected: number | null
  halloweenStoredLogs: number
  christmasTownJobStatus: string | null
  christmasTownJobYear: number | null
  christmasTownPagesCollected: number | null
  christmasTownLogsCollected: number | null
  christmasTownStoredLogs: number
  gymTrainingJobStatus: string | null
  gymTrainingPagesCollected: number | null
  gymTrainingLogsCollected: number | null
  gymTrainingStoredLogs: number
}
type AdminDataGovernancePayload = {
  currentPolicyVersion: string
  consentVersion: string
  sharedServiceKeyConfigured: boolean
  summary: Record<string, unknown>
  members: AdminDataGovernanceMember[]
  total: number
  limit: number
  truncated: boolean
  generatedAt: string
}
type DataGovernanceFilter = "all" | "policy-review" | "history-enabled" | "sharing-enabled" | "collection-errors"

type Props = { apiBase: string; sessionToken: string; playerId: string; playerName: string }

async function adminFetch<T>(apiBase: string, token: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  })
  const payload = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>
  if (!response.ok) throw new Error(payload.error || `Administration request failed (${response.status}).`)
  return payload as T
}

function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function prettyDate(value?: string | null) {
  if (!value) return "Never"
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })
}

function prettyWeeklyBoundaryDate(value?: string | null) {
  if (!value) return "Never"
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat("en-US", { timeZone: "Etc/GMT+5", dateStyle: "medium", timeStyle: "short" }).format(parsed) + " EST"
}

function prettyStatus(value: string) { return value.replaceAll("-", " ").replaceAll(".", " · ") }

function formatDuration(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—"
  if (seconds < 60) return `${Math.round(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

function runDuration(run: AutomationRun) {
  if (!run.finishedAt) return run.status === "running" ? "In progress" : "—"
  const started = Date.parse(run.startedAt)
  const finished = Date.parse(run.finishedAt)
  return Number.isFinite(started) && Number.isFinite(finished) ? formatDuration(Math.max(0, (finished - started) / 1000)) : "—"
}

export function AdminPanel({ apiBase, sessionToken, playerId, playerName }: Props) {
  const [tab, setTab] = useState<AdminTab>("overview")
  const [actionsArmed, setActionsArmed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [overview, setOverview] = useState<Record<string, unknown> | null>(null)
  const [portalFeatureSignals, setPortalFeatureSignals] = useState<PortalFeatureSignals>()
  const [members, setMembers] = useState<AdminMember[]>([])
  const [administrators, setAdministrators] = useState<Administrator[]>([])
  const [administratorPlayerId, setAdministratorPlayerId] = useState("")
  const [administratorBusy, setAdministratorBusy] = useState(false)
  const [memberTotal, setMemberTotal] = useState(0)
  const [memberQuery, setMemberQuery] = useState("")
  const [memberSearch, setMemberSearch] = useState("")
  const [selectedMemberId, setSelectedMemberId] = useState("")
  const [memberDetail, setMemberDetail] = useState<MemberDetail | null>(null)
  const [privateLiveDiagnostics, setPrivateLiveDiagnostics] = useState<AdminPrivateLivePayload | null>(null)
  const [privateLiveDiagnosticsLoading, setPrivateLiveDiagnosticsLoading] = useState(false)
  const [privateLiveDiagnosticsError, setPrivateLiveDiagnosticsError] = useState("")
  const [dataGovernance, setDataGovernance] = useState<AdminDataGovernancePayload | null>(null)
  const [dataGovernanceLoading, setDataGovernanceLoading] = useState(false)
  const [dataGovernanceError, setDataGovernanceError] = useState("")
  const [dataGovernanceQuery, setDataGovernanceQuery] = useState("")
  const [dataGovernanceFilter, setDataGovernanceFilter] = useState<DataGovernanceFilter>("all")
  const [jobs, setJobs] = useState<AdminJob[]>([])
  const [refreshEndpoints, setRefreshEndpoints] = useState<AdminRefreshEndpoint[]>(["company-profile", "company-employees", "company-stock"])
  const [refreshScope, setRefreshScope] = useState<AdminRefreshScope>("all")
  const [refreshMemberSearchInput, setRefreshMemberSearchInput] = useState("")
  const [refreshMemberSearch, setRefreshMemberSearch] = useState("")
  const [refreshCandidates, setRefreshCandidates] = useState<AdminMember[]>([])
  const [refreshCandidateTotal, setRefreshCandidateTotal] = useState(0)
  const [refreshMemberOffset, setRefreshMemberOffset] = useState(0)
  const [refreshSelectedUserIds, setRefreshSelectedUserIds] = useState<string[]>([])
  const [refreshCandidatesLoading, setRefreshCandidatesLoading] = useState(false)
  const [endpointRefreshBusy, setEndpointRefreshBusy] = useState(false)
  const [automationRuns, setAutomationRuns] = useState<AutomationRun[]>([])
  const [automationInsights, setAutomationInsights] = useState<AutomationInsights | null>(null)
  const [automationRange, setAutomationRange] = useState<AutomationRange>("30")
  const [automationStatusFilter, setAutomationStatusFilter] = useState<AutomationStatusFilter>("all")
  const [settings, setSettings] = useState<AdminSettings>({ maintenanceMode: false, manualRefreshEnabled: true, historyImportEnabled: true })
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [historySummary, setHistorySummary] = useState<Record<string, unknown> | null>(null)
  const [audit, setAudit] = useState<AuditEvent[]>([])
  const [weeklyBoundaries, setWeeklyBoundaries] = useState<AdminWeeklyBoundary[]>([])
  const [weeklyBoundariesLoading, setWeeklyBoundariesLoading] = useState(false)
  const [weeklyBoundaryRecoveryBusy, setWeeklyBoundaryRecoveryBusy] = useState("")
  const [historyTarget, setHistoryTarget] = useState("")
  const [restoreFile, setRestoreFile] = useState<File | null>(null)
  const [restorePreview, setRestorePreview] = useState<{ counts?: Record<string, number>; warnings?: string[]; exportedAt?: string; targetPlayerId?: string } | null>(null)
  const [historyBusy, setHistoryBusy] = useState(false)

  const selectedMember = useMemo(() => members.find((m) => m.playerId === selectedMemberId) ?? null, [members, selectedMemberId])
  const filteredGovernanceMembers = useMemo(() => {
    const rows = dataGovernance?.members ?? []
    const currentPolicy = dataGovernance?.currentPolicyVersion
    return rows.filter((member) => {
      const hasSharing = Number(member.shareHalloweenHistory) === 1
        || Number(member.sharePrivateLive) === 1
        || Number(member.shareNetworth) === 1
      const hasCollectionError = [member.halloweenJobStatus, member.christmasTownJobStatus, member.gymTrainingJobStatus]
        .some((status) => status === "failed")
      switch (dataGovernanceFilter) {
        case "policy-review": return !member.policyVersion || member.policyVersion !== currentPolicy
        case "history-enabled": return Number(member.historicalCollectionEnabled) === 1
        case "sharing-enabled": return hasSharing
        case "collection-errors": return hasCollectionError
        default: return true
      }
    })
  }, [dataGovernance?.members, dataGovernance?.currentPolicyVersion, dataGovernanceFilter])
  const refreshAll = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const [o, m, j, s, h, a] = await Promise.all([
        adminFetch<{ metrics: Record<string, unknown>; recentActivity?: AuditEvent[] }>(apiBase, sessionToken, "/api/admin/overview"),
        adminFetch<{ members: AdminMember[]; total: number }>(apiBase, sessionToken, "/api/admin/members?limit=50"),
        adminFetch<{ jobs: AdminJob[] }>(apiBase, sessionToken, "/api/admin/jobs?limit=30"),
        adminFetch<{ settings: AdminSettings }>(apiBase, sessionToken, "/api/admin/settings"),
        adminFetch<{ stats: Record<string, unknown>; latestCompanySnapshot?: string | null }>(apiBase, sessionToken, "/api/admin/history/summary"),
        adminFetch<{ events: AuditEvent[] }>(apiBase, sessionToken, "/api/admin/audit?limit=50"),
      ])
      setOverview(o)
      setMembers(m.members || [])
      setMemberTotal(m.total || 0)
      setJobs(j.jobs || [])
      setSettings(s.settings || { maintenanceMode: false, manualRefreshEnabled: true, historyImportEnabled: true })
      setSettingsDirty(false)
      setHistorySummary(h)
      setAudit(a.events || [])
      setSelectedMemberId((current) => current || m.members?.[0]?.playerId || "")
      setHistoryTarget((current) => current || m.members?.[0]?.playerId || "")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load administration data.")
    } finally { setLoading(false) }
  }, [apiBase, sessionToken])

  const loadPortalFeatureSignals = useCallback(async () => {
    try {
      const payload = await adminFetch<{ featureHealth?: PortalFeatureSignals }>(apiBase, sessionToken, "/api/organization/context")
      setPortalFeatureSignals(payload.featureHealth)
    } catch {
      setPortalFeatureSignals(undefined)
    }
  }, [apiBase, sessionToken])

  useEffect(() => {
    if (tab === "portal-features") void loadPortalFeatureSignals()
  }, [tab, loadPortalFeatureSignals])

  const loadMemberDetail = useCallback(async (id: string) => {
    setSelectedMemberId(id)
    setError("")
    try { setMemberDetail(await adminFetch<MemberDetail>(apiBase, sessionToken, `/api/admin/members/${encodeURIComponent(id)}`)) }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load member details."); setMemberDetail(null) }
  }, [apiBase, sessionToken])

const loadPrivateLiveDiagnostics = useCallback(async () => {
    setPrivateLiveDiagnosticsLoading(true)
    setPrivateLiveDiagnosticsError("")
    try {
      const payload = await adminFetch<AdminPrivateLivePayload>(apiBase, sessionToken, "/api/admin/private-live")
      setPrivateLiveDiagnostics(payload)
    } catch (caught) {
      setPrivateLiveDiagnosticsError(caught instanceof Error ? caught.message : "Could not load private-live diagnostics.")
      setPrivateLiveDiagnostics(null)
    } finally { setPrivateLiveDiagnosticsLoading(false) }
  }, [apiBase, sessionToken])

  const loadDataGovernance = useCallback(async (query: string) => {
    setDataGovernanceLoading(true)
    setDataGovernanceError("")
    try {
      const payload = await adminFetch<AdminDataGovernancePayload>(
        apiBase,
        sessionToken,
        `/api/admin/data-governance?limit=200&q=${encodeURIComponent(query)}`,
      )
      setDataGovernance(payload)
    } catch (caught) {
      setDataGovernanceError(caught instanceof Error ? caught.message : "Could not load data governance diagnostics.")
      setDataGovernance(null)
    } finally { setDataGovernanceLoading(false) }
  }, [apiBase, sessionToken])

  const loadJobs = useCallback(async () => {
    try {
      const payload = await adminFetch<{ jobs: AdminJob[] }>(apiBase, sessionToken, "/api/admin/jobs?limit=30")
      setJobs(payload.jobs || [])
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load job status.") }
  }, [apiBase, sessionToken])

  const loadAutomationRuns = useCallback(async () => {
    try {
      const payload = await adminFetch<{ runs: AutomationRun[]; insights: AutomationInsights }>(apiBase, sessionToken, `/api/admin/automation/runs?limit=100&days=${automationRange}`)
      setAutomationRuns(payload.runs || [])
      setAutomationInsights(payload.insights || null)
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load automation insights.") }
  }, [apiBase, sessionToken, automationRange])

  const loadRefreshCandidates = useCallback(async (query: string, offset: number) => {
    setRefreshCandidatesLoading(true)
    try {
      const payload = await adminFetch<{ members: AdminMember[]; total: number }>(apiBase, sessionToken, `/api/admin/members?limit=50&offset=${offset}&q=${encodeURIComponent(query)}`)
      setRefreshCandidates(payload.members || [])
      setRefreshCandidateTotal(payload.total || 0)
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load refresh targets.") }
    finally { setRefreshCandidatesLoading(false) }
  }, [apiBase, sessionToken])

  const loadMembers = useCallback(async (query: string) => {
    setError("")
    try {
      const payload = await adminFetch<{ members: AdminMember[]; total: number }>(apiBase, sessionToken, `/api/admin/members?limit=50&q=${encodeURIComponent(query)}`)
      setMembers(payload.members || [])
      setMemberTotal(payload.total || 0)
      if (!payload.members?.some((member) => member.playerId === selectedMemberId)) {
        setSelectedMemberId(payload.members?.[0]?.playerId || "")
        setMemberDetail(null)
      }
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not search members.") }
  }, [apiBase, sessionToken, selectedMemberId])

  useEffect(() => { void refreshAll() }, [refreshAll])
  useEffect(() => { if (tab === "administrators") void loadAdministrators() }, [tab])
  useEffect(() => { if (tab === "private-live") void loadPrivateLiveDiagnostics() }, [tab, loadPrivateLiveDiagnostics])
  useEffect(() => { if (tab === "data-governance") void loadDataGovernance("") }, [tab, loadDataGovernance])
  useEffect(() => { if (tab === "weekly-boundaries") void loadWeeklyBoundaries() }, [tab])
  useEffect(() => { if (tab === "operations") void loadAutomationRuns() }, [tab, loadAutomationRuns])
  useEffect(() => { if (tab === "operations") void loadRefreshCandidates(refreshMemberSearch, refreshMemberOffset) }, [tab, loadRefreshCandidates, refreshMemberSearch, refreshMemberOffset])
  useEffect(() => {
    if (!selectedMemberId || !members.some((m) => m.playerId === selectedMemberId)) return
    void loadMemberDetail(selectedMemberId)
  }, [selectedMemberId, members, loadMemberDetail])
  useEffect(() => {
    if (!jobs.some((job) => job.status === "queued" || job.status === "running")) return
    const timer = window.setInterval(() => { void loadJobs() }, 5000)
    return () => window.clearInterval(timer)
  }, [jobs, loadJobs])

  function unlockActions() {
    if (!actionsArmed && !window.confirm("Enable administrative actions for this panel session? This allows connection repairs, account access changes, refresh jobs, settings changes, data exports, and history restores.")) return
    setActionsArmed((value) => !value)
  }

  async function changeMemberStatus(member: AdminMember) {
    if (!actionsArmed) return
    const disabling = !member.disabled
    const reason = disabling ? (window.prompt(`Reason for disabling ${member.playerName}'s dashboard access?`, "Administrative access change") || "").trim() : ""
    if (disabling && !window.confirm(`Disable ${member.playerName} (#${member.playerId}) and revoke active sessions? Their saved data will be retained.`)) return
    try {
      setError(""); setNotice("")
      await adminFetch(apiBase, sessionToken, `/api/admin/members/${encodeURIComponent(member.playerId)}/status`, { method: "POST", body: JSON.stringify({ disabled: disabling, reason }) })
      setNotice(disabling ? `${member.playerName}'s access was disabled and sessions were revoked.` : `${member.playerName}'s dashboard access was restored.`)
      await refreshAll()
      await loadMemberDetail(member.playerId)
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not update member access.") }
  }

  async function connectionAction(member: AdminMember, action: "test" | "repair") {
    if (!actionsArmed) return
    if (action === "repair" && !window.confirm(`Attempt to repair ${member.playerName}'s saved company connection using their already-encrypted credentials? No key will be displayed or requested.`)) return
    try {
      setError(""); setNotice("")
      const detail = memberDetail?.member.playerId === member.playerId ? memberDetail : null
      const companyId = detail?.connections.companies?.[0]?.companyId || member.companyId || undefined
      const payload = await adminFetch<{ companyName?: string; companyId?: string; employeesAvailable?: boolean; stockAvailable?: boolean; repaired?: boolean }>(apiBase, sessionToken, `/api/admin/members/${encodeURIComponent(member.playerId)}/connection-${action}`, { method: "POST", body: JSON.stringify(companyId ? { companyId } : {}) })
      setNotice(`${action === "repair" ? "Connection repaired" : "Connection test passed"}: ${payload.companyName || `Company #${payload.companyId}`} (${payload.companyId}).`)
      await refreshAll()
      await loadMemberDetail(member.playerId)
    } catch (caught) { setError(caught instanceof Error ? caught.message : `Could not ${action} this connection.`) }
  }

  async function queueJob(jobType: "global-refresh" | "company-refresh", member?: AdminMember) {
    if (!actionsArmed) return
    if (jobType === "global-refresh" && !window.confirm("Queue a global refresh of connected company profiles and the next faction-directory batch? Torn API rate limits still apply.")) return
    const companyId = member && memberDetail?.member.playerId === member.playerId ? memberDetail?.connections.companies?.[0]?.companyId || member.companyId : member?.companyId
    if (jobType === "company-refresh" && (!member || !companyId || !window.confirm(`Refresh ${member.playerName}'s ${member.companyName || `company #${companyId}`} data now?`))) return
    try {
      setError(""); setNotice("")
      const payload = await adminFetch<{ jobId: string; status: string }>(apiBase, sessionToken, "/api/admin/jobs", { method: "POST", body: JSON.stringify({ jobType, ...(member ? { targetPlayerId: member.playerId, targetCompanyId: companyId } : {}) }) })
      setNotice(`Refresh job ${payload.jobId} was queued.`)
      setTab("operations")
      await loadJobs()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not queue the refresh.") }
  }

  async function queueEndpointRefresh() {
    if (!actionsArmed || endpointRefreshBusy || !settings.manualRefreshEnabled) return
    if (!refreshEndpoints.length) { setError("Select at least one endpoint to refresh."); return }
    const usesUserScope = REFRESH_ENDPOINT_OPTIONS.some((option) => option.userScoped && refreshEndpoints.includes(option.value))
    if (usesUserScope && refreshScope === "selected" && refreshSelectedUserIds.length === 0) {
      setError("Select at least one dashboard user, or switch the scope to all connected users.")
      return
    }
    if (usesUserScope && refreshScope === "selected" && refreshSelectedUserIds.length > 100) {
      setError("A job can target at most 100 users. Remove some selections or queue another job.")
      return
    }
    const endpointSummary = REFRESH_ENDPOINT_OPTIONS.filter((option) => refreshEndpoints.includes(option.value)).map((option) => option.label).join(", ")
    const targetSummary = usesUserScope ? (refreshScope === "all" ? "all dashboard users with saved company API connections" : refreshSelectedUserIds.length + " selected dashboard users") : "shared/global data only"
    if (!window.confirm("Run a live endpoint refresh?\n\nEndpoints: " + endpointSummary + "\nScope: " + targetSummary + "\n\nThis updates current dashboard data only. It will not create historical snapshots or call /company/snapshot.")) return
    try {
      setEndpointRefreshBusy(true); setError(""); setNotice("")
      const payload = await adminFetch<{ jobId: string; status: string }>(apiBase, sessionToken, "/api/admin/jobs", {
        method: "POST",
        body: JSON.stringify({
          jobType: "endpoint-refresh",
          endpoints: refreshEndpoints,
          scope: usesUserScope ? refreshScope : "all",
          targetPlayerIds: usesUserScope && refreshScope === "selected" ? refreshSelectedUserIds : [],
        }),
      })
      setNotice("Endpoint refresh job " + payload.jobId + " was queued.")
      setTab("operations")
      await loadJobs()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not queue the endpoint refresh.") }
    finally { setEndpointRefreshBusy(false) }
  }

  async function saveSettings() {
    if (!actionsArmed || !settingsDirty) return
    if (settings.maintenanceMode && !window.confirm("Enable maintenance mode? Non-administrator accounts will be blocked from dashboard API access until you turn it off.")) return
    try {
      setError(""); setNotice("")
      const payload = await adminFetch<{ settings: AdminSettings; changed: string[] }>(apiBase, sessionToken, "/api/admin/settings", { method: "POST", body: JSON.stringify({ settings }) })
      setSettings(payload.settings)
      setSettingsDirty(false)
      setNotice(`Saved settings: ${(payload.changed || []).join(", ") || "no changes"}.`)
      await refreshAll()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save global settings.") }
  }

  async function exportMemberBackup() {
    if (!actionsArmed || !historyTarget) return
    try {
      setHistoryBusy(true); setError(""); setNotice("")
      const backup = await adminFetch<Record<string, unknown>>(apiBase, sessionToken, `/api/admin/history/backup?playerId=${encodeURIComponent(historyTarget)}`)
      downloadJson(`ncd-admin-backup-${historyTarget}.json`, backup)
      setNotice(`Backup exported for Torn ID ${historyTarget}. API credentials and sessions are excluded.`)
      await loadAudit()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not export this member backup.") }
    finally { setHistoryBusy(false) }
  }

  async function previewRestore() {
    if (!actionsArmed || !restoreFile || !historyTarget) return
    try {
      setHistoryBusy(true); setError(""); setNotice("")
      const fileText = await restoreFile.text()
      JSON.parse(fileText)
      const preview = await adminFetch<{ counts?: Record<string, number>; warnings?: string[]; targetPlayerId?: string }>(apiBase, sessionToken, `/api/admin/history/restore?playerId=${encodeURIComponent(historyTarget)}&preview=1`, { method: "POST", body: fileText })
      setRestorePreview({ ...preview, exportedAt: restoreFile.lastModified ? new Date(restoreFile.lastModified).toISOString() : undefined })
      setNotice("Backup passed the server-side format and owner checks. Review the counts before applying it.")
    } catch (caught) { setRestorePreview(null); setError(caught instanceof Error ? caught.message : "Could not validate this backup.") }
    finally { setHistoryBusy(false) }
  }

  async function applyRestore() {
    if (!actionsArmed || !restoreFile || !historyTarget || !restorePreview) return
    if (!window.confirm(`Apply this backup to Torn ID ${historyTarget}? Existing records will be merged, not deleted. Credentials and sessions will not be restored.`)) return
    try {
      setHistoryBusy(true); setError(""); setNotice("")
      const fileText = await restoreFile.text()
      const payload = await adminFetch<{ counts?: Record<string, number>; message?: string }>(apiBase, sessionToken, `/api/admin/history/restore?playerId=${encodeURIComponent(historyTarget)}`, { method: "POST", headers: { "x-admin-confirm-restore": "yes" }, body: fileText })
      setNotice(payload.message || "History backup restored.")
      setRestorePreview(null); setRestoreFile(null)
      await refreshAll(); await loadAudit()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not restore this backup.") }
    finally { setHistoryBusy(false) }
  }

  async function loadWeeklyBoundaries() {
    setWeeklyBoundariesLoading(true)
    try {
      const payload = await adminFetch<{ generatedAt: string; windowStartAt: string; boundaries: AdminWeeklyBoundary[] }>(apiBase, sessionToken, "/api/admin/faction/weekly-boundaries?limit=12")
      setWeeklyBoundaries(payload.boundaries || [])
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load Sunday boundary diagnostics.") }
    finally { setWeeklyBoundariesLoading(false) }
  }

  async function recoverWeeklyBoundary(boundary: AdminWeeklyBoundary) {
    if (!actionsArmed || weeklyBoundaryRecoveryBusy || !boundary.recoverable) return
    const collectionNames = boundary.boundaryExists
      ? boundary.recoveryCollections.map((kind) => kind === "personalstats" ? "public personal stats" : "gym-energy").join(" and ")
      : "both weekly baseline collections"
    const detail = boundary.boundaryExists
      ? "Retry " + collectionNames + " using the existing frozen member cohort. Captures will keep their actual timestamps and may be marked late."
      : "Create and queue both weekly captures for the known membership cohort. This is only available within 24 hours of the boundary."
    if (!window.confirm("Recover the weekly boundary " + prettyWeeklyBoundaryDate(boundary.boundaryAt) + "?\\n\\n" + detail + "\\n\\nFinalized weekly reports are protected and will not be changed.")) return
    try {
      setWeeklyBoundaryRecoveryBusy(boundary.boundaryAt); setError(""); setNotice("")
      const payload = await adminFetch<{ created: boolean; queued?: Array<{ collection: string; runId: string }>; queuedCollections?: string[]; skipped?: Array<{ collection: string; reason: string }> }>(apiBase, sessionToken, "/api/admin/faction/weekly-boundaries/recover", {
        method: "POST",
        body: JSON.stringify({ boundaryAt: boundary.boundaryAt, ...(boundary.boundaryExists ? { collections: boundary.recoveryCollections } : {}) }),
      })
      const queued = payload.queued?.map((item) => item.collection).join(", ") || payload.queuedCollections?.join(", ") || "both collections"
      setNotice((payload.created ? "Created missing Sunday boundary. " : "Queued recovery for " + queued + ". ") + "Refresh diagnostics to follow actual capture progress.")
      await Promise.all([loadWeeklyBoundaries(), loadAudit()])
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not recover the Sunday boundary.") }
    finally { setWeeklyBoundaryRecoveryBusy("") }
  }

  async function loadAudit() {
    try { const payload = await adminFetch<{ events: AuditEvent[] }>(apiBase, sessionToken, "/api/admin/audit?limit=50"); setAudit(payload.events || []) }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load audit records.") }
  }
  async function loadHistorySummary() {
    try {
      const payload = await adminFetch<{ stats: Record<string, unknown>; latestCompanySnapshot?: string | null }>(apiBase, sessionToken, "/api/admin/history/summary")
      setHistorySummary(payload)
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load history coverage.") }
  }
  async function loadAdministrators() {
    try {
      const payload = await adminFetch<{ administrators: Administrator[] }>(apiBase, sessionToken, "/api/admin/administrators")
      setAdministrators(payload.administrators || [])
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load administrator roles.") }
  }
  async function changeAdministratorRole(action: "grant" | "revoke", target?: Administrator) {
    if (!actionsArmed || administratorBusy) return
    const targetId = action === "grant" ? administratorPlayerId.trim() : target?.playerId || ""
    if (!/^\d{1,20}$/.test(targetId)) { setError("Enter a valid Torn player ID."); return }
    const targetName = target?.playerName || `Torn ID #${targetId}`
    const confirmed = window.confirm(action === "grant"
      ? `Grant administrator privileges to ${targetName}? The player must already have a registered Naughty Souls member account.`
      : `Revoke administrator privileges from ${targetName}? Their current sessions will remain signed in, but admin endpoints will reject access immediately.`)
    if (!confirmed) return
    try {
      setAdministratorBusy(true); setError(""); setNotice("")
      await adminFetch(apiBase, sessionToken, `/api/admin/administrators/${action}`, { method: "POST", body: JSON.stringify({ playerId: targetId }) })
      setNotice(action === "grant" ? `Administrator privileges granted to ${targetName}.` : `Administrator privileges revoked from ${targetName}.`)
      setAdministratorPlayerId("")
      await Promise.all([loadAdministrators(), loadAudit()])
    } catch (caught) { setError(caught instanceof Error ? caught.message : `Could not ${action} administrator privileges.`) }
    finally { setAdministratorBusy(false) }
  }

  const metrics = (overview?.metrics || {}) as Record<string, unknown>
  const historyStats = (historySummary?.stats || {}) as Record<string, unknown>
  const filteredAutomationRuns = useMemo(() => automationStatusFilter === "all" ? automationRuns : automationRuns.filter((run) => run.status === automationStatusFilter), [automationRuns, automationStatusFilter])
  const tabGroups: Array<{ label: string; items: Array<{ key: AdminTab; label: string; icon: string }> }> = [
    { label: "Workspace", items: [
      { key: "overview", label: "Overview", icon: "◫" },
      { key: "portal-features", label: "Portal Features", icon: "▦" },
    ] },
    { label: "Organization", items: [
      { key: "organizations", label: "Organizations & APIs", icon: "♜" },
      { key: "members", label: "Members", icon: "♙" },
      { key: "data-governance", label: "Data & Consent", icon: "◈" },
    ] },
    { label: "Operations", items: [
      { key: "private-live", label: "Private Live", icon: "◉" },
      { key: "operations", label: "Operations", icon: "↻" },
      { key: "weekly-boundaries", label: "Weekly Boundaries", icon: "◷" },
    ] },
    { label: "Platform controls", items: [
      { key: "administrators", label: "Global Administrators", icon: "♛" },
      { key: "history", label: "History & Backups", icon: "▤" },
      { key: "settings", label: "Global Settings", icon: "⚙" },
      { key: "audit", label: "Audit Log", icon: "≡" },
    ] },
  ]

  return <div className="admin-console">
    <section className="admin-control-bar">
      <div><span className="admin-secure-pill"><span /> ADMINISTRATOR VERIFIED</span><p>Signed in as <strong>{playerName || "SharpSplinter"}</strong> · Torn ID {playerId}</p></div>
      <button type="button" className={actionsArmed ? "admin-mode-button armed" : "admin-mode-button"} onClick={unlockActions}>{actionsArmed ? "Return to read-only" : "Enable admin actions"}</button>
    </section>
    {!actionsArmed && <p className="admin-readonly-note"><strong>Read-only mode.</strong> Inspect diagnostics and audit records safely. Enable admin actions to change settings, repair connections, queue jobs, export backups, or restore history.</p>}
    {actionsArmed && <p className="admin-armed-note"><strong>Administrative actions enabled for this panel session.</strong> High-impact actions still require confirmation.</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <div className="admin-notice" role="status">{notice}</div>}
    <nav className="admin-tab-groups" aria-label="Administration sections">
      {tabGroups.map(group => <section className="admin-tab-group" key={group.label}>
        <h2>{group.label}</h2>
        <div>{group.items.map(item => <button key={item.key} type="button" aria-current={tab === item.key ? "page" : undefined} className={tab === item.key ? "admin-tab active" : "admin-tab"} onClick={() => setTab(item.key)}><span aria-hidden="true">{item.icon}</span>{item.label}</button>)}</div>
      </section>)}
    </nav>

    {tab === "portal-features" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Portal feature inventory</h2><p>Review every current module, data boundary, tenant limitation, platform control, and tracked roadmap item. Runtime readiness is shown for your active faction.</p></div></div>
      <PortalFeatureCatalog signals={portalFeatureSignals} />
    </div>}

    {tab === "organizations" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Organization & faction integrations</h2><p>Configure faction or alliance ownership, link sister factions, and maintain encrypted server-side Torn and TornStats credentials. Organization roles do not grant global platform administration.</p></div></div>
      <OrganizationAdminPanel apiBase={apiBase} sessionToken={sessionToken} playerId={playerId} playerName={playerName} embedded />
    </div>}

    {tab === "overview" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>System overview</h2><p>Operational health and data coverage across the dashboard.</p></div><button type="button" className="secondary-button" onClick={() => void refreshAll()} disabled={loading}>{loading ? "Refreshing…" : "Refresh status ↻"}</button></div>
      <div className="admin-metric-grid">{[
        ["Dashboard members", metrics.members], ["Saved companies", metrics.companies], ["Company credentials", metrics.companyKeys], ["Company snapshots", metrics.companySnapshots], ["Director history points", metrics.directorSnapshots], ["Disabled accounts", metrics.disabledMembers], ["Active jobs", metrics.activeJobs], ["Failed jobs", metrics.failedJobs],
      ].map(([label, value]) => <article className="admin-metric-card" key={String(label)}><small>{String(label)}</small><strong>{value == null ? "—" : Number(value).toLocaleString()}</strong></article>)}</div>
      <div className="admin-two-column"><section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Storage freshness</h3><p>Latest successful company profile stored in D1.</p></div></div><strong className="admin-freshness-value">{prettyDate(metrics.latestCompanyRefresh as string | null)}</strong><p className="field-hint">Most recent company snapshot: {prettyDate(historySummary?.latestCompanySnapshot as string | null)}.</p><p className="field-hint">API health endpoint and database health are verified by separate server checks; these timestamps reflect saved dashboard data.</p></section><section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Recent activity</h3><p>Latest administration events.</p></div><button className="text-button" type="button" onClick={() => setTab("audit")}>Open audit log →</button></div>{(overview?.recentActivity as AuditEvent[] || []).length ? <div className="admin-activity-list">{(overview?.recentActivity as AuditEvent[] || []).map((item) => <div key={item.id} className="admin-activity-row"><span className={`admin-outcome ${item.outcome}`}>{item.outcome}</span><div><strong>{item.summary}</strong><small>{item.actorPlayerName} · {prettyDate(item.createdAt)}</small></div></div>)}</div> : <div className="empty-state">No administrative events recorded yet.</div>}</section></div>
    </div>}

    {tab === "members" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Member management</h2><p>{memberTotal.toLocaleString()} dashboard accounts. Disabling access revokes active sessions and preserves saved history.</p></div><button className="secondary-button" type="button" onClick={() => void loadMembers(memberQuery)}>Reload members</button></div>
      <form className="admin-search-row" onSubmit={(event) => { event.preventDefault(); setMemberSearch(memberQuery); void loadMembers(memberQuery) }}><input value={memberQuery} onChange={(event) => setMemberQuery(event.target.value)} placeholder="Search Torn name, ID, or company" aria-label="Search dashboard members" /><button className="primary-button" type="submit">Search</button></form>
      <div className="admin-members-layout"><section className="panel admin-subpanel"><div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>MEMBER</th><th>COMPANY</th><th>CONNECTION</th><th>ACCESS</th><th>ACTIONS</th></tr></thead><tbody>{members.map((member) => <tr key={member.playerId} className={selectedMemberId === member.playerId ? "selected" : ""}><td><button type="button" className="admin-member-link" onClick={() => void loadMemberDetail(member.playerId)}><strong>{member.playerName}</strong><small>#{member.playerId}</small></button></td><td>{member.companyName || "—"}<small className="admin-cell-subtitle">{member.companyType || "Company not connected"}{member.companyTypeId ? ` · type ${member.companyTypeId}` : ""}</small></td><td><span className={member.companyKeyCount > 0 ? "admin-status good" : member.loginKeySaved ? "admin-status warning" : "admin-status neutral"}>{member.companyKeyCount > 0 ? `${member.companyKeyCount} company key(s)` : member.loginKeySaved ? "Login key only" : "No key"}</span><small className="admin-cell-subtitle">{member.snapshotCount} snapshots</small></td><td><span className={member.disabled ? "admin-status danger" : "admin-status good"}>{member.disabled ? "Disabled" : "Active"}</span></td><td><div className="admin-row-actions"><button type="button" className="text-button" onClick={() => void loadMemberDetail(member.playerId)}>Details</button><button type="button" className="text-button" disabled={!actionsArmed || member.playerId === "351311"} onClick={() => void changeMemberStatus(member)}>{member.disabled ? "Restore" : "Disable"}</button></div></td></tr>)}</tbody></table></div>{!members.length && <div className="empty-state">No matching members were found.</div>}</section>
        <aside className="panel admin-subpanel admin-member-detail"><div className="panel-heading"><div><h3>{memberDetail?.member.playerName || selectedMember?.playerName || "Member details"}</h3><p>{memberDetail ? `Torn ID ${memberDetail.member.playerId}` : "Select a member from the directory."}</p></div></div>
          {memberDetail ? <><div className="admin-detail-facts"><span><small>LOGIN KEY</small><strong>{memberDetail.connections.loginKeySaved ? "Saved" : "Missing"}</strong></span><span><small>COMPANY KEY</small><strong>{memberDetail.connections.companies.length || 0}</strong></span><span><small>COMPANY HISTORY</small><strong>{memberDetail.history.companySnapshots.toLocaleString()}</strong></span><span><small>DIRECTOR HISTORY</small><strong>{memberDetail.history.directorSnapshots.toLocaleString()}</strong></span></div><div className="admin-connection-list">{memberDetail.connections.companies.length ? memberDetail.connections.companies.map((company) => <div key={company.companyId}><strong>{company.companyName || `Company #${company.companyId}`}</strong><small>{company.companyType || "Unknown type"} · #{company.companyId}</small><small>Key updated {prettyDate(company.keyUpdatedAt)} · Snapshot {prettyDate(company.fetchedAt)}</small></div>) : <div className="empty-state">No per-company key is saved. A repair can test the already-encrypted login credential.</div>}</div><div className="admin-detail-actions"><button type="button" className="secondary-button" disabled={!actionsArmed} onClick={() => void connectionAction(memberDetail.member, "test")}>Test connection</button><button type="button" className="primary-button" disabled={!actionsArmed} onClick={() => void connectionAction(memberDetail.member, "repair")}>Repair connection</button><button type="button" className="secondary-button" disabled={!actionsArmed || !(memberDetail.connections.companies?.[0]?.companyId || selectedMember?.companyId)} onClick={() => void queueJob("company-refresh", selectedMember ? { ...selectedMember, companyId: memberDetail.connections.companies?.[0]?.companyId || selectedMember.companyId, companyName: memberDetail.connections.companies?.[0]?.companyName || selectedMember.companyName, companyType: memberDetail.connections.companies?.[0]?.companyType || selectedMember.companyType } : memberDetail.member)}>Refresh company</button></div><p className="field-hint">Credentials are tested server-side. The panel never displays or requests stored API keys.</p></> : <div className="empty-state">Choose a member to inspect connection status and saved history.</div>}
        </aside>
      </div>
    </div>}

    {tab === "private-live" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Private-live diagnostics</h2><p>Operational freshness and sanitized errors for members who explicitly opted in to faction sharing. Refreshes are owner-triggered, not scheduled.</p></div><button type="button" className="secondary-button" onClick={() => void loadPrivateLiveDiagnostics()} disabled={privateLiveDiagnosticsLoading}>{privateLiveDiagnosticsLoading ? "Loading…" : "Refresh diagnostics ↻"}</button></div>
      {privateLiveDiagnosticsError && <div className="error-banner" role="alert">{privateLiveDiagnosticsError}</div>}
      <p className="admin-readonly-note"><strong>Privacy boundary.</strong> This view contains timestamps, consented selection flags and sanitized errors only. Private bars, cooldowns, networth values and API credentials remain owner-only.</p>
      {privateLiveDiagnostics && <div className="admin-metric-grid">
        {[
          ["Connected opt-ins", privateLiveDiagnostics.summary.connectedCount],
          ["Fresh · 15m or less", privateLiveDiagnostics.summary.freshCount],
          ["Ageing · 15–60m", privateLiveDiagnostics.summary.ageingCount],
          ["Stale · over 60m", privateLiveDiagnostics.summary.staleCount],
          ["No successful snapshot", privateLiveDiagnostics.summary.noCaptureCount],
          ["Last error recorded", privateLiveDiagnostics.summary.errorCount],
        ].map(([label, value]) => <article className="admin-metric-card" key={String(label)}><small>{String(label)}</small><strong>{Number(value ?? 0).toLocaleString()}</strong></article>)}
      </div>}
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Opted-in member connections</h3><p>Freshness is measured from the most recent successful private-live snapshot. Age alone does not indicate a failed collector.</p></div><span className="count-chip">{privateLiveDiagnostics?.summary.connectedCount ?? 0} connected</span></div>
        {privateLiveDiagnosticsLoading && !privateLiveDiagnostics ? <div className="empty-state">Loading private-live connection metadata…</div> : privateLiveDiagnostics?.connections.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable private-live diagnostics table"><table className="admin-table">
          <thead><tr><th>MEMBER</th><th>SNAPSHOT FRESHNESS</th><th>LAST ATTEMPT</th><th>LAST VALIDATED</th><th>NETWORTH OPT-IN</th><th>LAST ERROR</th></tr></thead>
          <tbody>{privateLiveDiagnostics.connections.map(connection => {
            const statusClass = connection.freshness === "fresh" ? "good" : connection.freshness === "ageing" ? "warning" : connection.freshness === "stale" ? "danger" : "neutral"
            const statusLabel = connection.freshness === "fresh" ? "Fresh" : connection.freshness === "ageing" ? "Ageing" : connection.freshness === "stale" ? "Stale" : "No snapshot"
            const ageLabel = connection.ageMinutes === null ? "No successful capture" : connection.ageMinutes < 1 ? "Under 1 minute" : formatDuration(connection.ageMinutes * 60) + " ago"
            return <tr key={connection.playerId}>
              <td><strong>{connection.playerName}</strong><small>#{connection.playerId}</small></td>
              <td><span className={"admin-status " + statusClass}>{statusLabel}</span><small>{ageLabel}</small><small>{prettyDate(connection.snapshotCapturedAt)}</small></td>
              <td>{prettyDate(connection.lastAttemptAt)}</td>
              <td>{prettyDate(connection.lastValidatedAt)}</td>
              <td><span className={"admin-status " + (connection.includeNetworth ? "good" : "neutral")}>{connection.includeNetworth ? "Enabled" : "Off"}</span></td>
              <td>{connection.lastError ? <><span className="admin-status danger">Error</span><small>{connection.lastError}</small></> : <span className="field-hint">No recorded error</span>}</td>
            </tr>
          })}</tbody>
        </table></div> : <div className="empty-state">No current faction members have opted in to private-live sharing.</div>}
        {privateLiveDiagnostics?.truncated && <p className="field-hint">Showing the 200 most recently attempted connections. Narrowing by member is not available in this read-only summary.</p>}
        {privateLiveDiagnostics && <p className="field-hint">Generated {prettyDate(privateLiveDiagnostics.generatedAt)} · freshness thresholds: fresh through {privateLiveDiagnostics.freshnessPolicy.freshThroughMinutes} minutes, ageing through {privateLiveDiagnostics.freshnessPolicy.ageingThroughMinutes} minutes. Collection mode: member-triggered.</p>}
      </section>
    </div>}
    {tab === "data-governance" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Data & consent governance</h2><p>Central policy status, independent sharing choices, and private historical-collection progress across Naughty Family accounts.</p></div><button type="button" className="secondary-button" onClick={() => void loadDataGovernance(dataGovernanceQuery)} disabled={dataGovernanceLoading}>{dataGovernanceLoading ? "Refreshing…" : "Refresh governance ↻"}</button></div>
      <p className="admin-readonly-note"><strong>Privacy boundary.</strong> This is an operational metadata view. It does not expose API keys, key suffixes, private bars, networth values, or raw event logs. Historical collection consent is separate from Halloween sharing; Christmas Town and Gym Training archives remain member-private.</p>
      {dataGovernanceError && <div className="error-banner" role="alert">{dataGovernanceError}</div>}
      {dataGovernance && <>
        <div className="admin-metric-grid">
          {[
            ["Dashboard members", dataGovernance.total],
            ["Policy review required", dataGovernance.summary.policyReviewRequired],
            ["Current policy accepted", dataGovernance.summary.currentPolicyAccepted],
            ["Historical collection opt-ins", dataGovernance.summary.historicalCollectionOptIns],
            ["Halloween sharing opt-ins", dataGovernance.summary.halloweenSharingOptIns],
            ["Private-live sharing opt-ins", dataGovernance.summary.privateLiveSharingOptIns],
            ["Detailed networth opt-ins", dataGovernance.summary.networthSharingOptIns],
            ["Halloween key connections", dataGovernance.summary.halloweenKeyConnections],
            ["Christmas Town key connections", dataGovernance.summary.christmasTownKeyConnections],
            ["Halloween archive logs", dataGovernance.summary.halloweenStoredLogs],
            ["Christmas Town archive logs", dataGovernance.summary.christmasTownStoredLogs],
            ["Gym Training connections", dataGovernance.summary.gymTrainingKeyConnections],
            ["Gym Training logs stored", dataGovernance.summary.gymTrainingStoredLogs],
            ["Shared market prices cached", dataGovernance.summary.sharedMarketPriceCacheItems],
          ].map(([label, value]) => <article className="admin-metric-card" key={String(label)}><small>{String(label)}</small><strong>{value == null ? "—" : Number(value).toLocaleString()}</strong></article>)}
        </div>
        <div className="admin-two-column">
          <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Shared-data service</h3><p>Market-price and faction-wide data use the Worker-owned service credential, never a member key.</p></div><span className={dataGovernance.sharedServiceKeyConfigured ? "admin-status good" : "admin-status danger"}>{dataGovernance.sharedServiceKeyConfigured ? "Service key configured" : "Service key missing"}</span></div><p className="field-hint">Shared market-price cache items: {Number(dataGovernance.summary.sharedMarketPriceCacheItems ?? 0).toLocaleString()}. The credential itself is never returned to the browser.</p></section>
          <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Historical collection queue</h3><p>Queued, running, and failed jobs by member-private collector.</p></div></div><div className="admin-activity-list">
            <div className="admin-activity-row"><strong>Halloween</strong><span>Queued {Number(dataGovernance.summary.halloweenQueuedJobs ?? 0)} · Running {Number(dataGovernance.summary.halloweenRunningJobs ?? 0)} · Failed {Number(dataGovernance.summary.halloweenFailedJobs ?? 0)}</span></div>
            <div className="admin-activity-row"><strong>Christmas Town</strong><span>Queued {Number(dataGovernance.summary.christmasTownQueuedJobs ?? 0)} · Running {Number(dataGovernance.summary.christmasTownRunningJobs ?? 0)} · Failed {Number(dataGovernance.summary.christmasTownFailedJobs ?? 0)}</span></div>
            <div className="admin-activity-row"><strong>Gym Training</strong><span>Queued {Number(dataGovernance.summary.gymTrainingQueuedJobs ?? 0)} · Running {Number(dataGovernance.summary.gymTrainingRunningJobs ?? 0)} · Failed {Number(dataGovernance.summary.gymTrainingFailedJobs ?? 0)}</span></div>
          </div></section>
        </div>
      </>}
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Member policy and collection status</h3><p>Showing {filteredGovernanceMembers.length.toLocaleString()} of {(dataGovernance?.total ?? 0).toLocaleString()} matched accounts{dataGovernance?.truncated ? " · result capped at 200; search to narrow the list" : ""}.</p></div></div>
        <form className="admin-search-row" onSubmit={(event) => { event.preventDefault(); void loadDataGovernance(dataGovernanceQuery) }}>
          <input value={dataGovernanceQuery} onChange={(event) => setDataGovernanceQuery(event.target.value)} placeholder="Search member name or Torn ID" aria-label="Search data governance members" />
          <select value={dataGovernanceFilter} onChange={(event) => setDataGovernanceFilter(event.target.value as DataGovernanceFilter)} aria-label="Filter data governance members">
            <option value="all">All accounts</option>
            <option value="policy-review">Policy review required</option>
            <option value="history-enabled">Historical collection enabled</option>
            <option value="sharing-enabled">Any sharing enabled</option>
            <option value="collection-errors">Collection errors</option>
          </select>
          <button className="primary-button" type="submit" disabled={dataGovernanceLoading}>{dataGovernanceLoading ? "Searching…" : "Search"}</button>
        </form>
        {dataGovernanceLoading && !dataGovernance ? <div className="empty-state">Loading policy and collection metadata…</div> : filteredGovernanceMembers.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable member data governance table"><table className="admin-table">
          <thead><tr><th>MEMBER</th><th>POLICY</th><th>COLLECTION</th><th>SHARING</th><th>KEY CONNECTIONS</th><th>HISTORICAL ARCHIVE / LATEST JOB</th></tr></thead>
          <tbody>{filteredGovernanceMembers.map((member) => {
            const policyCurrent = member.policyVersion === dataGovernance?.currentPolicyVersion
            const collectionEnabled = Number(member.historicalCollectionEnabled) === 1
            const halloweenSharing = Number(member.shareHalloweenHistory) === 1
            const privateLiveSharing = Number(member.sharePrivateLive) === 1
            const networthSharing = Number(member.shareNetworth) === 1
            return <tr key={member.playerId}>
              <td><strong>{member.playerName}</strong><small>#{member.playerId}</small><small>Updated {prettyDate(member.preferencesUpdatedAt)}</small></td>
              <td><span className={policyCurrent ? "admin-status good" : "admin-status warning"}>{policyCurrent ? "Current policy" : "Review required"}</span><small>{member.policyVersion || "No acknowledgement"}</small><small>{prettyDate(member.policyAcknowledgedAt)}</small></td>
              <td><span className={collectionEnabled ? "admin-status good" : "admin-status neutral"}>{collectionEnabled ? "Opted in" : "Off"}</span><small>Central member choice</small></td>
              <td><small>Halloween {halloweenSharing ? "shared" : "private"}</small><small>Private live {privateLiveSharing ? "shared" : "private"}</small><small>Networth {networthSharing ? "shared" : "private"}</small></td>
              <td><small>Primary portal key {Number(member.primaryKeySaved) === 1 ? "saved" : "not saved"}</small><small>Secondary company keys {Number(member.secondaryCompanyKeyCount ?? 0)}</small><small>Halloween {Number(member.halloweenKeyConnected) === 1 ? "connected" : "not connected"}</small><small>Christmas Town {Number(member.christmasTownKeyConnected) === 1 ? "connected" : "not connected"}</small><small>Gym Training {Number(member.gymTrainingKeyConnected) === 1 ? "connected" : "not connected"}</small></td>
              <td><small>Halloween {member.halloweenJobStatus ? prettyStatus(member.halloweenJobStatus) : "no job"}{member.halloweenJobYear ? ` · ${member.halloweenJobYear}` : ""} · last job {Number(member.halloweenLogsCollected ?? 0)} logs / {Number(member.halloweenPagesCollected ?? 0)} pages · {Number(member.halloweenStoredLogs ?? 0)} archived</small><small>Christmas Town {member.christmasTownJobStatus ? prettyStatus(member.christmasTownJobStatus) : "no job"}{member.christmasTownJobYear ? ` · ${member.christmasTownJobYear}` : ""} · last job {Number(member.christmasTownLogsCollected ?? 0)} logs / {Number(member.christmasTownPagesCollected ?? 0)} pages · {Number(member.christmasTownStoredLogs ?? 0)} archived</small><small>Gym Training {member.gymTrainingJobStatus ? prettyStatus(member.gymTrainingJobStatus) : "no job"} · last job {Number(member.gymTrainingLogsCollected ?? 0)} logs / {Number(member.gymTrainingPagesCollected ?? 0)} pages · {Number(member.gymTrainingStoredLogs ?? 0)} archived</small></td>
            </tr>
          })}</tbody></table></div> : <div className="empty-state">{dataGovernanceLoading ? "Loading member governance…" : dataGovernanceError ? "Governance data could not be loaded." : "No accounts match this filter. Try another search or filter."}</div>}
      </section>
      <p className="field-hint">Collector connection flags indicate validated feature connection metadata only. They do not prove ongoing Torn availability or reveal credentials. Job status and stored-record counts are informational and do not grant access to member-private records.</p>
    </div>}
    {tab === "administrators" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Administrator management</h2><p>Privileges are attached to a verified Torn player ID and checked by the Worker on every administration request.</p></div><button type="button" className="secondary-button" onClick={() => void loadAdministrators()}>Refresh roles ↻</button></div>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Grant administrator access</h3><p>Enter the Torn ID of a player who has already signed in and verified Naughty Souls membership. Administrators never handle another member's API keys.</p></div></div>
        <form className="admin-search-row" onSubmit={(event) => { event.preventDefault(); void changeAdministratorRole("grant") }}>
          <input inputMode="numeric" value={administratorPlayerId} onChange={(event) => setAdministratorPlayerId(event.target.value.replace(/[^0-9]/g, "").slice(0, 20))} placeholder="Torn player ID" aria-label="Torn player ID to grant administrator access" disabled={!actionsArmed || administratorBusy} />
          <button className="primary-button" type="submit" disabled={!actionsArmed || administratorBusy || !administratorPlayerId.trim()}>{administratorBusy ? "Saving…" : "Grant administrator"}</button>
        </form>
        <p className="field-hint">Only a registered, non-suspended member account can receive the role. The grant is recorded in the audit log.</p>
      </section>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Role registry</h3><p>Active roles and retained revocation history.</p></div><span className="count-chip">{administrators.filter((admin) => !admin.revokedAt).length} active</span></div>
        {administrators.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>ADMINISTRATOR</th><th>GRANTED BY</th><th>GRANTED</th><th>STATUS / REVOKED</th><th>ACTIONS</th></tr></thead><tbody>{administrators.map((admin) => <tr key={admin.playerId}><td><strong>{admin.playerName}</strong><small>#{admin.playerId}</small></td><td>{admin.builtIn ? "Built-in" : admin.grantedByName || `#${admin.grantedBy}`}</td><td>{admin.grantedAt ? prettyDate(admin.grantedAt) : "—"}</td><td>{!admin.builtIn && admin.revokedAt ? <><span className="admin-status danger">Revoked</span><small>{admin.revokedByName || (admin.revokedBy ? `#${admin.revokedBy}` : "Unknown")} · {prettyDate(admin.revokedAt)}</small></> : <span className="admin-status good">{admin.builtIn ? "Always active" : "Active"}</span>}</td><td>{admin.builtIn ? <span className="field-hint">Protected built-in administrator</span> : admin.revokedAt ? <span className="field-hint">Retained in history</span> : admin.playerId === playerId ? <span className="field-hint">Current account</span> : <button type="button" className="text-button" disabled={!actionsArmed || administratorBusy} onClick={() => void changeAdministratorRole("revoke", admin)}>Revoke access</button>}</td></tr>)}</tbody></table></div> : <div className="empty-state">No administrator roles were returned.</div>}
      </section>
    </div>}
    {tab === "operations" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Refresh and maintenance jobs</h2><p>Jobs are tracked in D1, prevent equivalent concurrent requests, and report final outcomes.</p></div><button type="button" className="secondary-button" onClick={() => void loadJobs()}>Refresh job list ↻</button></div>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Admin endpoint refresh</h3><p>Select the live Torn endpoints and exactly which dashboard users should receive the refresh.</p></div><span className={settings.manualRefreshEnabled ? "admin-status good" : "admin-status danger"}>{settings.manualRefreshEnabled ? "Enabled by policy" : "Disabled by policy"}</span></div>
        <div className="admin-refresh-endpoint-grid">{REFRESH_ENDPOINT_OPTIONS.map((option) => <label className="admin-refresh-endpoint-option" key={option.value}>
          <span><strong>{option.label}</strong><small>{option.endpoint}</small><small>{option.description}</small></span>
          <input type="checkbox" checked={refreshEndpoints.includes(option.value)} disabled={!actionsArmed || !settings.manualRefreshEnabled || endpointRefreshBusy} onChange={(event) => setRefreshEndpoints((current) => event.target.checked ? [...current, option.value] : current.filter((value) => value !== option.value))} />
        </label>)}</div>
        <div className="admin-detail-actions"><span className="field-hint">Selected endpoints: {refreshEndpoints.length}/{REFRESH_ENDPOINT_OPTIONS.length}</span><button type="button" className="text-button" disabled={!actionsArmed || endpointRefreshBusy} onClick={() => setRefreshEndpoints(REFRESH_ENDPOINT_OPTIONS.map((option) => option.value))}>Select all endpoints</button><button type="button" className="text-button" disabled={!actionsArmed || endpointRefreshBusy || !refreshEndpoints.length} onClick={() => setRefreshEndpoints([])}>Clear</button></div>
        <div className="admin-insight-subheading"><h4>Target dashboard users</h4><p>Applies to company profile, employee, and stock refreshes. Shared/global refreshes run once independently of user scope.</p></div>
        <div className="admin-detail-actions">
          <label className="admin-inline-choice"><input type="radio" name="admin-refresh-scope" value="all" checked={refreshScope === "all"} disabled={!actionsArmed || endpointRefreshBusy} onChange={() => setRefreshScope("all")} /> All connected dashboard users</label>
          <label className="admin-inline-choice"><input type="radio" name="admin-refresh-scope" value="selected" checked={refreshScope === "selected"} disabled={!actionsArmed || endpointRefreshBusy} onChange={() => setRefreshScope("selected")} /> Select users</label>
        </div>
        {refreshScope === "selected" && REFRESH_ENDPOINT_OPTIONS.some((option) => option.userScoped && refreshEndpoints.includes(option.value)) && <div className="admin-refresh-user-picker">
          <form className="admin-search-row" onSubmit={(event) => { event.preventDefault(); const query = refreshMemberSearchInput.trim(); setRefreshMemberSearch(query); setRefreshMemberOffset(0); void loadRefreshCandidates(query, 0) }}>
            <input value={refreshMemberSearchInput} onChange={(event) => setRefreshMemberSearchInput(event.target.value)} placeholder="Search user name or Torn ID" aria-label="Search refresh target users" />
            <button className="secondary-button" type="submit" disabled={refreshCandidatesLoading}>Search</button>
          </form>
          <div className="admin-detail-actions"><span className="field-hint">{refreshSelectedUserIds.length}/100 users selected · {refreshCandidateTotal.toLocaleString()} matches</span><button type="button" className="text-button" disabled={!actionsArmed || !refreshSelectedUserIds.length || endpointRefreshBusy} onClick={() => setRefreshSelectedUserIds([])}>Clear selection</button></div>
          {refreshCandidatesLoading ? <p className="field-hint">Loading users…</p> : <div className="admin-refresh-user-list">{refreshCandidates.map((member) => {
            const selected = refreshSelectedUserIds.includes(member.playerId)
            const noCompanyKey = member.companyKeyCount < 1
            return <label className="admin-setting-row" key={member.playerId}>
              <span><strong>{member.playerName}</strong><small>Torn ID #{member.playerId} · {member.companyKeyCount} saved company key(s){member.disabled ? " · access disabled" : ""}</small></span>
              <input type="checkbox" checked={selected} disabled={!actionsArmed || endpointRefreshBusy || noCompanyKey || (!selected && refreshSelectedUserIds.length >= 100)} onChange={(event) => setRefreshSelectedUserIds((current) => event.target.checked ? [...current, member.playerId].slice(-100) : current.filter((id) => id !== member.playerId))} />
            </label>
          })}{!refreshCandidates.length && <div className="empty-state">No dashboard users match this search.</div>}</div>}
          <div className="admin-detail-actions"><button type="button" className="secondary-button" disabled={refreshCandidatesLoading || refreshMemberOffset <= 0} onClick={() => setRefreshMemberOffset((offset) => Math.max(0, offset - 50))}>Previous</button><span className="field-hint">{refreshCandidateTotal ? refreshMemberOffset + 1 : 0}–{Math.min(refreshMemberOffset + refreshCandidates.length, refreshCandidateTotal)} of {refreshCandidateTotal}</span><button type="button" className="secondary-button" disabled={refreshCandidatesLoading || refreshMemberOffset + 50 >= refreshCandidateTotal} onClick={() => setRefreshMemberOffset((offset) => offset + 50)}>Next</button></div>
          <p className="field-hint">For per-company endpoints, only accounts with saved company API connections can be selected. Up to 100 users can be included in one job.</p>
        </div>}
        <p className="field-hint">These are live updates only. No daily history snapshots are added. Global type ranks and star-income buffers refresh daily from Torn's complete company CSV at 00:10 UTC; faction personal-stat and gym-energy windows close Sunday 19:10 fixed EST / Monday 00:10 UTC. Normal company profile/employee/stock collection remains daily at 18:10 UTC.</p>
        <button className="primary-button" type="button" disabled={!actionsArmed || !settings.manualRefreshEnabled || endpointRefreshBusy || !refreshEndpoints.length || (REFRESH_ENDPOINT_OPTIONS.some((option) => option.userScoped && refreshEndpoints.includes(option.value)) && refreshScope === "selected" && !refreshSelectedUserIds.length)} onClick={() => void queueEndpointRefresh()}>{endpointRefreshBusy ? "Queueing refresh…" : "Queue selected endpoint refresh ↻"}</button>
      </section>
      <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Manual refresh</h3><p>Refreshes connected company profiles and one faction-directory batch. Global star-income buffers are refreshed from Torn's complete daily company CSV at 00:10 UTC.</p></div><span className={settings.manualRefreshEnabled ? "admin-status good" : "admin-status danger"}>{settings.manualRefreshEnabled ? "Enabled by policy" : "Disabled by policy"}</span></div><button className="primary-button" type="button" disabled={!actionsArmed || !settings.manualRefreshEnabled} onClick={() => void queueJob("global-refresh")}>Queue global refresh ↻</button><p className="field-hint">Company-specific refresh is available from a member's detail panel. Work is performed server-side and does not depend on the browser remaining open.</p></section>
      <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Job history</h3><p>Most recent tracked jobs and failures.</p></div><span className="count-chip">{jobs.length} jobs</span></div>{jobs.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>JOB</th><th>TARGET</th><th>STATUS</th><th>CREATED</th><th>RESULT / ERROR</th></tr></thead><tbody>{jobs.map((job) => <tr key={job.jobId}><td><strong>{prettyStatus(job.jobType)}</strong><small>{job.jobId}</small></td><td>{job.refreshConfig ? <><strong>{job.refreshConfig.scope === "all" ? "All connected users" : `${job.refreshConfig.targetPlayerIds?.length || 0} selected user(s)`}</strong><small>{(job.refreshConfig.endpoints || []).map((endpoint) => REFRESH_ENDPOINT_OPTIONS.find((option) => option.value === endpoint)?.label || endpoint).join(", ")}</small></> : job.targetPlayerId ? `#${job.targetPlayerId}` : "Global"}{job.targetCompanyId ? <small>Company #{job.targetCompanyId}</small> : null}</td><td><span className={`admin-status ${job.status === "completed" ? "good" : job.status === "failed" ? "danger" : "warning"}`}>{job.status}</span></td><td>{prettyDate(job.createdAt)}</td><td>{job.errorMessage || (job.result && typeof job.result === "object" ? JSON.stringify(job.result) : job.status === "completed" ? "Completed" : "Waiting for result")}</td></tr>)}</tbody></table></div> : <div className="empty-state">No administrative jobs have been queued yet.</div>}</section>
      <section className="panel admin-subpanel admin-automation-insights">
        <div className="panel-heading"><div><h3>Automation Insights</h3><p>Execution reliability, runtime, and recurring failure patterns for scheduled Worker runs.</p></div><div className="admin-insight-controls"><label>Time window<select value={automationRange} onChange={(event) => setAutomationRange(event.target.value as AutomationRange)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option><option value="all">All time</option></select></label><label>Run status<select value={automationStatusFilter} onChange={(event) => setAutomationStatusFilter(event.target.value as AutomationStatusFilter)}><option value="all">All outcomes</option><option value="succeeded">Succeeded</option><option value="partial">Partial</option><option value="failed">Failed</option><option value="running">Running</option></select></label><button type="button" className="secondary-button" onClick={() => void loadAutomationRuns()}>Refresh insights ↻</button></div></div>
        <div className="admin-metric-grid admin-automation-metrics">
          <article className="admin-metric-card"><small>Success rate</small><strong>{automationInsights?.successRate == null ? "—" : `${automationInsights.successRate}%`}</strong><span className="admin-insight-footnote">Completed runs only</span></article>
          <article className="admin-metric-card"><small>Completed runs</small><strong>{automationInsights ? Number(automationInsights.completedRuns).toLocaleString() : "—"}</strong><span className="admin-insight-footnote">{automationInsights?.runningRuns ? `${automationInsights.runningRuns} currently running` : "Finished executions"}</span></article>
          <article className="admin-metric-card"><small>Failed / partial</small><strong className={(automationInsights?.failedRuns || automationInsights?.partialRuns) ? "admin-insight-warning" : ""}>{automationInsights ? (automationInsights.failedRuns + automationInsights.partialRuns).toLocaleString() : "—"}</strong><span className="admin-insight-footnote">{automationInsights ? `${automationInsights.failedRuns} failed · ${automationInsights.partialRuns} partial` : "Run outcomes"}</span></article>
          <article className="admin-metric-card"><small>Average duration</small><strong>{formatDuration(automationInsights?.avgDurationSeconds)}</strong><span className="admin-insight-footnote">Finished runs with timing data</span></article>
          <article className="admin-metric-card"><small>Company failures</small><strong>{automationInsights ? Number(automationInsights.companiesFailed).toLocaleString() : "—"}</strong><span className="admin-insight-footnote">Across the selected window</span></article>
          <article className="admin-metric-card"><small>Alerts generated</small><strong>{automationInsights ? Number(automationInsights.alertsCreated).toLocaleString() : "—"}</strong><span className="admin-insight-footnote">Alerts emitted by automation</span></article>
        </div>
        <div className="admin-insight-failures"><div className="admin-insight-subheading"><h4>Failure patterns</h4><p>Most common recorded error summaries in this time window.</p></div>{automationInsights?.recurringFailures?.length ? <div className="admin-failure-list">{automationInsights.recurringFailures.map((failure) => <article className="admin-failure-item" key={failure.errorSummary}><span className="admin-failure-count">{failure.occurrences}×</span><p>{failure.errorSummary}</p></article>)}</div> : <p className="admin-insight-empty">No recorded failure summaries for this time window.</p>}</div>
      </section>
      <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Scheduled automation runs</h3><p>Daily refresh, company-check outcomes, and alert evaluation history.</p></div><span className="count-chip">{filteredAutomationRuns.length} shown · {Number(automationInsights?.totalRuns ?? automationRuns.length).toLocaleString()} total</span></div>{filteredAutomationRuns.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>STARTED</th><th>TRIGGER</th><th>STATUS</th><th>DURATION</th><th>COMPANIES</th><th>ALERTS</th><th>SUMMARY</th></tr></thead><tbody>{filteredAutomationRuns.map((run) => <tr key={run.runId}><td>{prettyDate(run.startedAt)}</td><td>{prettyStatus(run.triggerName)}</td><td><span className={`admin-status ${run.status === "succeeded" ? "good" : run.status === "failed" ? "danger" : "warning"}`}>{run.status}</span></td><td>{runDuration(run)}</td><td>{run.companiesChecked} checked<small>{run.companiesFailed} failed</small></td><td>{run.alertsCreated}</td><td>{run.errorSummary || (run.finishedAt ? "Completed" : "Run in progress")}</td></tr>)}</tbody></table></div> : <div className="empty-state">{automationRuns.length ? "No runs match this status filter." : "No scheduled runs have been recorded for this time window yet."}</div>}{Number(automationInsights?.totalRuns ?? 0) > automationRuns.length && <p className="field-hint">Showing the latest {automationRuns.length} runs. Summary metrics include every run in the selected time window.</p>}</section>
    </div>}

    {tab === "history" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>History and backups</h2><p>Inspect record coverage, export a selected member's backup, or validate and restore a compatible backup.</p></div><button type="button" className="secondary-button" onClick={() => void loadHistorySummary()}>Reload coverage</button></div>
      <div className="admin-metric-grid admin-history-metrics">{[["Companies", historyStats.companies], ["Financial records", historyStats.financialRecords], ["Company snapshots", historyStats.companySnapshots], ["Director snapshots", historyStats.directorSnapshots], ["Page-data records", historyStats.pageRecords]].map(([label, value]) => <article className="admin-metric-card" key={String(label)}><small>{String(label)}</small><strong>{value == null ? "—" : Number(value).toLocaleString()}</strong></article>)}</div>
      <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Export member backup</h3><p>The JSON file contains saved company records, supported page data (including Dashboard Layout and private Training Calculator calibration), and historical snapshots. API credentials, sessions, and admin settings are excluded.</p></div></div><label className="admin-field-label" htmlFor="admin-history-target">Target dashboard member</label><select id="admin-history-target" value={historyTarget} onChange={(event) => { setHistoryTarget(event.target.value); setRestorePreview(null) }}><option value="">Select a member…</option>{members.map((member) => <option value={member.playerId} key={member.playerId}>{member.playerName} · #{member.playerId}</option>)}</select><button type="button" className="primary-button" disabled={!actionsArmed || historyBusy || !historyTarget} onClick={() => void exportMemberBackup()}>Export backup ↓</button></section>
      <section className="panel admin-subpanel"><div className="panel-heading"><div><h3>Restore from backup</h3><p>Restoration is limited to the member ID encoded in the backup. Preview counts first. The operation merges data and does not delete current records.</p></div><span className={settings.historyImportEnabled ? "admin-status good" : "admin-status danger"}>{settings.historyImportEnabled ? "Imports enabled" : "Imports disabled"}</span></div><label className="admin-field-label" htmlFor="admin-restore-file">Compatible admin backup or master dashboard backup (.json)</label><input id="admin-restore-file" type="file" accept="application/json,.json" disabled={!actionsArmed || !settings.historyImportEnabled || historyBusy} onChange={(event) => { setRestoreFile(event.target.files?.[0] || null); setRestorePreview(null) }} /><div className="admin-detail-actions"><button type="button" className="secondary-button" disabled={!actionsArmed || !settings.historyImportEnabled || historyBusy || !restoreFile || !historyTarget} onClick={() => void previewRestore()}>{historyBusy ? "Validating…" : "Validate & preview"}</button><button type="button" className="primary-button" disabled={!actionsArmed || !settings.historyImportEnabled || historyBusy || !restorePreview} onClick={() => void applyRestore()}>Apply restore</button></div>{restorePreview && <div className="admin-restore-preview"><strong>Server-side preflight passed for Torn ID {restorePreview.targetPlayerId || historyTarget}</strong><div className="admin-restore-counts">{Object.entries(restorePreview.counts || {}).map(([key, value]) => <span key={key}><small>{prettyStatus(key)}</small><strong>{value}</strong></span>)}</div><ul>{(restorePreview.warnings || []).map((warning) => <li key={warning}>{warning}</li>)}</ul></div>}</section>
    </div>}

    {tab === "settings" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Global dashboard settings</h2><p>Settings are validated server-side and kept separate from each member's personal sharing preferences.</p></div><button type="button" className="primary-button" disabled={!actionsArmed || !settingsDirty} onClick={() => void saveSettings()}>Save settings</button></div>
      <section className="panel admin-subpanel admin-settings-list">{[
        { key: "maintenanceMode" as const, title: "Maintenance mode", description: "Block non-administrator dashboard API access. The SharpSplinter admin account remains able to turn this off." },
        { key: "manualRefreshEnabled" as const, title: "Manual refresh operations", description: "Allow dashboard members to request their own refreshes and allow administrators to queue supported refresh jobs." },
        { key: "historyImportEnabled" as const, title: "History imports and restores", description: "Allow member history imports and administrative history restoration. Exporting backups remains a separate audited action." },
      ].map((item) => <label className="admin-setting-row" key={item.key}><span className="admin-toggle"><input type="checkbox" checked={settings[item.key]} disabled={!actionsArmed} onChange={(event) => { setSettings((current) => ({ ...current, [item.key]: event.target.checked })); setSettingsDirty(true) }} /><i /></span><span><strong>{item.title}</strong><small>{item.description}</small></span><em>{settings[item.key] ? "Enabled" : "Disabled"}</em></label>)}{settingsDirty && <p className="admin-armed-note">Unsaved settings changes. They do not take effect until you save.</p>}</section>
      <p className="field-hint">Global settings affect server behavior. Audit records track updates. Member-specific sharing settings and opt-in comparisons remain independent.</p>
    </div>}

    {tab === "weekly-boundaries" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Sunday boundary diagnostics</h2><p>Scheduled UTC captures, actual collection timestamps, queue state, and immutable report locks for the most recent 12 Sundays.</p></div><button type="button" className="secondary-button" onClick={() => void loadWeeklyBoundaries()} disabled={weeklyBoundariesLoading}>{weeklyBoundariesLoading ? "Refreshing…" : "Reload diagnostics ↻"}</button></div>
      <div className="admin-metric-grid">
        <article className="admin-metric-card"><small>BOUNDARIES CHECKED</small><strong>{weeklyBoundaries.length}</strong></article>
        <article className="admin-metric-card"><small>RECOVERABLE</small><strong>{weeklyBoundaries.filter((item) => item.recoverable).length}</strong></article>
        <article className="admin-metric-card"><small>FINALIZED / LOCKED</small><strong>{weeklyBoundaries.filter((item) => item.endingWeekReport || item.startingWeekReport).length}</strong></article>
      </div>
      <section className="panel admin-subpanel">
        <p className="field-hint">A missing boundary can only be created during the first 24 hours. Existing failed, partial, or stale runs can be retried for up to eight days using the original frozen cohort. Actual capture times remain visible as late when appropriate. Once either adjacent weekly report is finalized, recovery is blocked to protect its immutable results.</p>
        {weeklyBoundariesLoading && !weeklyBoundaries.length ? <div className="empty-state">Loading weekly boundary records…</div> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>WINDOW START · EST</th><th>STATS RUN</th><th>GYM ENERGY RUN</th><th>MEMBERS KNOWN</th><th>WEEKLY REPORTS</th><th>RECOVERY</th></tr></thead><tbody>
            {weeklyBoundaries.map((boundary) => {
              const runLabel = (run: AdminWeeklyRunDiagnostic | null) => !run ? "No run" : run.status + " · " + run.capturedMemberCount + "/" + Math.max(run.targetMemberCount, run.capturedMemberCount) + " captured · " + run.completeMemberCount + " complete"
              const captureLabel = (run: AdminWeeklyRunDiagnostic | null) => !run?.firstCapturedAt ? "No sample captured" : "First " + prettyDate(run.firstCapturedAt) + (run.lastCapturedAt && run.lastCapturedAt !== run.firstCapturedAt ? " · last " + prettyDate(run.lastCapturedAt) : "") + (run.timingDeviationSeconds === null ? "" : " · " + (run.timingDeviationSeconds >= 0 ? "+" : "") + Math.round(run.timingDeviationSeconds / 60) + "m")
              const reportLabel = [boundary.endingWeekReport, boundary.startingWeekReport].filter(Boolean).map((report) => report!.status + " · " + report!.weekStartAt.slice(0, 10)).join(" / ")
              return <tr key={boundary.boundaryAt}>
                <td><strong>{prettyWeeklyBoundaryDate(boundary.boundaryAt)}</strong><small>{boundary.status.replaceAll("_", " ")}</small></td>
                <td><span className={"admin-status " + (boundary.stats?.status === "completed" ? "good" : boundary.stats?.stale || boundary.stats?.status === "failed" ? "danger" : "warning")}>{runLabel(boundary.stats)}</span><small>{captureLabel(boundary.stats)}</small>{boundary.stats?.lastError && <small>{boundary.stats.lastError}</small>}</td>
                <td><span className={"admin-status " + (boundary.gymEnergy?.status === "completed" ? "good" : boundary.gymEnergy?.stale || boundary.gymEnergy?.status === "failed" ? "danger" : "warning")}>{runLabel(boundary.gymEnergy)}</span><small>{captureLabel(boundary.gymEnergy)}</small>{boundary.gymEnergy?.lastError && <small>{boundary.gymEnergy.lastError}</small>}</td>
                <td>{boundary.knownMemberCount.toLocaleString()}</td>
                <td>{reportLabel || "No adjacent finalized report"}</td>
                <td><button type="button" className="secondary-button" disabled={!actionsArmed || !boundary.recoverable || weeklyBoundaryRecoveryBusy === boundary.boundaryAt} onClick={() => void recoverWeeklyBoundary(boundary)}>{weeklyBoundaryRecoveryBusy === boundary.boundaryAt ? "Queueing…" : boundary.boundaryExists ? "Recover run" : "Create boundary"}</button><small>{boundary.recoveryReason || "No recovery required."}</small></td>
              </tr>
            })}
          </tbody></table></div>
        )}
        {!weeklyBoundariesLoading && !weeklyBoundaries.length && <div className="empty-state">No Sunday boundaries are available yet.</div>}
      </section>
    </div>}

    {tab === "audit" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h2>Administrative audit log</h2><p>Append-only through the dashboard. Records show actor, action, target, result, and timestamp.</p></div><button type="button" className="secondary-button" onClick={() => void loadAudit()}>Reload audit ↻</button></div>
      <section className="panel admin-subpanel"><div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable administration table"><table className="admin-table"><thead><tr><th>WHEN</th><th>ACTOR</th><th>ACTION</th><th>TARGET</th><th>OUTCOME</th><th>SUMMARY</th></tr></thead><tbody>{audit.map((event) => <tr key={event.id}><td>{prettyDate(event.createdAt)}</td><td>{event.actorPlayerName}<small>#{event.actorPlayerId}</small></td><td><code>{event.action}</code></td><td>{event.targetType ? `${event.targetType}${event.targetId ? ` · ${event.targetId}` : ""}` : "—"}</td><td><span className={`admin-status ${event.outcome === "succeeded" ? "good" : event.outcome === "failed" || event.outcome === "denied" ? "danger" : "warning"}`}>{event.outcome}</span></td><td>{event.summary}</td></tr>)}</tbody></table></div>{!audit.length && <div className="empty-state">No audit events have been recorded.</div>}</section>
    </div>}
  </div>
}

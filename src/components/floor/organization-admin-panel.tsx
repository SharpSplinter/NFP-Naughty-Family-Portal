import { useCallback, useEffect, useMemo, useState } from "react"
import { PortalFeatureCatalog, type PortalFeatureSignals } from "./portal-feature-catalog"

type OrganizationFaction = {
  factionId: string
  factionName: string
  relationship: "primary" | "sister"
  status: string
  addedAt?: string
  addedByName?: string | null
  rosterMembers?: number
  tornStatsSnapshots?: number
}
type OrganizationAdministrator = {
  playerId: string
  playerName: string
  role: "owner" | "admin"
  grantedAt?: string
  grantedByName?: string | null
}
type OrganizationContext = {
  setupRequired: boolean
  currentFaction: {
    factionId: string
    factionName: string
    signedInPlayerId?: string
    signedInPlayerName?: string
  }
  organization: {
    organizationId: string
    organizationName: string
    organizationType: "faction" | "alliance"
  } | null
  role: string | null
  canManage: boolean
  canExportData?: boolean
  exportScope?: "organization" | "faction" | null
  factionPosition?: string | null
  factions: OrganizationFaction[]
  administrators: OrganizationAdministrator[]
  featureHealth?: PortalFeatureSignals
}
type OrganizationCredential = {
  provider: "torn" | "tornstats"
  lastFour: string
  validationStatus: "valid" | "invalid" | "unavailable" | "disabled"
  lastValidatedAt: string | null
  lastError: string | null
  updatedAt: string
  inheritedFromFactionId?: string
}
type OrganizationMember = {
  playerId: string
  playerName: string
  factionId: string | null
  role: "owner" | "admin"
  grantedAt: string
  grantedByName: string | null
}
type Props = {
  apiBase: string
  sessionToken: string
  playerId: string
  playerName: string
  embedded?: boolean
  initialTab?: OrganizationTab
}

type OrganizationTab = "overview" | "factions" | "integrations" | "members" | "features" | "exports"

async function organizationFetch<T>(
  apiBase: string,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(apiBase + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + token,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  })
  const payload = await response.json().catch(() => ({})) as { error?: string } & Record<string, unknown>
  if (!response.ok) throw new Error(payload.error || "Organization administration request failed (" + response.status + ").")
  return payload as T
}

function formatOrganizationDate(value?: string | null): string {
  if (!value) return "Never"
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString()
}

function OrganizationStatus({ value }: { value: string }) {
  const good = value === "valid" || value === "active" || value === "available" || value === "complete"
  const bad = value === "invalid" || value === "disabled" || value === "removed" || value === "failed" || value === "stale"
  return <span className={"admin-status " + (good ? "good" : bad ? "danger" : "warning")}>{value.replaceAll("_", " ")}</span>
}

export function OrganizationAdminPanel({ apiBase, sessionToken, playerId, playerName, embedded = false, initialTab }: Props) {
  const [tab, setTab] = useState<OrganizationTab>(initialTab ?? "overview")
  const [context, setContext] = useState<OrganizationContext | null>(null)
  const [credentials, setCredentials] = useState<OrganizationCredential[]>([])
  const [members, setMembers] = useState<OrganizationMember[]>([])
  const [selectedFactionId, setSelectedFactionId] = useState("")
  const [organizationName, setOrganizationName] = useState("")
  const [organizationType, setOrganizationType] = useState<"faction" | "alliance">("faction")
  const [sisterFactionId, setSisterFactionId] = useState("")
  const [sisterFactionKey, setSisterFactionKey] = useState("")
  const [credentialProvider, setCredentialProvider] = useState<"torn" | "tornstats">("torn")
  const [credentialValue, setCredentialValue] = useState("")
  const [administratorPlayerId, setAdministratorPlayerId] = useState("")
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [exportFormat, setExportFormat] = useState<"json" | "csv">("json")
  const [exporting, setExporting] = useState(false)

  const activeFaction = useMemo(
    () => context?.factions.find((faction) => faction.factionId === selectedFactionId)
      ?? context?.factions.find((faction) => faction.factionId === context.currentFaction.factionId)
      ?? context?.factions[0]
      ?? null,
    [context, selectedFactionId],
  )

  const loadContext = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const payload = await organizationFetch<OrganizationContext>(apiBase, sessionToken, "/api/organization/context")
      setContext(payload)
      if (payload.organization) {
        setSelectedFactionId((current) => current || payload.currentFaction.factionId)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load your faction organization.")
      setContext(null)
    } finally {
      setLoading(false)
    }
  }, [apiBase, sessionToken])

  const loadCredentials = useCallback(async (factionId: string) => {
    if (!factionId || !context?.organization || !context.canManage) return
    try {
      const payload = await organizationFetch<{ credentials: OrganizationCredential[] }>(
        apiBase, sessionToken, "/api/organization/credentials?factionId=" + encodeURIComponent(factionId),
      )
      setCredentials(payload.credentials || [])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load integration status.")
    }
  }, [apiBase, sessionToken, context?.organization])

  const loadMembers = useCallback(async () => {
    try {
      const payload = await organizationFetch<{ members: OrganizationMember[] }>(
        apiBase, sessionToken, "/api/organization/members",
      )
      setMembers(payload.members || [])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load organization administrators.")
    }
  }, [apiBase, sessionToken])

  useEffect(() => { void loadContext() }, [loadContext])
  useEffect(() => {
    if (activeFaction && context?.canManage) void loadCredentials(activeFaction.factionId)
  }, [activeFaction?.factionId, context?.canManage, loadCredentials])
  useEffect(() => {
    if (tab === "members" && context?.organization) void loadMembers()
  }, [tab, context?.organization, loadMembers])

  async function bootstrapOrganization(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !organizationName.trim()) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(apiBase, sessionToken, "/api/organization/bootstrap", {
        method: "POST",
        body: JSON.stringify({ organizationName: organizationName.trim(), organizationType }),
      })
      setNotice("Organization initialized. Add the server-side API credentials for this faction to enable shared collection.")
      await loadContext()
      setTab("integrations")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not initialize this organization.")
    } finally { setSaving(false) }
  }

  async function addSisterFaction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !sisterFactionId.trim() || !sisterFactionKey.trim()) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(apiBase, sessionToken, "/api/organization/factions", {
        method: "POST",
        body: JSON.stringify({ factionId: sisterFactionId.trim(), tornApiKey: sisterFactionKey.trim() }),
      })
      setSisterFactionId("")
      setSisterFactionKey("")
      setNotice("Sister faction linked. Its Torn key was validated and encrypted on the server; the verified faction member was granted organization-admin access.")
      await loadContext()
      setSelectedFactionId(sisterFactionId.trim())
      setTab("integrations")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not link that sister faction.")
    } finally { setSaving(false) }
  }

  async function saveCredential(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activeFaction || saving || !credentialValue.trim()) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(apiBase, sessionToken, "/api/organization/credentials", {
        method: "POST",
        body: JSON.stringify({
          factionId: activeFaction.factionId,
          provider: credentialProvider,
          apiKey: credentialValue.trim(),
        }),
      })
      setCredentialValue("")
      setNotice((credentialProvider === "torn" ? "Torn API" : "TornStats") + " credential validated and encrypted for " + activeFaction.factionName + ".")
      await loadCredentials(activeFaction.factionId)
      await loadContext()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not validate this integration key.")
    } finally { setSaving(false) }
  }

  async function disableCredential(provider: "torn" | "tornstats") {
    if (!activeFaction || saving) return
    const label = provider === "torn" ? "Torn API" : "TornStats"
    if (!window.confirm("Disable the saved " + label + " credential for " + activeFaction.factionName + "? Scheduled collection using this credential will stop.")) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(
        apiBase, sessionToken,
        "/api/organization/credentials?factionId=" + encodeURIComponent(activeFaction.factionId) + "&provider=" + provider,
        { method: "DELETE" },
      )
      setNotice(label + " credential disabled.")
      await loadCredentials(activeFaction.factionId)
      await loadContext()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not disable this credential.")
    } finally { setSaving(false) }
  }

  async function removeSisterFaction(faction: OrganizationFaction) {
    if (saving || faction.relationship !== "sister") return
    if (!window.confirm("Remove " + faction.factionName + " from this organization? Its server-side credentials will be disabled. Historical snapshots will be retained.")) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(
        apiBase, sessionToken,
        "/api/organization/factions?factionId=" + encodeURIComponent(faction.factionId),
        { method: "DELETE" },
      )
      if (selectedFactionId === faction.factionId) setSelectedFactionId(context?.currentFaction.factionId || "")
      setNotice(faction.factionName + " was removed from the active organization roster. Historical data was retained.")
      await loadContext()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove this sister faction.")
    } finally { setSaving(false) }
  }

  async function grantAdministrator(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !administratorPlayerId.trim()) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(apiBase, sessionToken, "/api/organization/members/grant", {
        method: "POST",
        body: JSON.stringify({ playerId: administratorPlayerId.trim() }),
      })
      setAdministratorPlayerId("")
      setNotice("Organization administrator access granted.")
      await loadMembers()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not grant organization access.")
    } finally { setSaving(false) }
  }

  async function revokeAdministrator(member: OrganizationMember) {
    if (saving || member.role !== "admin") return
    if (!window.confirm("Revoke organization administration from " + member.playerName + "? Their faction membership and personal portal access are not changed.")) return
    setSaving(true); setError(""); setNotice("")
    try {
      await organizationFetch(apiBase, sessionToken, "/api/organization/members/revoke", {
        method: "POST",
        body: JSON.stringify({ playerId: member.playerId }),
      })
      setNotice("Organization administrator role revoked.")
      await loadMembers()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not revoke organization administration.")
    } finally { setSaving(false) }
  }

  if (loading && !context) {
    return <section className={embedded ? "admin-section-stack" : "admin-console"}>
      <div className="empty-state">Loading organization administration…</div>
    </section>
  }

  const exportOrganizationData = async () => {
    if (!context?.canExportData || exporting) return
    setExporting(true); setError(""); setNotice("")
    try {
      const response = await fetch(apiBase + "/api/organization/export?format=" + exportFormat, {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string }
        throw new Error(payload.error || "Could not export faction data (" + response.status + ").")
      }
      const blob = await response.blob()
      if (blob.size === 0) throw new Error("The export file was empty. Try again after refreshing organization data.")
      const disposition = response.headers.get("content-disposition") || ""
      const match = disposition.match(/filename="?([^";]+)"?/i)
      const filename = match?.[1] || "nfp-faction-data." + exportFormat
      const downloadUrl = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = downloadUrl
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
      setNotice((context.exportScope === "organization" ? "Organization" : "Faction") + " data exported as " + exportFormat.toUpperCase() + ".")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not export faction data.")
    } finally { setExporting(false) }
  }

  if (context?.setupRequired) {
    return <section className={embedded ? "admin-section-stack" : "admin-console"}>
      <div className="admin-section-heading">
        <div>
          <h2>Initialize your faction workspace</h2>
          <p>First-use setup is available to any current faction member whose Torn API key has faction API access. Torn verifies key ownership, current faction membership, and API permissions before creating the organization.</p>
        </div>
        <span className="admin-status warning">Setup required</span>
      </div>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <p className="admin-notice" role="status">{notice}</p>}
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>{context.currentFaction.factionName}</h3><p>Faction ID {context.currentFaction.factionId} · Signed in as {playerName || context.currentFaction.signedInPlayerName} · Torn ID {playerId}</p></div></div>
        <form className="admin-form-grid" onSubmit={bootstrapOrganization}>
          <label className="admin-field-label">Faction or alliance name<input value={organizationName} onChange={(event) => setOrganizationName(event.target.value)} maxLength={80} placeholder={context.currentFaction.factionName} required /></label>
          <label className="admin-field-label">Organization type<select value={organizationType} onChange={(event) => setOrganizationType(event.target.value as "faction" | "alliance")}><option value="faction">Single faction (can add sister factions later)</option><option value="alliance">Alliance</option></select></label>
          <p className="field-hint">No API key is displayed or returned by this setup. The server checks your saved member key’s Torn key-info permissions and confirms that it still belongs to this faction. A Leader title is not required when the key has faction API access. You can add separate server-side Torn and TornStats keys after initialization.</p>
          <button type="submit" className="primary-button" disabled={saving || !organizationName.trim()}>{saving ? "Verifying faction leadership…" : "Initialize organization"}</button>
        </form>
      </section>
    </section>
  }

  return <section className={embedded ? "admin-section-stack" : "admin-console"}>
    <div className="admin-section-heading">
      <div><h2>Organization administration</h2><p>{context?.organization?.organizationName} · {context?.organization?.organizationType === "alliance" ? "Alliance workspace" : "Faction workspace"} · {context?.role?.replaceAll("_", " ") || context?.factionPosition || "Member"}</p></div>
      <button type="button" className="secondary-button" onClick={() => void loadContext()} disabled={loading}>Refresh organization ↻</button>
    </div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <p className="admin-notice" role="status">{notice}</p>}
    <nav className="admin-tabs" aria-label="Organization administration sections">
      {(context?.canManage ? [
        ["overview", "Overview", "◫"],
        ["factions", "Factions & Sisters", "♜"],
        ["integrations", "API Connections", "⌁"],
        ["members", "Admins & Roles", "♛"],
        ["features", "Portal Features", "▦"],
        ...(context.canExportData ? [["exports", "Export Data", "⇩"] as [OrganizationTab, string, string]] : []),
      ] : context?.canExportData ? [
        ["exports", "Faction/Alliance Data Export", "⇩"] as [OrganizationTab, string, string],
      ] : []) .map(([key, label, icon]) =>
        <button key={key} type="button" aria-current={tab === key ? "page" : undefined} className={tab === key ? "admin-tab active" : "admin-tab"} onClick={() => setTab(key as OrganizationTab)}>
          <span aria-hidden="true">{icon}</span>{label}
        </button>,
      )}
    </nav>

    {tab === "overview" && context?.canManage && <div className="admin-section-stack">
      <div className="admin-metric-grid">
        <article className="admin-metric-card"><small>FACTIONS</small><strong>{context?.factions.length ?? 0}</strong></article>
        <article className="admin-metric-card"><small>ORGANIZATION ADMINS</small><strong>{context?.administrators.length ?? 0}</strong></article>
        <article className="admin-metric-card"><small>YOUR ACTIVE FACTION</small><strong>{context?.currentFaction.factionId ?? "—"}</strong></article>
        <article className="admin-metric-card"><small>YOUR ROLE</small><strong>{context?.role?.replaceAll("_", " ") ?? "Member"}</strong></article>
      </div>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>{context?.organization?.organizationName}</h3><p>{context?.organization?.organizationId} · Primary faction and sister factions share one organization boundary.</p></div><OrganizationStatus value={context?.organization?.organizationType || "faction"} /></div>
        <p className="field-hint">Organization admins can manage faction membership, configure server-owned API integrations, and view feature readiness. Global platform administration remains separate and is not granted by an organization role.</p>
      </section>
    </div>}

    {tab === "factions" && context?.canManage && <div className="admin-section-stack">
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Linked factions</h3><p>Each faction is independently verified and has its own server-side credential slots.</p></div><span className="count-chip">{context?.factions.length ?? 0} linked</span></div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Linked organization factions">
          <table className="admin-table"><thead><tr><th>FACTION</th><th>RELATIONSHIP</th><th>ROSTER</th><th>TORNSTATS SNAPSHOTS</th><th>ADDED</th><th>ACTION</th></tr></thead><tbody>
            {(context?.factions ?? []).map((faction) => <tr key={faction.factionId}>
              <td><strong>{faction.factionName}</strong><small>#{faction.factionId}</small></td>
              <td>{faction.relationship}</td>
              <td>{faction.rosterMembers ?? 0}</td>
              <td>{faction.tornStatsSnapshots ?? 0}</td>
              <td>{formatOrganizationDate(faction.addedAt)}</td>
              <td>{faction.relationship === "sister" ? <button type="button" className="text-button danger-text" disabled={saving || !context?.canManage} onClick={() => void removeSisterFaction(faction)}>Remove</button> : <span className="field-hint">Primary</span>}</td>
            </tr>)}
          </tbody></table>
        </div>
      </section>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Add a sister faction</h3><p>The submitted Torn key must belong to a current member of the target faction, report faction API access, and include the Faction Members selection. The verified key owner is added as an organization admin.</p></div></div>
        <form className="admin-form-grid" onSubmit={addSisterFaction}>
          <label className="admin-field-label">Sister faction ID<input inputMode="numeric" value={sisterFactionId} onChange={(event) => setSisterFactionId(event.target.value.replace(/\D/g, ""))} placeholder="Faction ID" required /></label>
          <label className="admin-field-label">Torn API key owned by a faction API-authorized member<input type="password" autoComplete="off" value={sisterFactionKey} onChange={(event) => setSisterFactionKey(event.target.value)} placeholder="Key owned by a member with faction API access" required /></label>
          <p className="field-hint">The key is used only for server-side validation and is stored encrypted as the target faction's Torn integration credential. It is never returned to the browser or logged.</p>
          <button type="submit" className="primary-button" disabled={saving || !sisterFactionId.trim() || !sisterFactionKey.trim()}>{saving ? "Validating faction…" : "Verify & link sister faction"}</button>
        </form>
      </section>
    </div>}

    {tab === "integrations" && context?.canManage && <div className="admin-section-stack">
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Faction integration credentials</h3><p>Choose the faction whose server-side Torn and TornStats credentials you want to configure.</p></div></div>
        <label className="admin-field-label">Faction<select value={activeFaction?.factionId ?? ""} onChange={(event) => setSelectedFactionId(event.target.value)}>{(context?.factions ?? []).map((faction) => <option key={faction.factionId} value={faction.factionId}>{faction.factionName} · #{faction.factionId}</option>)}</select></label>
        <div className="admin-metric-grid">
          {(["torn", "tornstats"] as const).map((provider) => {
            const saved = credentials.find((item) => item.provider === provider)
            return <article className="admin-metric-card" key={provider}>
              <small>{provider === "torn" ? "TORN API" : "TORNSTATS"}</small>
              <strong>{saved ? "•••• " + saved.lastFour : "Not configured"}</strong>
              <OrganizationStatus value={saved?.validationStatus ?? "not_configured"} />
              {saved?.inheritedFromFactionId
                ? <small>Using the alliance Main Faction Donor Key from faction #{saved.inheritedFromFactionId}. TornStats must have this sister faction connected to the Main Faction.</small>
                : <small>Validated: {formatOrganizationDate(saved?.lastValidatedAt)}</small>}
              {saved?.lastError && <small>{saved.lastError}</small>}
              {saved && !saved.inheritedFromFactionId && <button type="button" className="text-button danger-text" disabled={saving || !context?.canManage} onClick={() => void disableCredential(provider)}>Disable credential</button>}
            </article>
          })}
        </div>
      </section>
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Add or replace an integration key</h3><p>Keys are encrypted server-side. The browser only receives a masked four-character hint and validation status.</p></div></div>
        <form className="admin-form-grid" onSubmit={saveCredential}>
          <label className="admin-field-label">Provider<select value={credentialProvider} onChange={(event) => setCredentialProvider(event.target.value as "torn" | "tornstats")}><option value="torn">Torn API</option><option value="tornstats">TornStats API</option></select></label>
          <label className="admin-field-label">API key<input type="password" autoComplete="new-password" spellCheck={false} value={credentialValue} onChange={(event) => setCredentialValue(event.target.value)} placeholder={credentialProvider === "torn" ? "Faction service Torn key" : "TornStats API key"} required /></label>
          <p className="field-hint">{credentialProvider === "torn"
            ? "The Torn key must belong to a current member of the selected faction. Torn must confirm faction API access and the Faction Members selection before the encrypted key is saved for shared collection and targeted public-stat fallback."
            : context?.organization?.organizationType === "alliance"
              ? "The key is checked against the selected faction's spy/faction response and stored encrypted. If this is a sister faction, the Main Faction Donor Key is reused automatically when TornStats has the Main/Sister Faction alliance configured; otherwise save a separate key for this faction."
              : "The TornStats key is checked against the selected faction's spy/faction response, then stored encrypted for server-side collection."}</p>
          <button type="submit" className="primary-button" disabled={saving || !activeFaction || !context?.canManage || !credentialValue.trim()}>{saving ? "Validating & encrypting…" : "Validate & save " + (credentialProvider === "torn" ? "Torn API" : "TornStats") + " key"}</button>
        </form>
      </section>
    </div>}

    {tab === "members" && context?.canManage && <div className="admin-section-stack">
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Organization administrators</h3><p>Grant admin access only to players who have signed in with their own Torn API key. NFP checks their current faction membership with Torn when you grant access; their faction must be linked to this organization. Sister-faction leaders are added automatically when their faction is linked.</p></div></div>
        <form className="admin-detail-actions" onSubmit={grantAdministrator}>
          <label className="admin-field-label">Torn player ID<input inputMode="numeric" value={administratorPlayerId} onChange={(event) => setAdministratorPlayerId(event.target.value.replace(/\D/g, ""))} placeholder="Player ID" required /></label>
          <button type="submit" className="secondary-button" disabled={saving || !context?.canManage || !administratorPlayerId.trim()}>Grant organization admin</button>
        </form>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Organization administrators">
          <table className="admin-table"><thead><tr><th>PLAYER</th><th>ROLE</th><th>GRANTED</th><th>GRANTED BY</th><th>ACTION</th></tr></thead><tbody>
            {members.map((member) => <tr key={member.playerId}>
              <td><strong>{member.playerName}</strong><small>#{member.playerId} · Faction {member.factionId || "unknown"}</small></td>
              <td>{member.role}</td>
              <td>{formatOrganizationDate(member.grantedAt)}</td>
              <td>{member.grantedByName || "—"}</td>
              <td>{member.role === "admin" ? <button type="button" className="text-button danger-text" disabled={saving || !context?.canManage} onClick={() => void revokeAdministrator(member)}>Revoke</button> : <span className="field-hint">Owner</span>}</td>
            </tr>)}
          </tbody></table>
        </div>
      </section>
    </div>}

    {tab === "exports" && context?.canExportData && <div className="admin-section-stack">
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>{context.exportScope === "organization" ? "Export faction / alliance data" : "Export faction data"}</h3><p>{context.exportScope === "organization" ? "Exports all active factions linked to this organization, including sister factions." : "Exports only the faction where your staff position is currently verified."}</p></div><span className="count-chip">{context.exportScope === "organization" ? (context.factions.length + " linked factions") : "Current faction only"}</span></div>
        <div className="admin-form-grid">
          <label className="admin-field-label">Export format<select value={exportFormat} onChange={(event) => setExportFormat(event.target.value as "json" | "csv")} disabled={exporting}><option value="json">JSON · structured archive</option><option value="csv">CSV · spreadsheet compatible</option></select></label>
          <div className="field-hint"><strong>Included</strong><p>Faction membership/activity history, faction-wide counters, complete retained weekly rankings and comparisons, company director/rank history, weekly star distributions, gym-energy and battle-stat history, Ranked War cache, and current public member-status snapshot.</p></div>
          <div className="field-hint"><strong>Excluded for privacy and credential safety</strong><p>Torn/TornStats keys, dashboard sessions, private live bars/cooldowns, raw member spy personal-stat payloads, member-owned company profiles/stock/employees, and personal Halloween, Christmas Town, and gym-training histories.</p></div>
          <div className="field-hint">{context.exportScope === "organization" ? "This export includes each active linked faction. Removed or suspended factions are excluded. Company rank history covers 365 days; faction activity snapshots cover 180 captures; per-member stat/gym history covers 180 observations; battle-stat estimates cover 52 weekly boundaries." : "This export is limited to " + context.currentFaction.factionName + " (#" + context.currentFaction.factionId + "). Your verified faction position is " + (context.factionPosition || "not shown") + "."}</div>
          <button type="button" className="primary-button" disabled={exporting || !context.canExportData} onClick={() => void exportOrganizationData()}>{exporting ? "Preparing export…" : "Export " + (context.exportScope === "organization" ? "organization" : "faction") + " data ↓"}</button>
        </div>
      </section>
    </div>}

    {tab === "features" && context?.canManage && <div className="admin-section-stack">
      <div className="admin-section-heading">
        <div><h3>Portal feature inventory</h3><p>Feature availability, tenant boundaries, personal-data ownership, and planned work across the entire portal.</p></div>
        <button type="button" className="secondary-button" onClick={() => void loadContext()} disabled={loading}>Refresh feature status ↻</button>
      </div>
      <PortalFeatureCatalog signals={context?.featureHealth} />
    </div>}
  </section>
}

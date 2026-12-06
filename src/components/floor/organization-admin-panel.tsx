import { useCallback, useEffect, useMemo, useState } from "react"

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
type OrganizationFeature = {
  available: boolean
  note?: string
  records?: number
  configured?: boolean
  snapshots?: number
  lastCapturedAt?: string | null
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
  factions: OrganizationFaction[]
  administrators: OrganizationAdministrator[]
  featureHealth?: {
    factionWeekly?: OrganizationFeature
    factionCompanyRankings?: OrganizationFeature
    companyWorkspace?: OrganizationFeature
    trainingCalculator?: OrganizationFeature
    halloween?: OrganizationFeature
    christmasTown?: OrganizationFeature
    gymTraining?: OrganizationFeature
    tornStats?: OrganizationFeature
  }
}
type OrganizationCredential = {
  provider: "torn" | "tornstats"
  lastFour: string
  validationStatus: "valid" | "invalid" | "unavailable" | "disabled"
  lastValidatedAt: string | null
  lastError: string | null
  updatedAt: string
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
}

type OrganizationTab = "overview" | "factions" | "integrations" | "members" | "features"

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

export function OrganizationAdminPanel({ apiBase, sessionToken, playerId, playerName, embedded = false }: Props) {
  const [tab, setTab] = useState<OrganizationTab>("overview")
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
      if (payload.organization && !selectedFactionId) {
        setSelectedFactionId(payload.currentFaction.factionId)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load your faction organization.")
      setContext(null)
    } finally {
      setLoading(false)
    }
  }, [apiBase, sessionToken, selectedFactionId])

  const loadCredentials = useCallback(async (factionId: string) => {
    if (!factionId || !context?.organization) return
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
    if (activeFaction) void loadCredentials(activeFaction.factionId)
  }, [activeFaction?.factionId, loadCredentials])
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
      setNotice("Sister faction linked. Its Torn key was validated and encrypted on the server; the faction's leader was granted organization-admin access.")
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

  if (context?.setupRequired) {
    return <section className={embedded ? "admin-section-stack" : "admin-console"}>
      <div className="admin-section-heading">
        <div>
          <h2>Initialize your faction workspace</h2>
          <p>First-use setup is available to the current faction Leader, Co-leader, or a designated faction Admin. Torn verifies the role before creating the organization.</p>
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
          <p className="field-hint">No API key is displayed or returned by this setup. The server verifies your saved member key and checks your faction position. You can add separate server-side Torn and TornStats keys after initialization.</p>
          <button type="submit" className="primary-button" disabled={saving || !organizationName.trim()}>{saving ? "Verifying faction leadership…" : "Initialize organization"}</button>
        </form>
      </section>
    </section>
  }

  const featureCards = [
    ["Faction Weekly & Battle Stats", context?.featureHealth?.factionWeekly, "Weekly CORE snapshots and battle-stat rankings."],
    ["Faction Company Rankings", context?.featureHealth?.factionCompanyRankings, "Faction director directory, weekly star counts, and global company-type ranks."],
    ["Company Dashboard", context?.featureHealth?.companyWorkspace, "Member-owned companies, employee views and company analytics."],
    ["TornStats", context?.featureHealth?.tornStats, "Faction spies, battle-stat estimates and stale-sample fallback."],
    ["Halloween", context?.featureHealth?.halloween, "Personal event collection and archive records."],
    ["Christmas Town", context?.featureHealth?.christmasTown, "Personal event collection and activity records."],
    ["Training Calculator", context?.featureHealth?.trainingCalculator, "In-portal gym, energy, happiness and perk calculations."],
    ["Gym Training History", context?.featureHealth?.gymTraining, "Private member training log history; never automatically shared with faction admins."],
  ] as const

  return <section className={embedded ? "admin-section-stack" : "admin-console"}>
    <div className="admin-section-heading">
      <div><h2>Organization administration</h2><p>{context?.organization?.organizationName} · {context?.organization?.organizationType === "alliance" ? "Alliance workspace" : "Faction workspace"} · {context?.role?.replaceAll("_", " ") || "Member"}</p></div>
      <button type="button" className="secondary-button" onClick={() => void loadContext()} disabled={loading}>Refresh organization ↻</button>
    </div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <p className="admin-notice" role="status">{notice}</p>}
    <nav className="admin-tabs" aria-label="Organization administration sections">
      {([
        ["overview", "Overview", "◫"],
        ["factions", "Factions & Sisters", "♜"],
        ["integrations", "API Connections", "⌁"],
        ["members", "Admins & Roles", "♛"],
        ["features", "Portal Features", "▦"],
      ] as Array<[OrganizationTab, string, string]>).map(([key, label, icon]) =>
        <button key={key} type="button" aria-current={tab === key ? "page" : undefined} className={tab === key ? "admin-tab active" : "admin-tab"} onClick={() => setTab(key)}>
          <span aria-hidden="true">{icon}</span>{label}
        </button>,
      )}
    </nav>

    {tab === "overview" && <div className="admin-section-stack">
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

    {tab === "factions" && <div className="admin-section-stack">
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
        <div className="panel-heading"><div><h3>Add a sister faction</h3><p>The submitted Torn key must belong to a current Leader, Co-leader, or designated faction Admin in the target faction. That leader is added as an organization admin.</p></div></div>
        <form className="admin-form-grid" onSubmit={addSisterFaction}>
          <label className="admin-field-label">Sister faction ID<input inputMode="numeric" value={sisterFactionId} onChange={(event) => setSisterFactionId(event.target.value.replace(/\D/g, ""))} placeholder="Faction ID" required /></label>
          <label className="admin-field-label">Target faction Leader/Admin Torn API key<input type="password" autoComplete="off" value={sisterFactionKey} onChange={(event) => setSisterFactionKey(event.target.value)} placeholder="Key owned by that faction's Leader/Admin" required /></label>
          <p className="field-hint">The key is used only for server-side validation and is stored encrypted as the target faction's Torn integration credential. It is never returned to the browser or logged.</p>
          <button type="submit" className="primary-button" disabled={saving || !sisterFactionId.trim() || !sisterFactionKey.trim()}>{saving ? "Validating faction…" : "Verify & link sister faction"}</button>
        </form>
      </section>
    </div>}

    {tab === "integrations" && <div className="admin-section-stack">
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
              <small>Validated: {formatOrganizationDate(saved?.lastValidatedAt)}</small>
              {saved?.lastError && <small>{saved.lastError}</small>}
              {saved && <button type="button" className="text-button danger-text" disabled={saving || !context?.canManage} onClick={() => void disableCredential(provider)}>Disable credential</button>}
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
            ? "The Torn key must belong to a current faction Leader, Co-leader, or designated faction Admin and include faction member access. It is stored per faction for shared collection and targeted public-stat fallback."
            : "The TornStats key is checked against the selected faction's spy/faction response, then stored per faction for server-side collection."}</p>
          <button type="submit" className="primary-button" disabled={saving || !activeFaction || !context?.canManage || !credentialValue.trim()}>{saving ? "Validating & encrypting…" : "Validate & save " + (credentialProvider === "torn" ? "Torn API" : "TornStats") + " key"}</button>
        </form>
      </section>
    </div>}

    {tab === "members" && <div className="admin-section-stack">
      <section className="panel admin-subpanel">
        <div className="panel-heading"><div><h3>Organization administrators</h3><p>Grant admin access only to players who have signed in and have a recently verified membership in one of the linked factions. Sister-faction leaders are added automatically when their faction is linked.</p></div></div>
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

    {tab === "features" && <div className="admin-section-stack">
      <div className="admin-section-heading"><div><h3>Current portal feature readiness</h3><p>Feature status is scoped to the selected faction where the service supports faction-owned data. Member-owned company and training records remain private to each player.</p></div><button type="button" className="secondary-button" onClick={() => void loadContext()}>Refresh feature status</button></div>
      <div className="admin-metric-grid organization-feature-grid">
        {featureCards.map(([label, feature, description]) => <article className="admin-metric-card" key={label}>
          <small>{label}</small>
          <strong>{feature?.configured === false ? "Not configured" : feature?.available ? "Available" : "No records yet"}</strong>
          {label === "TornStats" && <span>{feature?.snapshots ?? 0} completed snapshots</span>}
          {label !== "TornStats" && feature?.records !== undefined && <span>{feature.records} recorded jobs</span>}
          <small>{feature?.note || description}</small>
          {feature?.lastCapturedAt && <small>Last capture: {formatOrganizationDate(feature.lastCapturedAt)}</small>}
        </article>)}
      </div>
      <p className="field-hint">The organization registry and API connections are multi-faction aware. Some legacy event archives and company-ranking services still use their existing member/faction scope; this panel reports whether those collectors have records rather than treating an empty table as a successful collection.</p>
    </div>}
  </section>
}

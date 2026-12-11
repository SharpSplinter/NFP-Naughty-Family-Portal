import { useCallback, useEffect, useState } from "react"

type DiscordLinkStatus = { linked: boolean; alertsEnabled: boolean; linkedAt: string | null }
type DiscordRequestPayload = { error?: string; linked?: boolean; alertsEnabled?: boolean; linkedAt?: string | null; code?: string; expiresAt?: string }
type DiscordDmSettingsProps = { apiBase: string; sessionToken: string }

async function discordSettingsRequest<T extends DiscordRequestPayload>(
  apiBase: string,
  sessionToken: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(apiBase + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + sessionToken,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  })
  const payload = await response.json().catch(() => ({})) as T
  if (!response.ok) throw new Error(payload.error || "Could not update Discord DM settings.")
  return payload
}

function discordDate(value: string | null) {
  if (!value) return "Not available"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export function DiscordDmSettingsCard({ apiBase, sessionToken }: DiscordDmSettingsProps) {
  const [status, setStatus] = useState<DiscordLinkStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [linkCode, setLinkCode] = useState("")
  const [codeExpiresAt, setCodeExpiresAt] = useState<string | null>(null)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const loadStatus = useCallback(async () => {
    setLoading(true)
    try {
      const result = await discordSettingsRequest<DiscordRequestPayload>(apiBase, sessionToken, "/api/me/discord-link")
      setStatus({
        linked: result.linked === true,
        alertsEnabled: result.alertsEnabled === true,
        linkedAt: typeof result.linkedAt === "string" ? result.linkedAt : null,
      })
      setError("")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load your Discord connection status.")
    } finally { setLoading(false) }
  }, [apiBase, sessionToken])

  useEffect(() => { void loadStatus() }, [loadStatus])

  const generateLinkCode = async () => {
    if (busy) return
    setBusy(true); setError(""); setNotice("")
    try {
      const result = await discordSettingsRequest<DiscordRequestPayload>(apiBase, sessionToken, "/api/me/discord-link-code", { method: "POST" })
      if (!result.code || !result.expiresAt) throw new Error("The Worker did not return a complete Discord link code.")
      setLinkCode(result.code)
      setCodeExpiresAt(result.expiresAt)
      setNotice("One-time link code generated. In Discord, run /link-code and submit this code. It expires after five minutes.")
      await loadStatus()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not generate a Discord link code. Sign in again and retry.")
    } finally { setBusy(false) }
  }

  const toggleDailySummary = async () => {
    if (!status?.linked) { await generateLinkCode(); return }
    if (busy) return
    setBusy(true); setError(""); setNotice("")
    try {
      const enabled = !status.alertsEnabled
      const result = await discordSettingsRequest<DiscordRequestPayload>(apiBase, sessionToken, "/api/me/discord-link", {
        method: "POST", body: JSON.stringify({ alertsEnabled: enabled }),
      })
      setStatus(previous => previous ? { ...previous, linked: result.linked === true, alertsEnabled: result.alertsEnabled === true } : previous)
      setNotice(enabled ? "Private daily-summary DMs are enabled for your linked Discord account." : "Private daily-summary DMs are disabled.")
      await loadStatus()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update private daily-summary settings. Try again.")
    } finally { setBusy(false) }
  }

  return (
    <article id="settings-discord-dm" className="settings-card settings-card-wide">
      <h2>Discord private DM controls</h2>
      <p>Link your Discord account securely and choose whether to receive the consolidated daily company summary as a private direct message. No company information is posted to a shared Discord channel.</p>
      <span className={status?.linked ? "settings-connection good" : "settings-connection"}>
        <i /> {loading ? "Checking Discord connection…" : status?.linked ? "Discord account linked securely" : status ? "Discord account not linked" : "Discord connection status unavailable"}
      </span>
      {status?.linked && status.linkedAt && <p className="settings-form-hint">Linked {discordDate(status.linkedAt)}.</p>}
      <div className="settings-private-live-actions">
        <button type="button" disabled={loading || busy} onClick={() => void toggleDailySummary()}>
          {busy ? "Working…" : !status?.linked ? "Generate one-time Discord link code" : status.alertsEnabled ? "Disable private daily summary" : "Enable private daily summary"}
        </button>
        {status?.linked && <button type="button" disabled={loading || busy} onClick={() => void generateLinkCode()}>Reconnect Discord</button>}
        <button type="button" disabled={loading || busy} onClick={() => void loadStatus()}>Refresh connection status ↻</button>
      </div>
      {linkCode && <div className="settings-private-live-disclosure" role="status">
        <strong>Your one-time Discord link code</strong>
        <p><code>{linkCode}</code></p>
        <p>In a private Discord chat with the Naughty Family bot, run <strong>/link-code</strong> and submit this code. It expires at {discordDate(codeExpiresAt)}. Submitting it refreshes the bot’s saved dashboard session.</p>
      </div>}
      {status?.linked && <p className="settings-form-hint">{status.alertsEnabled ? "One consolidated private DM is enabled for the 18:00 UTC Torn reporting-day rollover (first delivery check at 18:20 UTC)." : "Your Discord account is linked, but daily DMs are off until you enable the private daily summary."}</p>}
      <p className="settings-form-hint">The summary compares daily income, profit, star level, next-star income gap, company rank, and stock quantity with the prior reporting day. To remove the bot’s saved Discord session and delivery history as well, run <strong>/unlink</strong> in a private chat with the bot.</p>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      {notice && <p className="settings-feedback success" role="status">{notice}</p>}
    </article>
  )
}

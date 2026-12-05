import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const REPOSITORY = "SharpSplinter/NFP-Naughty-Family-Portal";
const HEX_40 = /^[a-f0-9]{40}$/i;
const HEX_64 = /^[a-f0-9]{64}$/i;
const MAX_BACKUP_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_D1_USAGE_AGE_MS = 15 * 60 * 1000;
const REQUIRED_RELEASE_ACK = "I approve production D1 migrations and Worker deployment";
const REQUIRED_QUEUE_ACK = "I approve reconciliation of configured Queue bindings";

function parseHttpsReference(value, name, errors) {
  try {
    const parsed = new URL(String(value ?? ""));
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
      throw new Error("not an acceptable HTTPS reference");
    }
    return parsed;
  } catch {
    errors.push(`${name} must be a valid HTTPS reference.`);
    return null;
  }
}

function parseTimestamp(value, name, nowMs, maxAgeMs, errors) {
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) {
    errors.push(`${name} must be a valid ISO-8601 timestamp.`);
    return null;
  }
  if (parsed > nowMs + 60_000) errors.push(`${name} cannot be in the future.`);
  if (nowMs - parsed > maxAgeMs) errors.push(`${name} is too old for production cutover.`);
  return parsed;
}

function runIdFromReference(value, name, errors) {
  const match = String(value ?? "").match(
    /^https:\/\/github\.com\/SharpSplinter\/NFP-Naughty-Family-Portal\/actions\/runs\/(\d+)\/?$/
  );
  if (!match) {
    errors.push(`${name} must be a GitHub Actions run URL in this repository.`);
    return null;
  }
  return match[1];
}

export function validateProductionCutoverInputs(env, now = new Date()) {
  const errors = [];
  const nowMs = now.getTime();

  if (env.CONFIRM_TARGET !== "naughtyfamily-api") {
    errors.push("The production API target must be explicitly confirmed as naughtyfamily-api.");
  }
  const preflightOnly = env.PREFLIGHT_ONLY === "true";
  if (!["true", "false"].includes(String(env.PREFLIGHT_ONLY ?? "false"))) {
    errors.push("PREFLIGHT_ONLY must be the string true or false.");
  }
  if (!preflightOnly && env.RELEASE_AUTHORIZATION !== REQUIRED_RELEASE_ACK) {
    errors.push("Explicit production D1 migration and Worker deployment authorization is required when preflight_only is false.");
  }
  if (!preflightOnly && env.QUEUE_CONFIGURATION_ACK !== REQUIRED_QUEUE_ACK) {
    errors.push("Explicit review and authorization of the production Queue bindings is required when preflight_only is false.");
  }

  parseHttpsReference(env.BACKUP_REFERENCE, "Encrypted backup reference", errors);
  if (!HEX_64.test(String(env.BACKUP_SHA256 ?? ""))) {
    errors.push("BACKUP_SHA256 must contain exactly 64 hexadecimal characters.");
  }
  parseTimestamp(env.BACKUP_CREATED_AT, "Encrypted backup creation time", nowMs, MAX_BACKUP_AGE_MS, errors);
  const timeTravelRunId = runIdFromReference(env.TIME_TRAVEL_BOOKMARK_REFERENCE, "Time Travel bookmark evidence reference", errors);
  const ledgerRunId = runIdFromReference(env.D1_LEDGER_REFERENCE, "Production D1 migration-ledger evidence reference", errors);
  const usageRunId = runIdFromReference(env.D1_USAGE_REFERENCE, "Account-wide D1 usage evidence reference", errors);
  const queueRunId = runIdFromReference(env.QUEUE_CONFIGURATION_REVIEW_REFERENCE, "Queue configuration review evidence reference", errors);
  const serviceKeyRunId = runIdFromReference(env.SERVICE_KEY_PERMISSION_REFERENCE, "Service-key permission evidence reference", errors);
  const cutoverEvidenceIds = [timeTravelRunId, ledgerRunId, usageRunId, queueRunId].filter(Boolean);
  if (new Set(cutoverEvidenceIds).size > 1) {
    errors.push("Time Travel, D1 ledger, D1 usage, and Queue review references must point to the same successful cutover-evidence run.");
  }
  parseTimestamp(env.D1_USAGE_CHECKED_AT, "D1 usage check time", nowMs, MAX_D1_USAGE_AGE_MS, errors);

  const rowsRead = Number(env.D1_ROWS_READ);
  const hardStop = Number(env.D1_HARD_STOP_ROWS);
  const reserve = Number(env.D1_RELEASE_RESERVE_ROWS);
  if (!Number.isSafeInteger(rowsRead) || rowsRead < 0) {
    errors.push("D1_ROWS_READ must be a non-negative integer from the fresh account-wide usage check.");
  }
  if (!Number.isSafeInteger(hardStop) || hardStop !== 4_000_000) {
    errors.push("D1_HARD_STOP_ROWS must be the project's fixed 4,000,000-row production cutover stop.");
  }
  if (!Number.isSafeInteger(reserve) || reserve < 100_000) {
    errors.push("D1_RELEASE_RESERVE_ROWS must preserve at least 100,000 rows for the deployment window.");
  }
  if (
    Number.isSafeInteger(rowsRead) && rowsRead >= 0 &&
    Number.isSafeInteger(hardStop) && hardStop === 4_000_000 &&
    Number.isSafeInteger(reserve) && reserve >= 100_000 &&
    rowsRead + reserve > hardStop
  ) {
    errors.push("Current D1 reads plus the reserved deployment budget exceed the declared hard stop.");
  }

  const candidateCommit = String(env.CANDIDATE_COMMIT ?? "");
  if (!HEX_40.test(candidateCommit)) errors.push("CANDIDATE_COMMIT must be a full 40-character Git commit SHA.");
  if (env.GITHUB_REPOSITORY !== REPOSITORY) errors.push("This workflow must run in the canonical repository.");
  if (env.GITHUB_REF !== "refs/heads/main") errors.push("Production deployment is allowed only from main.");
  if (!HEX_40.test(String(env.GITHUB_SHA ?? ""))) errors.push("GITHUB_SHA must identify the main release commit.");
  if (!String(env.GITHUB_TOKEN ?? "").trim()) errors.push("GITHUB_TOKEN is required for read-only evidence verification.");

  const restoreRunId = runIdFromReference(env.RESTORE_REHEARSAL_RUN_URL, "Restore rehearsal reference", errors);
  const restoreRehearsalCommit = String(env.RESTORE_REHEARSAL_COMMIT ?? "");
  if (!HEX_40.test(restoreRehearsalCommit)) {
    errors.push("RESTORE_REHEARSAL_COMMIT must identify the exact commit used by the successful local restore rehearsal.");
  }
  if (candidateCommit && HEX_40.test(candidateCommit) && !HEX_40.test(restoreRehearsalCommit)) {
    errors.push("A valid restore-rehearsal commit SHA is required.");
  }

  return {
    errors,
    candidateCommit,
    restoreRunId,
    cutoverEvidenceRunId: cutoverEvidenceIds[0] ?? null,
    serviceKeyRunId,
    preflightOnly,
  };
}

async function githubJson(url, token, fetchImpl) {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub evidence lookup failed with HTTP ${response.status}.`);
  return response.json();
}

function validateRun(run, expectedSha, label, expectedWorkflowPath) {
  if (run.status !== "completed" || run.conclusion !== "success") {
    throw new Error(`${label} must be a completed successful GitHub Actions run.`);
  }
  if (run.repository?.full_name !== REPOSITORY) {
    throw new Error(`${label} must originate from the canonical repository.`);
  }
  if (run.path !== expectedWorkflowPath) {
    throw new Error(`${label} must use ${expectedWorkflowPath}.`);
  }
  if (run.event !== "workflow_dispatch") {
    throw new Error(`${label} must be an explicitly dispatched workflow run.`);
  }
  if (run.head_sha?.toLowerCase() !== expectedSha.toLowerCase()) {
    throw new Error(`${label} did not test the declared candidate commit.`);
  }
  if (run.head_branch !== "portal-rebuild" && run.head_branch !== "main") {
    throw new Error(`${label} must run from portal-rebuild or main.`);
  }
}

export async function verifyProductionCutoverEvidence(env, fetchImpl = fetch, now = new Date()) {
  const parsed = validateProductionCutoverInputs(env, now);
  if (parsed.errors.length) {
    throw new Error(`Production cutover preflight rejected:\n- ${parsed.errors.join("\n- ")}`);
  }

  const apiRoot = `https://api.github.com/repos/${REPOSITORY}`;
  const restoreRehearsalCommit = String(env.RESTORE_REHEARSAL_COMMIT);
  const [restoreRun, cutoverEvidenceRun, serviceKeyRun, candidateCommit, releaseCommit, restoreCommit] = await Promise.all([
    githubJson(`${apiRoot}/actions/runs/${parsed.restoreRunId}`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/actions/runs/${parsed.cutoverEvidenceRunId}`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/actions/runs/${parsed.serviceKeyRunId}`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/commits/${parsed.candidateCommit}`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/commits/${env.GITHUB_SHA}`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/commits/${restoreRehearsalCommit}`, env.GITHUB_TOKEN, fetchImpl),
  ]);

  validateRun(restoreRun, restoreRehearsalCommit, "Production-data restore rehearsal", ".github/workflows/restore-production-backup-rehearsal.yml");
  validateRun(cutoverEvidenceRun, env.GITHUB_SHA, "D1, Time Travel, Queue, and Pages evidence", ".github/workflows/production-cutover-evidence.yml");
  validateRun(serviceKeyRun, env.GITHUB_SHA, "Torn service-key permission audit", ".github/workflows/service-key-permission-audit.yml");

  const candidateTree = candidateCommit.commit?.tree?.sha;
  const releaseTree = releaseCommit.commit?.tree?.sha;
  if (!candidateTree || !releaseTree || candidateTree !== releaseTree) {
    throw new Error("The tested candidate's Git tree does not exactly match the main release commit.");
  }
  const restoreTree = restoreCommit.commit?.tree?.sha;
  if (!restoreTree) throw new Error("The restore rehearsal commit could not be verified.");

  const [candidateTreeData, restoreTreeData] = await Promise.all([
    githubJson(`${apiRoot}/git/trees/${candidateTree}?recursive=1`, env.GITHUB_TOKEN, fetchImpl),
    githubJson(`${apiRoot}/git/trees/${restoreTree}?recursive=1`, env.GITHUB_TOKEN, fetchImpl),
  ]);
  if (candidateTreeData.truncated || restoreTreeData.truncated) {
    throw new Error("Git tree comparison was truncated; candidate and restore migration equivalence cannot be proven safely.");
  }
  const toBlobMap = tree => new Map(
    (tree.tree ?? [])
      .filter(entry => entry.type === "blob")
      .map(entry => [entry.path, entry.sha])
  );
  const candidateFiles = toBlobMap(candidateTreeData);
  const restoreFiles = toBlobMap(restoreTreeData);

  const migrationAndReplayPaths = new Set([
    ...[...candidateFiles.keys(), ...restoreFiles.keys()]
      .filter(file => file.startsWith("migrations/auth/") || file === "scripts/replay-production-backup-migrations.py"),
  ]);
  const changedMigrationReplayFiles = [...migrationAndReplayPaths]
    .filter(file => candidateFiles.get(file) !== restoreFiles.get(file))
    .sort();
  if (changedMigrationReplayFiles.length > 0) {
    throw new Error(
      `Restore rehearsal is stale; migration/replay files changed after it ran: ${changedMigrationReplayFiles.join(", ")}.`
    );
  }

  return {
    candidateCommit: parsed.candidateCommit,
    releaseCommit: env.GITHUB_SHA,
    treeSha: releaseTree,
    restoreRunId: parsed.restoreRunId,
    cutoverEvidenceRunId: parsed.cutoverEvidenceRunId,
    serviceKeyRunId: parsed.serviceKeyRunId,
    preflightOnly: parsed.preflightOnly,
    restoreRehearsalCommit,
    restoreMigrationReplayFilesCompared: migrationAndReplayPaths.size,
    d1RowsRead: Number(env.D1_ROWS_READ),
    d1ReleaseReserveRows: Number(env.D1_RELEASE_RESERVE_ROWS),
    d1HardStopRows: Number(env.D1_HARD_STOP_ROWS),
  };
}

async function main() {
  const result = await verifyProductionCutoverEvidence(process.env);
  const summary = [
    "## Production cutover evidence preflight",
    "",
    "- Explicit production target: passed",
    result.preflightOnly
      ? "- Preflight-only mode: no release authorization or Queue reconciliation acknowledgement required; no Cloudflare operation will be run"
      : "- Explicit production D1 migration/Worker authorization and Queue reconciliation acknowledgement: passed",
    "- Encrypted backup reference, SHA-256 format, and freshness: passed (archive bytes remain externally stored and are not downloaded by this workflow)",
    "- Time Travel bookmark, D1 migration ledger, account-wide usage, Queue configuration, and Pages project evidence: successful protected read-only workflow run verified against the exact release commit",
    "- Torn service-key permission audit: successful protected read-only workflow run verified against the exact release commit",
    "- D1 usage check freshness and deployment reserve: passed",
    "- Restore rehearsal: successful local-SQLite run verified, with every release migration and the replay script blob-identical to the rehearsed commit",
    "- Candidate source tree: matches the main release commit exactly",
    "- No Cloudflare API, D1, or Queue API calls were made by this preflight",
    "",
    `Candidate commit: ${result.candidateCommit}`,
    `Main release commit: ${result.releaseCommit}`,
    `Restore rehearsal commit: ${result.restoreRehearsalCommit} (${result.restoreMigrationReplayFilesCompared} migration/replay files unchanged)`,
    `D1 rows used: ${result.d1RowsRead} / hard stop ${result.d1HardStopRows}; reserve ${result.d1ReleaseReserveRows}`,
    "",
    result.preflightOnly
      ? "This was a preflight-only run. It validates evidence references and GitHub workflow outcomes but performs no Cloudflare, D1, Queue, Worker, or Pages operations. A separate deployment run still requires explicit production release authorization and Queue reconciliation acknowledgement."
      : "This preflight validates evidence references and GitHub workflow outcomes. It does not independently download or decrypt the external backup, inspect D1, inspect Cloudflare quotas, or prove the semantic correctness of operator-supplied evidence. The protected production Environment approval remains a separate required gate.",
  ].join("\n");
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) appendFileSync(summaryPath, summary + "\n");
  console.log("Production cutover evidence preflight passed.");
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (invokedPath && import.meta.url === invokedPath) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

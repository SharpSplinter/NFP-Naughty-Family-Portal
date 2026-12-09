import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  validateProductionCutoverInputs,
  verifyProductionCutoverEvidence,
} from "./production-cutover-preflight.mjs";

const workflow = readFileSync(".github/workflows/worker-deploy.yml", "utf8");
const restoreWorkflow = readFileSync(".github/workflows/restore-production-backup-rehearsal.yml", "utf8");
const backupWorkflow = readFileSync(".github/workflows/production-d1-backup.yml", "utf8");
const evidenceWorkflow = readFileSync(".github/workflows/production-cutover-evidence.yml", "utf8");
const evidenceCollector = readFileSync("scripts/production-cutover-evidence.mjs", "utf8");
const pagesWorkflow = readFileSync(".github/workflows/manual-pages-deploy.yml", "utf8").replace(/\r\n/g, "\n");
assert.match(restoreWorkflow, /workflow_dispatch:/);
assert.doesNotMatch(restoreWorkflow, /environment:\s+name: production-automation/,
  "The offline restore rehearsal must use repository secrets without an environment approval gate.");
assert.doesNotMatch(backupWorkflow, /environment:\s+name: production-automation/,
  "The encrypted backup preparation job must not require production deployment approval.");
assert.match(backupWorkflow, /secrets\.GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN/);
assert.doesNotMatch(backupWorkflow, /secrets\.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON/, "Production backup uploads must authenticate as the personal Gmail Drive owner.");
assert.match(backupWorkflow, /vars\.PRODUCTION_D1_BACKUP_DRIVE_FOLDER_ID/);
assert.match(backupWorkflow, /uploadType=resumable/);
assert.match(backupWorkflow, /resumable media upload/);
assert.match(backupWorkflow, /google_status/);
assert.match(backupWorkflow, /reasons/);
assert.match(backupWorkflow, /read-back verification failed/);
assert.match(restoreWorkflow, /google-drive/);
assert.match(restoreWorkflow, /secrets\.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON/);
assert.match(restoreWorkflow, /drive_file_id/);
assert.match(restoreWorkflow, /archive SHA-256 mismatch/);
assert.match(restoreWorkflow, /PRODUCTION_D1_BACKUP_URL/);
assert.match(restoreWorkflow, /PRODUCTION_D1_BACKUP_PASSWORD/);
assert.match(restoreWorkflow, /GPG AES-256|gpg/i);
assert.match(restoreWorkflow, /github-artifact/);
assert.ok(restoreWorkflow.includes("/actions/artifacts/$ARTIFACT_ID/zip"));
assert.ok(restoreWorkflow.includes('--decrypt --output "$restore_dir/production-export.sql"'));
assert.doesNotMatch(restoreWorkflow, /tar -xzf/);
assert.match(restoreWorkflow, /SQL_EXPORT_SHA256/);
assert.match(restoreWorkflow, /Verify restored data and candidate migration ledger locally/);
assert.match(restoreWorkflow, /replay-production-backup-migrations.py/);
assert.doesNotMatch(restoreWorkflow, /7z x|p7zip/);
assert.ok(!restoreWorkflow.includes("cloudflare/wrangler-action@v4") && !restoreWorkflow.includes("api.cloudflare.com"),
  "The offline restore rehearsal must not call Cloudflare or D1.");
assert.match(workflow, /workflow_dispatch:/);
assert.doesNotMatch(workflow, /^\s{2}(?:push|pull_request):/m, "Production deployment must remain manual-only.");
assert.match(workflow, /environment:\s+name: production/);
assert.match(workflow, /preflight:\s+[\s\S]*?deploy-worker:/);
assert.doesNotMatch(workflow.slice(0, workflow.indexOf("  deploy-worker:")), /environment:/,
  "Worker preflight must not request production approval.");
assert.match(workflow, /deploy-worker:[\s\S]*?environment:\s+name: production/,
  "Only the final Worker deployment job uses the protected production environment.");
assert.match(workflow, /inputs\.release_authorization/);
assert.match(workflow, /inputs\.queue_configuration_ack/);
assert.ok(workflow.includes("preflight_only:"));
assert.ok(workflow.includes("default: true"));
assert.ok(workflow.includes("if: ${{ !inputs.preflight_only }}"));
assert.ok(workflow.includes("Finish preflight-only run without production changes"));
assert.ok(workflow.includes('GITHUB_TOKEN: ${{ github.token }}'));
assert.ok(!workflow.includes("secrets.GITHUB_TOKEN"));
assert.ok(pagesWorkflow.includes('gitHubToken: ${{ github.token }}'));
assert.ok(!pagesWorkflow.includes("secrets.GITHUB_TOKEN"));
assert.match(workflow, /inputs\.backup_sha256/);
assert.match(workflow, /inputs\.d1_usage_checked_at/);
assert.match(workflow, /inputs\.restore_rehearsal_run_url/);
assert.match(workflow, /inputs\.restore_rehearsal_commit/);
assert.doesNotMatch(workflow, /staging_acceptance|STAGING_ACCEPTANCE|worker-build-artifact/);
assert.ok(restoreWorkflow.includes("github.ref == 'refs/heads/main'"));
const preflightPosition = workflow.indexOf("node scripts/production-cutover-preflight.mjs");
const firstCloudflarePosition = workflow.indexOf("uses: cloudflare/wrangler-action@v4");
assert.ok(preflightPosition >= 0 && firstCloudflarePosition > preflightPosition,
  "Evidence preflight must run before the first Cloudflare action.");
assert.match(workflow, /confirm_target == 'naughtyfamily-api'/);
assert.match(evidenceWorkflow, /workflow_dispatch:/);
assert.match(evidenceWorkflow, /environment:\s+name: production-automation/);
assert.match(evidenceWorkflow, /production-cutover-evidence\.mjs/);
assert.match(evidenceCollector, /readdirSync\("migrations\/auth"\)/, "Evidence should compare against release migration files, not a fixed pending-migration count.");
assert.match(evidenceCollector, /appliedNames\.includes\("0041_global_company_rank_count\.sql"\)/, "The current production migration baseline 0041 must be verified as applied.");
assert.match(evidenceCollector, /pending_migrations: pendingMigrations/, "Evidence should report genuinely pending release migrations for the deployment workflow.");
assert.doesNotMatch(evidenceCollector, /Migration 0041 is already applied; re-evaluate the deployment plan/, "The evidence check must not reject the already-cut-over production baseline.");
assert.ok(
  !evidenceWorkflow.includes("cloudflare/wrangler-action@v4") &&
  !evidenceWorkflow.includes("pages deploy") &&
  !evidenceWorkflow.includes("wrangler d1 migrations apply"),
  "The read-only evidence workflow must not deploy or apply migrations."
);
assert.ok(pagesWorkflow.includes("workflow_dispatch:"));
assert.ok(!pagesWorkflow.includes("\n  push:") && !pagesWorkflow.includes("\n  pull_request:"), "Pages deploy must remain manual-only.");
assert.ok(pagesWorkflow.includes("environment:\n      name: production"));
assert.ok(pagesWorkflow.includes("I approve production Pages deployment"));
assert.ok(pagesWorkflow.includes("worker_deployment_run_url"));
assert.ok(pagesWorkflow.includes("workerRun.path !== \".github/workflows/worker-deploy.yml\""));
assert.ok(pagesWorkflow.includes("command: pages deploy dist --project-name=naughtyfamily --branch=main"));
assert.ok(pagesWorkflow.includes("preview_deployment_setting"));
assert.ok(pagesWorkflow.includes("production_deployments_enabled"));
assert.ok(pagesWorkflow.includes("naughtyfamily-api.kboone801.workers.dev"));
assert.ok(!pagesWorkflow.includes("CLOUDFLARE_ACCOUNT_ID") && !pagesWorkflow.includes("staging"));

const now = new Date("2026-11-17T04:00:00.000Z");
const candidate = "a".repeat(40);
const release = "f".repeat(40);
const restoreCommitSha = "b".repeat(40);
const treeSha = "c".repeat(40);
const restoreTreeSha = "d".repeat(40);

function validEnv() {
  return {
    CONFIRM_TARGET: "naughtyfamily-api",
    RELEASE_AUTHORIZATION: "I approve production D1 migrations and Worker deployment",
    QUEUE_CONFIGURATION_ACK: "I approve reconciliation of configured Queue bindings",
    BACKUP_REFERENCE: "https://backup.example.invalid/ncd/prod-2026-11-17.enc",
    BACKUP_SHA256: "b".repeat(64),
    BACKUP_CREATED_AT: "2026-11-17T03:00:00.000Z",
    TIME_TRAVEL_BOOKMARK_REFERENCE: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/105",
    D1_LEDGER_REFERENCE: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/105",
    D1_USAGE_REFERENCE: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/105",
    D1_USAGE_CHECKED_AT: "2026-11-17T03:55:00.000Z",
    D1_ROWS_READ: "3500000",
    D1_HARD_STOP_ROWS: "4000000",
    D1_RELEASE_RESERVE_ROWS: "100000",
    SERVICE_KEY_PERMISSION_REFERENCE: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/106",
    QUEUE_CONFIGURATION_REVIEW_REFERENCE: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/105",
    RESTORE_REHEARSAL_RUN_URL: "https://github.com/SharpSplinter/NFP-Naughty-Family-Portal/actions/runs/104",
    RESTORE_REHEARSAL_COMMIT: restoreCommitSha,
    CANDIDATE_COMMIT: candidate,
    GITHUB_REPOSITORY: "SharpSplinter/NFP-Naughty-Family-Portal",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: release,
    GITHUB_TOKEN: "test-token",
  };
}

assert.deepEqual(validateProductionCutoverInputs(validEnv(), now).errors, []);

const staleBackup = validEnv();
staleBackup.BACKUP_CREATED_AT = "2026-11-15T03:00:00.000Z";
assert.ok(validateProductionCutoverInputs(staleBackup, now).errors.some(x => x.includes("backup creation time is too old")));

const staleUsage = validEnv();
staleUsage.D1_USAGE_CHECKED_AT = "2026-11-17T03:40:00.000Z";
assert.ok(validateProductionCutoverInputs(staleUsage, now).errors.some(x => x.includes("D1 usage check time is too old")));

const exhaustedBudget = validEnv();
exhaustedBudget.D1_ROWS_READ = "3950000";
assert.ok(validateProductionCutoverInputs(exhaustedBudget, now).errors.some(x => x.includes("exceed the declared hard stop")));

const badChecksum = validEnv();
badChecksum.BACKUP_SHA256 = "not-a-sha";
assert.ok(validateProductionCutoverInputs(badChecksum, now).errors.some(x => x.includes("64 hexadecimal")));

const badTarget = validEnv();
badTarget.CONFIRM_TARGET = "naughty-company-api";
assert.ok(validateProductionCutoverInputs(badTarget, now).errors.some(x => x.includes("naughtyfamily-api")));

const missingQueueApproval = validEnv();
missingQueueApproval.QUEUE_CONFIGURATION_ACK = "";
assert.ok(validateProductionCutoverInputs(missingQueueApproval, now).errors.some(x => x.includes("Queue bindings")));

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const successfulRestoreRun = {
  status: "completed",
  conclusion: "success",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: restoreCommitSha,
  repository: { full_name: "SharpSplinter/NFP-Naughty-Family-Portal" },
  path: ".github/workflows/restore-production-backup-rehearsal.yml",
};
const successfulCutoverEvidenceRun = {
  status: "completed",
  conclusion: "success",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: release,
  repository: { full_name: "SharpSplinter/NFP-Naughty-Family-Portal" },
  path: ".github/workflows/production-cutover-evidence.yml",
};
const successfulServiceKeyRun = {
  status: "completed",
  conclusion: "success",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: release,
  repository: { full_name: "SharpSplinter/NFP-Naughty-Family-Portal" },
  path: ".github/workflows/service-key-permission-audit.yml",
};

const fakeFetch = async url => {
  const value = String(url);
  if (value.endsWith("/actions/runs/104")) return jsonResponse(successfulRestoreRun);
  if (value.endsWith("/actions/runs/105")) return jsonResponse(successfulCutoverEvidenceRun);
  if (value.endsWith("/actions/runs/106")) return jsonResponse(successfulServiceKeyRun);
  if (value.endsWith("/commits/" + candidate) || value.endsWith("/commits/" + release)) {
    return jsonResponse({ commit: { tree: { sha: treeSha } } });
  }
  if (value.endsWith("/commits/" + restoreCommitSha)) {
    return jsonResponse({ commit: { tree: { sha: restoreTreeSha } } });
  }
  if (value.endsWith("/git/trees/" + treeSha + "?recursive=1")) {
    return jsonResponse({
      truncated: false,
      tree: [
        { path: "src/worker/index.ts", type: "blob", sha: "runtime-current" },
        { path: "migrations/auth/0037_latest.sql", type: "blob", sha: "migration-current" },
        { path: "scripts/replay-production-backup-migrations.py", type: "blob", sha: "replay-current" },
      ],
    });
  }
  if (value.endsWith("/git/trees/" + restoreTreeSha + "?recursive=1")) {
    return jsonResponse({
      truncated: false,
      tree: [
        { path: "migrations/auth/0037_latest.sql", type: "blob", sha: "migration-current" },
        { path: "scripts/replay-production-backup-migrations.py", type: "blob", sha: "replay-current" },
      ],
    });
  }
  return jsonResponse({ message: "not found" }, 404);
};

const verified = await verifyProductionCutoverEvidence(validEnv(), fakeFetch, now);
assert.equal(verified.candidateCommit, candidate);
assert.equal(verified.releaseCommit, release);
assert.equal(verified.treeSha, treeSha);
assert.equal(verified.restoreRehearsalCommit, restoreCommitSha);
assert.equal(verified.cutoverEvidenceRunId, "105");
assert.equal(verified.serviceKeyRunId, "106");
assert.equal(verified.preflightOnly, false);

const preflightOnlyEnv = validEnv();
preflightOnlyEnv.PREFLIGHT_ONLY = "true";
preflightOnlyEnv.RELEASE_AUTHORIZATION = "";
preflightOnlyEnv.QUEUE_CONFIGURATION_ACK = "";
assert.deepEqual(validateProductionCutoverInputs(preflightOnlyEnv, now).errors, []);
assert.equal(verified.restoreMigrationReplayFilesCompared, 2);
assert.equal(verified.d1RowsRead, 3500000);

const failedRestoreFetch = async url => {
  if (String(url).endsWith("/actions/runs/104")) {
    return jsonResponse({ ...successfulRestoreRun, conclusion: "failure" });
  }
  return fakeFetch(url);
};
await assert.rejects(
  verifyProductionCutoverEvidence(validEnv(), failedRestoreFetch, now),
  /Production-data restore rehearsal must be a completed successful/,
);

const mismatchedTreeFetch = async url => {
  if (String(url).endsWith("/commits/" + release)) {
    return jsonResponse({ commit: { tree: { sha: "e".repeat(40) } } });
  }
  return fakeFetch(url);
};
await assert.rejects(
  verifyProductionCutoverEvidence(validEnv(), mismatchedTreeFetch, now),
  /Git tree does not exactly match/,
);

const changedMigrationFetch = async url => {
  if (String(url).endsWith("/git/trees/" + restoreTreeSha + "?recursive=1")) {
    return jsonResponse({
      truncated: false,
      tree: [
        { path: "migrations/auth/0037_latest.sql", type: "blob", sha: "migration-stale" },
        { path: "scripts/replay-production-backup-migrations.py", type: "blob", sha: "replay-current" },
      ],
    });
  }
  return fakeFetch(url);
};
await assert.rejects(
  verifyProductionCutoverEvidence(validEnv(), changedMigrationFetch, now),
  /Restore rehearsal is stale; migration\/replay files changed after it ran/,
);

const wrongHardStop = validEnv();
wrongHardStop.D1_HARD_STOP_ROWS = "5000000";
assert.ok(validateProductionCutoverInputs(wrongHardStop, now).errors.some(x => x.includes("fixed 4,000,000-row")));
const tooSmallReserve = validEnv();
tooSmallReserve.D1_RELEASE_RESERVE_ROWS = "50000";
assert.ok(validateProductionCutoverInputs(tooSmallReserve, now).errors.some(x => x.includes("at least 100,000")));

const failedEvidenceFetch = async url => {
  if (String(url).endsWith("/actions/runs/105")) {
    return jsonResponse({ ...successfulCutoverEvidenceRun, conclusion: "failure" });
  }
  return fakeFetch(url);
};
await assert.rejects(
  verifyProductionCutoverEvidence(validEnv(), failedEvidenceFetch, now),
  /D1, Time Travel, Queue, and Pages evidence must be a completed successful/,
);

console.log("PASS production cutover preflight: production authorization, backup checksum/freshness, fixed D1 hard stop and reserve, live evidence workflow, service-key audit, restore rehearsal, candidate/main tree identity, and unchanged restore migration/replay files.");

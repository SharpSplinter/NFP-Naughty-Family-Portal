import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import process from "node:process";

const ACCOUNT_ID = "6c03b978ed9a59adc3f61c715bdad45c";
const DATABASE_ID = "bbbe128a-c5cc-46ec-b8ef-93860183e795";
const WORKER_NAME = "naughtyfamily-api";
const WORKER_URL = "https://naughtyfamily-api.kboone801.workers.dev";
const PAGES_NAME = "naughtyfamily";
const PAGES_DOMAIN = "naughtyfamily.pages.dev";
const REPOSITORY_ID = "1410860936";
const DAILY_READ_HARD_STOP = 4_000_000;
const DAILY_READ_RESERVE = 100_000;
const DAILY_WRITE_URGENT = 95_000;
const KNOWN_DATABASES = new Set([
  DATABASE_ID,
  "46f7536d-f69c-4304-8b44-615901c60b7c",
]);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function cloudflare(path, { method = "GET", body } = {}) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  assert(token, "CLOUDFLARE_API_TOKEN is missing from the protected production environment.");
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}${path}`);
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true) {
    const codes = (payload?.errors ?? []).map((error) => error.code).filter(Boolean).join(",");
    throw new Error(`Cloudflare read-only evidence request failed: HTTP ${response.status}; error codes=${codes || "unavailable"}.`);
  }
  return payload.result;
}

function sectionBlocks(source, section) {
  const escaped = section.replaceAll(".", "\\.");
  const pattern = new RegExp(`\\[\\[${escaped}\\]\\]([\\s\\S]*?)(?=\\n\\[|$)`, "g");
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

function configValue(block, key) {
  const match = block.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]+)"|([0-9]+))`, "m"));
  if (!match) return undefined;
  return match[1] !== undefined ? match[1] : Number(match[2]);
}

function summarizeConsumer(expected, actual) {
  const settings = actual?.settings ?? {};
  return {
    queue: expected.queue,
    consumerCount: 1,
    script: actual?.script ?? null,
    batchSize: settings.batch_size ?? null,
    expectedBatchSize: expected.max_batch_size,
    maxWaitTimeMs: settings.max_wait_time_ms ?? null,
    expectedMaxWaitTimeMs: expected.max_batch_timeout * 1000,
    maxRetries: settings.max_retries ?? null,
    expectedMaxRetries: expected.max_retries,
    maxConcurrency: settings.max_concurrency ?? null,
    expectedMaxConcurrency: expected.max_concurrency,
    deadLetterQueue: actual?.dead_letter_queue ?? null,
    expectedDeadLetterQueue: expected.dead_letter_queue ?? null,
  };
}

async function main() {
  const now = new Date();
  const utcStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const since = utcStart.toISOString();
  const until = now.toISOString();
  const wrangler = readFileSync("wrangler.toml", "utf8");

  const producerBlock = sectionBlocks(wrangler, "queues.producers")[0];
  assert(producerBlock, "wrangler.toml has no production Queue producer.");
  const producer = {
    binding: configValue(producerBlock, "binding"),
    queue: configValue(producerBlock, "queue"),
  };
  const consumerBlocks = sectionBlocks(wrangler, "queues.consumers");
  assert(consumerBlocks.length === 2, "Expected one main Queue consumer and one DLQ consumer in wrangler.toml.");
  const expectedConsumers = consumerBlocks.map((block) => ({
    queue: configValue(block, "queue"),
    max_batch_size: configValue(block, "max_batch_size"),
    max_batch_timeout: configValue(block, "max_batch_timeout"),
    max_retries: configValue(block, "max_retries"),
    max_concurrency: configValue(block, "max_concurrency"),
    dead_letter_queue: configValue(block, "dead_letter_queue"),
  }));

  const [bookmark, ledgerPayload, usagePayload, workerSettings, queueList, pages] = await Promise.all([
    cloudflare(`/d1/database/${DATABASE_ID}/time_travel/bookmark`),
    cloudflare(`/d1/database/${DATABASE_ID}/query`, {
      method: "POST",
      body: { sql: "SELECT name, applied_at FROM d1_migrations ORDER BY name" },
    }),
    cloudflare(`/d1/insights/databases?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}&order_by=rows_written&limit=1000`),
    cloudflare(`/workers/scripts/${WORKER_NAME}/settings`),
    cloudflare("/queues?per_page=100"),
    cloudflare(`/pages/projects/${PAGES_NAME}`),
  ]);

  const bookmarkValue = bookmark?.bookmark;
  assert(typeof bookmarkValue === "string" && bookmarkValue.length >= 16, "Production D1 Time Travel bookmark was not returned.");

  const ledger = ledgerPayload?.[0]?.results ?? [];
  const appliedNames = ledger.map((row) => String(row.name));
  const releaseMigrationNames = readdirSync("migrations/auth").filter((name) => name.endsWith(".sql")).sort();
  assert(appliedNames.includes("0041_global_company_rank_count.sql"), "Production D1 ledger does not show the already-applied 0041 global company rank baseline.");
  const unknownAppliedMigrations = appliedNames.filter((name) => !releaseMigrationNames.includes(name));
  assert(unknownAppliedMigrations.length === 0, `Production D1 ledger contains migration(s) missing from the release tree: ${unknownAppliedMigrations.join(", ")}.`);
  const pendingMigrations = releaseMigrationNames.filter((name) => !appliedNames.includes(name));
  const latestAppliedMigration = appliedNames.at(-1) ?? null;

  const usageRecords = usagePayload ?? [];
  const insightRowsRead = usageRecords.reduce((sum, row) => sum + Number(row.rows_read ?? 0), 0);
  const evidenceQueryRowsRead = Number(ledgerPayload?.[0]?.meta?.rows_read ?? 0);
  // Conservatively include the ledger SELECT itself even if Insights already captured it.
  const rowsRead = insightRowsRead + evidenceQueryRowsRead;
  const rowsWritten = usageRecords.reduce((sum, row) => sum + Number(row.rows_written ?? 0), 0);
  const unknownWriters = usageRecords.filter((row) =>
    !KNOWN_DATABASES.has(String(row.database_id)) && Number(row.rows_written ?? 0) > 0
  );
  assert(unknownWriters.length === 0, "Unexpected D1 database(s) recorded writes in the current UTC quota window.");
  assert(rowsRead + DAILY_READ_RESERVE <= DAILY_READ_HARD_STOP, "Current D1 reads plus the 100,000-row release reserve exceed the 4,000,000-row cutover stop.");
  assert(rowsWritten < DAILY_WRITE_URGENT, "D1 writes have reached the 95,000-row urgent threshold.");

  const bindings = workerSettings?.bindings ?? [];
  const actualProducerBinding = bindings.find((binding) => binding.type === "queue" && binding.name === producer.binding);
  assert(actualProducerBinding?.queue_name === producer.queue, "Production Worker Queue producer binding differs from wrangler.toml.");

  const queues = queueList ?? [];
  const queueReports = [];
  for (const expected of expectedConsumers) {
    assert(expected.queue, "A Queue consumer in wrangler.toml is missing its queue name.");
    const queue = queues.find((item) => (item.queue_name ?? item.name) === expected.queue);
    assert(queue, `Production Queue ${expected.queue} does not exist in Cloudflare.`);
    const queueId = queue.queue_id ?? queue.id;
    const [detail, metrics] = await Promise.all([
      cloudflare(`/queues/${queueId}`),
      cloudflare(`/queues/${queueId}/metrics`),
    ]);
    const consumers = detail?.consumers ?? [];
    assert(consumers.length === 1, `Queue ${expected.queue} must have exactly one Worker consumer.`);
    const actualConsumer = consumers[0];
    assert(actualConsumer.type === "worker" && actualConsumer.script === WORKER_NAME, `Queue ${expected.queue} consumer does not target ${WORKER_NAME}.`);
    const summary = summarizeConsumer(expected, actualConsumer);
    assert(summary.batchSize === summary.expectedBatchSize, `Queue ${expected.queue} batch size differs from wrangler.toml.`);
    assert(summary.maxWaitTimeMs === summary.expectedMaxWaitTimeMs, `Queue ${expected.queue} batch timeout differs from wrangler.toml.`);
    assert(summary.maxRetries === summary.expectedMaxRetries, `Queue ${expected.queue} retry count differs from wrangler.toml.`);
    assert(summary.maxConcurrency === summary.expectedMaxConcurrency, `Queue ${expected.queue} concurrency differs from wrangler.toml.`);
    assert(summary.deadLetterQueue === summary.expectedDeadLetterQueue, `Queue ${expected.queue} dead-letter target differs from wrangler.toml.`);
    const expectedProducers = expected.queue === producer.queue ? 1 : 0;
    assert((detail?.producers ?? []).length === expectedProducers, `Queue ${expected.queue} producer count differs from wrangler.toml.`);
    const backlogCount = Number(metrics?.backlog_count ?? -1);
    const backlogBytes = Number(metrics?.backlog_bytes ?? -1);
    assert(backlogCount === 0 && backlogBytes === 0, `Queue ${expected.queue} has a non-empty backlog; stop the cutover.`);
    queueReports.push({ ...summary, queueId, producerCount: (detail?.producers ?? []).length, backlogCount, backlogBytes });
  }

  assert(pages?.name === PAGES_NAME, "Cloudflare Pages project name is not naughtyfamily.");
  assert((pages.domains ?? []).includes(PAGES_DOMAIN), "Cloudflare Pages production domain is not naughtyfamily.pages.dev.");
  assert(pages.production_branch === "main", "Cloudflare Pages production branch is not main.");
  assert(String(pages.source?.config?.repo_id ?? "") === REPOSITORY_ID, "Cloudflare Pages project is not linked to the current GitHub repository ID.");
  assert(pages.deployment_configs?.production?.env_vars?.VITE_API_BASE_URL?.value === WORKER_URL, "Cloudflare Pages production API base URL does not target the production Worker.");
  assert(pages.source?.config?.production_deployments_enabled === false, "Automatic Pages production deployments must remain disabled.");
  assert(pages.source?.config?.deployments_enabled === false, "Automatic Pages deployments must remain disabled.");
  assert(pages.source?.config?.preview_deployment_setting === "none", "Pages preview deployments must remain disabled.");

  const latestPageDeployment = pages.latest_deployment?.created_on ?? null;
  const report = {
    generated_at: now.toISOString(),
    utc_usage_window: { since, until },
    database: {
      id: DATABASE_ID,
      applied_migration_count: appliedNames.length,
      latest_applied_migration: latestAppliedMigration,
      pending_migrations: pendingMigrations,
      time_travel_bookmark: bookmarkValue,
    },
    usage: {
      rows_read: rowsRead,
      insights_rows_read: insightRowsRead,
      evidence_query_rows_read: evidenceQueryRowsRead,
      rows_written: rowsWritten,
      read_hard_stop: DAILY_READ_HARD_STOP,
      read_release_reserve: DAILY_READ_RESERVE,
      write_urgent_threshold: DAILY_WRITE_URGENT,
      databases: usageRecords.map((row) => ({
        database_name: row.database_name,
        rows_read: Number(row.rows_read ?? 0),
        rows_written: Number(row.rows_written ?? 0),
        queries: Number(row.queries ?? 0),
      })),
    },
    queues: {
      worker_binding: { binding: producer.binding, queue: producer.queue },
      matched_wrangler_configuration: true,
      queues: queueReports,
    },
    pages: {
      project: PAGES_NAME,
      domain: PAGES_DOMAIN,
      production_branch: pages.production_branch,
      repository_id_matches: true,
      api_base_url: WORKER_URL,
      automatic_production_deployments_enabled: Boolean(pages.source?.config?.production_deployments_enabled),
      automatic_deployments_enabled: Boolean(pages.source?.config?.deployments_enabled),
      preview_deployment_setting: pages.source?.config?.preview_deployment_setting ?? null,
      latest_deployment_at: latestPageDeployment,
      latest_deployment_commit: pages.latest_deployment?.deployment_trigger?.metadata?.commit_hash ?? null,
    },
    changes_performed: false,
  };

  writeFileSync("production-cutover-evidence.json", JSON.stringify(report, null, 2));
  const summary = [
    "## Production cutover evidence — read-only",
    "",
    `- Captured at: ${report.generated_at}`,
    `- D1 Time Travel bookmark: \`${bookmarkValue}\``,
    `- D1 migration ledger: ${appliedNames.length} applied through ${latestAppliedMigration ?? "no migrations"}; ${pendingMigrations.length} release migration(s) pending${pendingMigrations.length ? `: ${pendingMigrations.join(", ")}` : ""}`,
    `- Account-wide D1 rows read: ${rowsRead.toLocaleString("en-US")} / 4,000,000 cutover stop; 100,000-row reserve preserved`,
    `- Account-wide D1 rows written: ${rowsWritten.toLocaleString("en-US")} / 100,000 daily limit; below the 95,000 urgent threshold`,
    "- Production Worker Queue binding and both consumer configurations match wrangler.toml.",
    "- Main Queue and DLQ backlog counts and bytes are both zero.",
    `- Pages project ${PAGES_NAME} has the expected domain, main branch, current repository ID, and production Worker API URL; automatic and preview deployments remain disabled.`,
    `- Latest Pages deployment: ${latestPageDeployment ?? "not available"}; automatic production deployments are disabled.`,
    "- No D1 writes, migrations, Queue changes, Worker deployments, or Pages deployments were performed.",
    "",
    "The complete sanitized report is attached as the production-cutover-evidence artifact.",
    "",
  ].join("\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log("Production cutover evidence checks passed (read-only).");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

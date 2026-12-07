# Production workflow approval model

Only production publication is protected by GitHub's required-reviewer approval gate.

## Approval-gated environments

Keep required reviewers enabled on the `production` environment. It is used only by:
- `.github/workflows/worker-deploy.yml` — the `deploy-worker` job, after the preflight and quality gates pass.
- `.github/workflows/manual-pages-deploy.yml` — the final Pages build, publication, and post-deploy verification job.

The Worker workflow's default `preflight_only=true` path runs without requesting production approval and performs no Cloudflare production changes. When `preflight_only=false`, the preflight completes first; only then does the Worker deployment job request approval.

## Unprotected preparation environment

The backup, read-only cutover evidence, Torn service-key audit, and local SQLite restore rehearsal use the `production-automation` environment. This environment must have **no required reviewers, wait timer, or other deployment protection rules**.

If the credentials currently exist only as environment secrets in `production` or `production-backup`, copy the required secret values into `production-automation` before running these workflows:

- `CLOUDFLARE_API_TOKEN` — encrypted D1 backup and read-only cutover evidence.
- `TORN_API_KEY_SERVICE` — read-only Torn service-key permission audit.
- `PRODUCTION_D1_BACKUP_PASSWORD` — encrypt/decrypt backup and local restore rehearsal.
- `PRODUCTION_D1_BACKUP_URL` — restore rehearsal when using the externally retained backup source.

Do not remove the existing secrets from the protected environments; the final Worker and Pages deployment workflows continue using `production` for their Cloudflare deployment credential. Repository-level secrets with the same names may also satisfy the preparation jobs, if already configured.

## Safety boundaries

- No automatic production Worker or Pages deployment is introduced.
- Pages publication still requires explicit workflow-dispatch authorization and a successful same-commit Worker deployment.
- Worker production migrations and publication remain behind the `production` environment approval.
- Preparation workflows remain read-only against production except for the explicit D1 export operation; the restore rehearsal uses local SQLite only.
- Never put API keys, passwords, signed backup URLs, or plaintext SQL in workflow inputs, logs, or artifacts.

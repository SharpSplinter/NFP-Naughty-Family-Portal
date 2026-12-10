# Production acceptance checklist

**Scope:** remaining P2 hands-on acceptance for the Naughty Family Portal.  
**Policy:** use the real consenting account owner and their own Custom Torn/TornStats key. Do not place keys or personal values in screenshots, issue comments, logs, or test fixtures. No synthetic member identities should be inserted into production D1.

## Required real-account checks

- [ ] Dyhr signs in with his own valid Torn key and sees global Admin Portal capabilities; verify the built-in grant cannot be revoked or disabled through ordinary admin controls.
- [ ] A non-admin member signs in and cannot access global administration routes or data.
- [ ] An organization admin with faction API permissions but without Leader/Co-lead position can manage the organization; a key without faction permissions is rejected.
- [ ] Member-owned Private Live connect/refresh returns only the owner's bars and cooldowns. Verify sharing is Self by default and each wider visibility choice is independently respected.
- [ ] Detailed networth remains absent unless the member separately opts in; revoke consent and verify the next snapshot no longer includes detailed networth.
- [ ] Halloween current-event summaries and historical event-log collection work only with the required member key selections and explicit consent. Verify collection windows and missing-coverage states.
- [ ] Christmas Town collection remains member-private and honors the member's own history permission.
- [ ] TornStats Donor Key collection uses the configured faction key; a sister faction inherits the primary key only when the organization is an Alliance and TornStats Main/Sister configuration grants access.
- [ ] Stale/missing TornStats spy data uses the intended targeted Torn personal-stat fallback and reports freshness/source state without silently substituting zero.
- [ ] Member, faction, and company API requests stay within the expected request budget during a manual refresh and scheduled refresh.
- [ ] Mobile layout, keyboard navigation, labels, focus states, and admin/non-admin access are reviewed on a real device.
- [ ] Rate-limit, timeout, and retry behavior is exercised without creating duplicate Queue jobs or excessive D1 writes.

## Automated regression coverage

Run `npm ci`, `npm run typecheck`, `npm test`, and `npm run build` on the exact PR head. The test suite must include multi-tenant isolation fixtures with at least two distinct organizations, an active sister faction, a removed faction, and a member who changes faction before the legacy data-plane migration can be considered complete.

## Acceptance evidence

Record only pass/fail, feature version, sanitized timestamps, and non-sensitive error codes. Do not record Torn/TornStats keys, private bars, networth values, personal event logs, or raw member API responses.

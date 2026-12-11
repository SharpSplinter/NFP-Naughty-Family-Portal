from __future__ import annotations

import ast
import pathlib
import re
import sqlite3

ROOT = pathlib.Path(__file__).resolve().parents[1]
connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys=OFF")

migrations = sorted((ROOT / "migrations" / "auth").glob("*.sql"))
for migration in migrations:
    try:
        connection.executescript(migration.read_text(encoding="utf-8"))
    except sqlite3.Error as error:
        raise SystemExit(f"Auth migration {migration.name} failed: {error}") from error

worker = (ROOT / "src" / "worker" / "index.ts").read_text(encoding="utf-8")
route_start = worker.index('if (url.pathname === "/api/organization/export"')
route_end = worker.index('if (url.pathname === "/api/organization/bootstrap"', route_start)
route = worker[route_start:route_end]
query_start = route.index("const [\n        membershipRows, rosterRows")
query_end = route.index("\n      ])", query_start)
query_source = route[query_start:query_end]
pattern = re.compile(
    r'db\.prepare\("([^"]*)"\s*\+\s*activeOrganizationFactionFilter\s*\+\s*"([^"]*)"\)\.bind\(scope\.organizationId\)'
)
matches = pattern.findall(query_source)
if len(matches) != 19:
    raise SystemExit(f"Expected 19 organization export queries; found {len(matches)}")

active_faction_subquery = "(SELECT faction_id FROM organization_factions WHERE organization_id = ? AND status = 'active')"
for index, (prefix, suffix) in enumerate(matches, start=1):
    sql = ast.literal_eval('"' + prefix + '"') + active_faction_subquery + ast.literal_eval('"' + suffix + '"')
    try:
        connection.execute(sql, ("org-test",)).fetchall()
    except sqlite3.Error as error:
        raise SystemExit(f"Organization export query {index} failed against the migrated schema: {error}\n{sql}") from error

print(f"Organization export SQL schema checks passed ({len(migrations)} auth migrations, {len(matches)} queries).")

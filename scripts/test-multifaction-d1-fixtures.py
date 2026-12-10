#!/usr/bin/env python3
"""Execute the Worker tenant-scoped directory SQL against a two-organization SQLite fixture."""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "src/worker/index.ts").read_text(encoding="utf-8")


def extract_sql(marker: str, prefix: str = r'\.prepare\(\s*"') -> str:
    start = SOURCE.find(marker)
    assert start >= 0, f"source marker missing: {marker}"
    match = re.search(prefix + r'([^"]+)"', SOURCE[start:])
    assert match, f"SQL literal missing after: {marker}"
    return match.group(1)


active_sql = extract_sql("async function isActiveOrganizationFaction")
active_ids_sql = extract_sql("async function loadActiveOrganizationFactionIds")
credential_sql = extract_sql("SELECT c.ciphertext, c.iv FROM organization_credentials", prefix="")
director_list_sql = extract_sql("const rows = await db.prepare(\"SELECT player_id AS playerId, player_name AS directorName")
star_counts_sql = extract_sql("const counts = await db.prepare(\"SELECT company_rating AS starRating")
director_history_sql = extract_sql("const snapshots = await db.prepare(\"SELECT snapshot_day AS day")

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE organizations (organization_id TEXT PRIMARY KEY, status TEXT NOT NULL);
CREATE TABLE organization_factions (
  faction_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, relationship TEXT NOT NULL,
  status TEXT NOT NULL
);
CREATE TABLE organization_credentials (
  organization_id TEXT NOT NULL, faction_id TEXT NOT NULL, provider TEXT NOT NULL,
  validation_status TEXT NOT NULL, ciphertext TEXT NOT NULL, iv TEXT NOT NULL
);
CREATE TABLE faction_member_cache (
  player_id TEXT NOT NULL, player_name TEXT NOT NULL, faction_id TEXT NOT NULL,
  company_id TEXT, company_name TEXT, company_type TEXT, company_type_id INTEGER,
  company_rating INTEGER, daily_income INTEGER, weekly_income INTEGER,
  is_director INTEGER NOT NULL, updated_at TEXT
);
CREATE TABLE faction_director_snapshots (
  player_id TEXT NOT NULL, company_id TEXT NOT NULL, faction_id TEXT,
  snapshot_day TEXT NOT NULL, profile_json TEXT NOT NULL, stock_json TEXT, fetched_at TEXT
);
CREATE TABLE faction_star_weekly_counts (
  faction_id TEXT NOT NULL, week_key TEXT NOT NULL, star_rating INTEGER NOT NULL,
  company_count INTEGER NOT NULL, captured_at TEXT NOT NULL
);
""")
db.executemany("INSERT INTO organizations VALUES (?, ?)", [
    ("org-alpha", "active"), ("org-beta", "active"), ("org-paused", "suspended")
])
db.executemany("INSERT INTO organization_factions VALUES (?, ?, ?, ?)", [
    ("100", "org-alpha", "primary", "active"),
    ("101", "org-alpha", "sister", "active"),
    ("200", "org-beta", "primary", "active"),
    ("300", "org-alpha", "sister", "removed"),
    ("400", "org-paused", "primary", "active"),
])
db.executemany("INSERT INTO organization_credentials VALUES (?, ?, 'torn', 'valid', ?, ?)", [
    ("org-alpha", "100", "cipher-alpha-100", "iv-a"),
    ("org-alpha", "101", "cipher-alpha-101", "iv-b"),
    ("org-beta", "200", "cipher-beta-200", "iv-c"),
    ("org-alpha", "300", "cipher-removed", "iv-d"),
    ("org-paused", "400", "cipher-paused", "iv-e"),
])
db.executemany("INSERT INTO faction_member_cache VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)", [
    ("9001", "Alpha Director", "100", "501", "Alpha Co", "Retail", 1, 10, 100, 700, "2026-12-01"),
    ("9002", "Alpha Sister Director", "101", "502", "Sister Co", "Retail", 1, 9, 90, 600, "2026-12-01"),
    ("9003", "Beta Director", "200", "503", "Beta Co", "Retail", 1, 8, 80, 500, "2026-12-01"),
    ("9004", "Removed Director", "300", "504", "Removed Co", "Retail", 1, 7, 70, 400, "2026-12-01"),
])
# Player 9001 moved from faction 100 to faction 200. Historical snapshots retain lineage.
db.executemany("INSERT INTO faction_director_snapshots VALUES (?, ?, ?, ?, ?, ?, ?)", [
    ("9001", "501", "100", "2026-11-01", "{}", None, "2026-11-01T00:00:00Z"),
    ("9001", "505", "200", "2026-12-01", "{}", None, "2026-12-01T00:00:00Z"),
])
db.executemany("INSERT INTO faction_star_weekly_counts VALUES (?, '2026-11-29', ?, ?, '2026-12-01T00:00:00Z')", [
    ("100", 10, 1), ("101", 9, 1), ("200", 8, 1), ("300", 7, 1)
])

# Active registry enumeration excludes removed factions and suspended organizations.
active_ids = [row[0] for row in db.execute(active_ids_sql)]
assert active_ids == ["100", "101", "200"], active_ids
assert db.execute(active_sql, ("100",)).fetchone() == (1,)
assert db.execute(active_sql, ("300",)).fetchone() is None
assert db.execute(active_sql, ("400",)).fetchone() is None

# Credential resolution is faction-specific and only returns credentials for active registrations.
for faction_id, expected_cipher in [("100", "cipher-alpha-100"), ("101", "cipher-alpha-101"), ("200", "cipher-beta-200")]:
    row = db.execute(credential_sql, (faction_id, "torn")).fetchone()
    assert row == (expected_cipher, {"100": "iv-a", "101": "iv-b", "200": "iv-c"}[faction_id]), (faction_id, row)
assert db.execute(credential_sql, ("300", "torn")).fetchone() is None
assert db.execute(credential_sql, ("400", "torn")).fetchone() is None

# Directory rows and weekly star distributions are isolated by faction.
for faction_id, expected_player in [("100", "9001"), ("101", "9002"), ("200", "9003")]:
    directors = db.execute(director_list_sql, (faction_id,)).fetchall()
    assert [row[0] for row in directors] == [expected_player], (faction_id, directors)
    counts = db.execute(star_counts_sql, (faction_id,)).fetchall()
    assert len(counts) == 1, (faction_id, counts)
assert db.execute(director_list_sql, ("300",)).fetchall()[0][0] == "9004"

# A moved member's historical director rows are never relabelled into the new faction.
old_history = db.execute(director_history_sql, ("9001", "501", "100")).fetchall()
new_history = db.execute(director_history_sql, ("9001", "505", "200")).fetchall()
cross_history = db.execute(director_history_sql, ("9001", "501", "200")).fetchall()
assert len(old_history) == 1 and len(new_history) == 1 and cross_history == []


# Replay the real 0046 lineage migration against its pre-migration schema.
# A unique current cache match can be attributed; an ambiguous player/company
# pair present in multiple faction caches must remain unassigned.
migration_db = sqlite3.connect(":memory:")
migration_db.executescript("""
CREATE TABLE faction_member_cache (
  player_id TEXT NOT NULL, company_id TEXT, faction_id TEXT NOT NULL,
  is_director INTEGER NOT NULL
);
CREATE TABLE faction_director_snapshots (
  player_id TEXT NOT NULL, company_id TEXT NOT NULL, snapshot_day TEXT NOT NULL,
  profile_json TEXT NOT NULL, stock_json TEXT, fetched_at TEXT
);
CREATE TABLE faction_star_weekly_counts (
  week_key TEXT NOT NULL, star_rating INTEGER NOT NULL, company_count INTEGER NOT NULL,
  captured_at TEXT NOT NULL, PRIMARY KEY (week_key, star_rating)
);
INSERT INTO faction_member_cache VALUES
  ('9101', '601', '100', 1),
  ('9102', '602', '200', 1),
  ('9103', '603', '100', 1),
  ('9103', '603', '200', 1);
INSERT INTO faction_director_snapshots VALUES
  ('9101', '601', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z'),
  ('9102', '602', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z'),
  ('9103', '603', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z');
INSERT INTO faction_star_weekly_counts VALUES
  ('2026-11-29', 10, 2, '2026-12-01T00:00:00Z');
""")
migration_sql = (ROOT / "migrations/auth/0046_faction_director_tenant_lineage.sql").read_text(encoding="utf-8")
migration_db.executescript(migration_sql)
lineage = dict(migration_db.execute("SELECT player_id, faction_id FROM faction_director_snapshots").fetchall())
assert lineage == {"9101": "100", "9102": "200", "9103": None}, lineage
legacy_star_rows = migration_db.execute(
    "SELECT faction_id, week_key, star_rating, company_count FROM faction_star_weekly_counts"
).fetchall()
assert legacy_star_rows == [("8317", "2026-11-29", 10, 2)], legacy_star_rows
migration_db.close()

print("Two-organization D1-style tenant directory fixtures passed.")

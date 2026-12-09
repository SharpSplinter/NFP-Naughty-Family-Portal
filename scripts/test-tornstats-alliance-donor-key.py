#!/usr/bin/env python3
"""Regression-test the Worker SQL that resolves TornStats alliance Donor Keys."""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
worker = (ROOT / "src/worker/index.ts").read_text(encoding="utf-8")
match = re.search(r'"(SELECT COALESCE\(own\.ciphertext, inherited\.ciphertext\).*?)"', worker)
assert match, "Worker must retain the alliance-aware encrypted TornStats credential lookup SQL"
lookup_sql = match.group(1)

connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys = ON")
connection.execute("CREATE TABLE players (player_id TEXT PRIMARY KEY)")
connection.executemany("INSERT INTO players(player_id) VALUES (?)", [("351311",), ("1001",), ("1002",), ("2001",), ("3001",)])
connection.executescript((ROOT / "migrations/auth/0043_organization_faction_registry.sql").read_text(encoding="utf-8"))

now = "2026-12-09T00:00:00Z"
connection.execute("INSERT INTO organizations VALUES ('alliance-A', 'Alliance A', 'alliance', '1001', 'active', ?, ?)", (now, now))
connection.executemany(
    "INSERT INTO organization_factions VALUES (?, 'alliance-A', ?, ?, 'active', '1001', ?, ?)",
    [("100", "Main A", "primary", now, now), ("101", "Sister A1", "sister", now, now), ("102", "Sister A2", "sister", now, now)],
)
connection.execute("INSERT INTO organizations VALUES ('faction-B', 'Faction B', 'faction', '2001', 'active', ?, ?)", (now, now))
connection.execute("INSERT INTO organization_factions VALUES ('200', 'faction-B', 'Independent B', 'primary', 'active', '2001', ?, ?)", (now, now))
connection.execute("INSERT INTO organizations VALUES ('alliance-C', 'Alliance C', 'alliance', '3001', 'active', ?, ?)", (now, now))
connection.executemany(
    "INSERT INTO organization_factions VALUES (?, 'alliance-C', ?, ?, 'active', '3001', ?, ?)",
    [("300", "Main C", "primary", now, now), ("301", "Sister C1", "sister", now, now)],
)

credentials = [
    ("alliance-A", "100", "tornstats", "encrypted-main-A", "iv-A", "A1001", "valid", "1001", now, now),
    ("alliance-A", "102", "tornstats", "encrypted-sister-A2", "iv-A2", "A1022", "valid", "1002", now, now),
    ("faction-B", "200", "tornstats", "encrypted-faction-B", "iv-B", "B2001", "valid", "2001", now, now),
    ("alliance-C", "301", "tornstats", "encrypted-sister-C1", "iv-C", "C3011", "valid", "3001", now, now),
]
connection.executemany(
    "INSERT INTO organization_credentials (organization_id, faction_id, provider, ciphertext, iv, last_four, validation_status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    credentials,
)

def resolved(faction_id):
    return connection.execute(lookup_sql, (faction_id,)).fetchone()

assert resolved("100") == ("encrypted-main-A", "iv-A"), "main faction must use its own key"
assert resolved("101") == ("encrypted-main-A", "iv-A"), "alliance sister without its own key must inherit main key"
assert resolved("102") == ("encrypted-sister-A2", "iv-A2"), "a sister's own key must override inherited main key"
assert resolved("200") == ("encrypted-faction-B", "iv-B"), "standalone faction must use its own key"
assert resolved("301") == ("encrypted-sister-C1", "iv-C"), "another alliance must not borrow a different alliance's key"
connection.execute("UPDATE organizations SET organization_type = 'faction' WHERE organization_id = 'alliance-A'")
assert resolved("101") is None, "a standalone faction workspace must not inherit its primary key"
connection.execute("UPDATE organizations SET organization_type = 'alliance' WHERE organization_id = 'alliance-A'")
connection.execute("UPDATE organization_credentials SET validation_status = 'disabled' WHERE organization_id = 'alliance-A' AND faction_id = '100' AND provider = 'tornstats'")
assert resolved("101") is None, "disabled primary Donor Key must not be inherited"
print("TornStats alliance Donor Key regression checks passed (7 cases).")

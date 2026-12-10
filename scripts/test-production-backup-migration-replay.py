from __future__ import annotations

import hashlib
import importlib.util
import sqlite3
import tempfile
from pathlib import Path

module_path = Path(__file__).with_name("replay-production-backup-migrations.py")
spec = importlib.util.spec_from_file_location("production_backup_replay", module_path)
assert spec and spec.loader
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    migrations = root / "migrations"
    migrations.mkdir()
    sql = root / "restored.sql"

    # Model the current production backup after migration 0046:
    # 17 historical ledger entries + migrations 0013-0046 = 51 entries.
    statements = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
        "CREATE TABLE companies (id INTEGER PRIMARY KEY, company_name TEXT NOT NULL);",
        "CREATE TABLE gym_training_collection_jobs (id INTEGER PRIMARY KEY);",
        "INSERT INTO companies (id, company_name) VALUES (1, 'Company A'), (2, 'Company B');",
        "CREATE TABLE archive_children (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL, FOREIGN KEY(parent_id) REFERENCES archive_parents(id));",
        "INSERT INTO archive_children (id, parent_id) VALUES (1, 7);",
        "CREATE TABLE archive_parents (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
        "INSERT INTO archive_parents (id, label) VALUES (7, 'Parent declared after child');",
        "CREATE TABLE global_company_rank_snapshot_meta_fixture (id INTEGER PRIMARY KEY);",
        "CREATE TABLE global_star_income_buffers (reporting_day TEXT NOT NULL, company_type_id INTEGER NOT NULL, company_type TEXT NOT NULL, star_rating REAL NOT NULL, min_weekly_income REAL NOT NULL, max_weekly_income REAL NOT NULL, company_count INTEGER NOT NULL CHECK(company_count > 0), source_started_at TEXT NOT NULL, captured_at TEXT NOT NULL, PRIMARY KEY(reporting_day, company_type_id, star_rating));",
        "INSERT INTO global_star_income_buffers VALUES ('2026-11-22', 28, 'Oil Rig', 8, 100, 300, 3, '2026-11-22T00:10:00.000Z', '2026-11-22T00:20:00.000Z');",
        "CREATE TABLE global_star_income_buffer_snapshots (reporting_day TEXT PRIMARY KEY, scheduled_at TEXT NOT NULL, source_started_at TEXT NOT NULL, source_completed_at TEXT NOT NULL, company_count INTEGER NOT NULL, benchmark_company_count INTEGER NOT NULL, company_type_count INTEGER NOT NULL, captured_at TEXT NOT NULL);",
        "INSERT INTO global_star_income_buffer_snapshots VALUES ('2026-11-22', '2026-11-22T00:10:00.000Z', '2026-11-22T00:10:00.000Z', '2026-11-22T00:20:00.000Z', 12000, 3, 28, '2026-11-22T00:20:00.000Z');",
        "CREATE TABLE migration_child (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id));",
        "CREATE TABLE faction_weekly_boundary_runs (faction_id TEXT NOT NULL, boundary_at TEXT NOT NULL, stats_run_id TEXT, gym_energy_run_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY(faction_id, boundary_at));",
        "CREATE TABLE faction_member_cache (player_id TEXT NOT NULL, company_id TEXT, faction_id TEXT NOT NULL, is_director INTEGER NOT NULL);",
        "INSERT INTO faction_member_cache VALUES ('9101', '601', '100', 1), ('9102', '602', '200', 1), ('9103', '603', '100', 1), ('9103', '603', '200', 1);",
        "CREATE TABLE faction_director_snapshots (player_id TEXT NOT NULL, company_id TEXT NOT NULL, snapshot_day TEXT NOT NULL, profile_json TEXT NOT NULL, stock_json TEXT, fetched_at TEXT);",
        "INSERT INTO faction_director_snapshots VALUES ('9101', '601', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z'), ('9102', '602', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z'), ('9103', '603', '2026-11-01', '{}', NULL, '2026-11-01T00:00:00Z');",
        "CREATE TABLE faction_star_weekly_counts (week_key TEXT NOT NULL, star_rating INTEGER NOT NULL, company_count INTEGER NOT NULL, captured_at TEXT NOT NULL, PRIMARY KEY(week_key, star_rating));",
        "INSERT INTO faction_star_weekly_counts VALUES ('2026-11-29', 10, 2, '2026-12-01T00:00:00Z');",
    ]
    for index in range(17):
        statements.append("INSERT INTO d1_migrations (name) VALUES ('base_migration_%02d.sql');" % index)
    sql.write_text("\n".join(statements) + "\n", encoding="utf-8")

    for number in range(13, 48):
        if number == 13:
            body = "ALTER TABLE companies ADD COLUMN notes TEXT;"
        elif number == 14:
            body = "CREATE TABLE migration_child (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, FOREIGN KEY(company_id) REFERENCES companies(id));"
        elif number == 38:
            body = "CREATE TABLE global_company_rank_snapshot_meta_fixture (id INTEGER PRIMARY KEY);"
        elif number == 39:
            body = "DROP TABLE IF EXISTS discord_alert_poll_history; DROP TABLE IF EXISTS discord_alert_poll_health;"
        elif number == 40:
            body = (
                "CREATE TABLE global_star_income_buffers (reporting_day TEXT NOT NULL, company_type_id INTEGER NOT NULL, "
                "company_type TEXT NOT NULL, star_rating REAL NOT NULL, min_weekly_income REAL NOT NULL, max_weekly_income REAL NOT NULL, "
                "company_count INTEGER NOT NULL CHECK(company_count > 0), source_started_at TEXT NOT NULL, captured_at TEXT NOT NULL, "
                "PRIMARY KEY(reporting_day, company_type_id, star_rating));"
                "\nCREATE TABLE global_star_income_buffer_snapshots (reporting_day TEXT PRIMARY KEY, scheduled_at TEXT NOT NULL, "
                "source_started_at TEXT NOT NULL, source_completed_at TEXT NOT NULL, company_count INTEGER NOT NULL, "
                "benchmark_company_count INTEGER NOT NULL, company_type_count INTEGER NOT NULL, captured_at TEXT NOT NULL);"
            )
        elif number == 44:
            body = "ALTER TABLE global_star_income_buffers ADD COLUMN third_lowest_weekly_income REAL;"
        elif number == 45:
            body = "CREATE TABLE faction_ranked_war_cache_fixture (faction_id TEXT PRIMARY KEY, captured_at TEXT NOT NULL);"
        elif number == 46:
            body = "ALTER TABLE companies ADD COLUMN tenant_fixture TEXT;"
        elif number == 47:
            body = (
                "ALTER TABLE gym_training_collection_jobs ADD COLUMN stop_before_timestamp INTEGER; "
                "ALTER TABLE gym_training_collection_jobs ADD COLUMN last_battle_stats_signature TEXT;"
            )
        else:
            body = f"CREATE TABLE migration_test_{number} (id INTEGER PRIMARY KEY);"
        filename = f"{number:04d}_fixture.sql"
        (migrations / filename).write_text(body + "\n", encoding="utf-8")
        if number < 47:
            with sql.open("a", encoding="utf-8") as stream:
                stream.write("INSERT INTO d1_migrations (name) VALUES ('" + filename + "');\n")

    original_sql = sql.read_text(encoding="utf-8")
    sql_hash = hashlib.sha256(sql.read_bytes()).hexdigest()

    result = module.replay_backup(sql, migrations, sql_hash)
    assert result["result"] == "success"
    assert result["starting_migration_count"] == 51
    assert result["final_migration_count"] == 52
    assert result["replayed_migrations"] == ["0047_fixture.sql"]
    assert result["preserved_existing_tables"] == result["starting_application_table_count"]
    assert result["row_count_decreases"] == 0
    assert result["foreign_key_violations"] == 0

    # Verify migration 0044 preserves historical benchmark rows and leaves
    # the new third-lowest field unavailable until a complete CSV capture writes it.
    verification = sqlite3.connect(":memory:")
    try:
        verification.executescript(original_sql)
        migrations_root = Path(__file__).resolve().parents[1] / "migrations" / "auth"
        migration_0044 = (migrations_root / "0044_third_lowest_star_income_buffer.sql").read_text(encoding="utf-8")
        migration_0045 = (migrations_root / "0045_tornstats_battle_stats.sql").read_text(encoding="utf-8")
        migration_0046 = (migrations_root / "0046_faction_director_tenant_lineage.sql").read_text(encoding="utf-8")
        verification.executescript(migration_0044)
        verification.executescript(migration_0045)
        verification.executescript(migration_0046)
        income_rows = verification.execute(
            "SELECT star_rating, company_count, min_weekly_income, max_weekly_income, third_lowest_weekly_income "
            "FROM global_star_income_buffers WHERE reporting_day='2026-11-22'"
        ).fetchall()
        assert income_rows == [(8.0, 3, 100.0, 300.0, None)]
        benchmark_count = verification.execute(
            "SELECT benchmark_company_count FROM global_star_income_buffer_snapshots WHERE reporting_day='2026-11-22'"
        ).fetchone()[0]
        assert benchmark_count == 3
        lineage = dict(verification.execute("SELECT player_id, faction_id FROM faction_director_snapshots").fetchall())
        assert lineage == {"9101": "100", "9102": "200", "9103": None}, lineage
        star_rows = verification.execute(
            "SELECT faction_id, week_key, star_rating, company_count FROM faction_star_weekly_counts"
        ).fetchall()
        assert star_rows == [("8317", "2026-11-29", 10, 2)], star_rows
        assert verification.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='faction_star_weekly_counts_legacy'"
        ).fetchone() is None
        boundary_columns = {
            row[1] for row in verification.execute("PRAGMA table_info('faction_weekly_boundary_runs')").fetchall()
        }
        assert "battle_stats_run_id" in boundary_columns
        for table in ("faction_battle_stats_collection_runs", "faction_battle_stat_snapshots", "faction_ranked_war_cache"):
            assert verification.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone()
    finally:
        verification.close()

    # Every previously applied migration through 0046 must be present.
    missing_prior_sql = original_sql.replace(
        "INSERT INTO d1_migrations (name) VALUES ('0046_fixture.sql');\n", ""
    )
    sql.write_text(missing_prior_sql, encoding="utf-8")
    missing_prior_hash = hashlib.sha256(sql.read_bytes()).hexdigest()
    try:
        module.replay_backup(sql, migrations, missing_prior_hash)
        raise AssertionError("Expected a missing prior migration to be rejected.")
    except RuntimeError as error:
        assert "missing applied migrations" in str(error)

    # A code-only release is valid when the latest candidate migration is
    # already present in the production backup: the replay is a no-op.
    sql.write_text(
        original_sql
        + "INSERT INTO d1_migrations (name) VALUES ('0047_fixture.sql');\n",
        encoding="utf-8",
    )
    already_applied_hash = hashlib.sha256(sql.read_bytes()).hexdigest()
    already_applied = module.replay_backup(sql, migrations, already_applied_hash)
    assert already_applied["result"] == "success"
    assert already_applied["starting_migration_count"] == 52
    assert already_applied["final_migration_count"] == 52
    assert already_applied["replayed_migrations"] == []
    assert already_applied["row_count_decreases"] == 0
    assert already_applied["foreign_key_violations"] == 0

    # The additive migration may not reduce rows in a retained table.
    sql.write_text(original_sql, encoding="utf-8")
    target = migrations / "0047_fixture.sql"
    original_target = target.read_text(encoding="utf-8")
    target.write_text(
        "DELETE FROM companies;\n"
        "ALTER TABLE gym_training_collection_jobs ADD COLUMN stop_before_timestamp INTEGER;\n"
        "ALTER TABLE gym_training_collection_jobs ADD COLUMN last_battle_stats_signature TEXT;\n",
        encoding="utf-8",
    )
    try:
        module.replay_backup(sql, migrations, sql_hash)
        raise AssertionError("Expected a retained-table row count decrease to be rejected.")
    except RuntimeError as error:
        assert "row counts decreased" in str(error)

    # The additive migration may not drop any pre-existing table.
    sql.write_text(original_sql, encoding="utf-8")
    target.write_text(
        "DROP TABLE companies;\n"
        "ALTER TABLE global_star_income_buffers ADD COLUMN test_extra TEXT;\n",
        encoding="utf-8",
    )
    try:
        module.replay_backup(sql, migrations, sql_hash)
        raise AssertionError("Expected a table drop to be rejected.")
    except RuntimeError as error:
        assert "table present in the restored backup disappeared" in str(error)
    finally:
        target.write_text(original_target, encoding="utf-8")

    try:
        module.replay_backup(sql, migrations, "0" * 64)
        raise AssertionError("Expected a checksum mismatch to be rejected.")
    except RuntimeError as error:
        assert "SHA-256 did not match" in str(error)

    # The current production release now has migration 0048 pending after 0047.
    # Verify the same validator derives that newer tip and ledger count correctly.
    migrations_48 = root / "migrations-0048"
    migrations_48.mkdir()
    for prior_migration in migrations.glob("*.sql"):
        (migrations_48 / prior_migration.name).write_bytes(prior_migration.read_bytes())
    migration_0048 = migrations_48 / "0048_fixture.sql"
    migration_0048.write_text(
        "CREATE TABLE member_battle_stats_snapshots (snapshot_id TEXT PRIMARY KEY, captured_at TEXT NOT NULL);\n"
        "CREATE INDEX idx_member_battle_stats_refresh_attempt ON member_battle_stats_snapshots(captured_at);\n",
        encoding="utf-8",
    )
    snapshot_48 = root / "restored-through-0047.sql"
    snapshot_48.write_text(
        original_sql
        + "\n" + (migrations / "0047_fixture.sql").read_text(encoding="utf-8")
        + "\nINSERT INTO d1_migrations (name) VALUES ('0047_fixture.sql');\n",
        encoding="utf-8",
    )
    snapshot_48_hash = hashlib.sha256(snapshot_48.read_bytes()).hexdigest()
    release_48 = module.replay_backup(snapshot_48, migrations_48, snapshot_48_hash)
    assert release_48["result"] == "success"
    assert release_48["starting_migration_count"] == 52
    assert release_48["final_migration_count"] == 53
    assert release_48["replayed_migrations"] == ["0048_fixture.sql"]
    assert release_48["row_count_decreases"] == 0
    assert release_48["foreign_key_violations"] == 0

    # The current production release now has migration 0049 pending after 0048.
    # Preserve the older 0047/0048 fixtures above while exercising the newest tip.
    migrations_49 = root / "migrations-0049"
    migrations_49.mkdir()
    for prior_migration in migrations_48.glob("*.sql"):
        (migrations_49 / prior_migration.name).write_bytes(prior_migration.read_bytes())
    migration_0049 = migrations_49 / "0049_fixture.sql"
    migration_0049.write_text(
        "CREATE TABLE faction_live_member_status_cache ("
        "faction_id TEXT PRIMARY KEY, captured_at TEXT, "
        "member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0), "
        "members_json TEXT NOT NULL DEFAULT '[]', last_attempt_at TEXT, "
        "last_error TEXT, updated_at TEXT NOT NULL);\n",
        encoding="utf-8",
    )
    snapshot_49 = root / "restored-through-0048.sql"
    snapshot_49.write_text(
        snapshot_48.read_text(encoding="utf-8")
        + "\n" + migration_0048.read_text(encoding="utf-8")
        + "\nINSERT INTO d1_migrations (name) VALUES ('0048_fixture.sql');\n",
        encoding="utf-8",
    )
    snapshot_49_hash = hashlib.sha256(snapshot_49.read_bytes()).hexdigest()
    release_49 = module.replay_backup(snapshot_49, migrations_49, snapshot_49_hash)
    assert release_49["result"] == "success"
    assert release_49["starting_migration_count"] == 53
    assert release_49["final_migration_count"] == 54
    assert release_49["replayed_migrations"] == ["0049_fixture.sql"]
    assert release_49["row_count_decreases"] == 0
    assert release_49["foreign_key_violations"] == 0

    # A migration-free release after 0049 has already been applied must pass
    # with an empty pending list and preserve the complete 0049 ledger.
    snapshot_49_applied = root / "restored-through-0049.sql"
    snapshot_49_applied.write_text(
        snapshot_49.read_text(encoding="utf-8")
        + "\n" + migration_0049.read_text(encoding="utf-8")
        + "\nINSERT INTO d1_migrations (name) VALUES ('0049_fixture.sql');\n",
        encoding="utf-8",
    )
    snapshot_49_applied_hash = hashlib.sha256(snapshot_49_applied.read_bytes()).hexdigest()
    release_49_noop = module.replay_backup(snapshot_49_applied, migrations_49, snapshot_49_applied_hash)
    assert release_49_noop["result"] == "success"
    assert release_49_noop["starting_migration_count"] == 54
    assert release_49_noop["final_migration_count"] == 54
    assert release_49_noop["replayed_migrations"] == []
    assert release_49_noop["row_count_decreases"] == 0
    assert release_49_noop["foreign_key_violations"] == 0

print(
    "PASS local production-backup migration replay harness: 51-entry current ledger through 0046, "
    "0047 pending, ambiguous director lineage quarantined, additive schema preservation, integrity, and checksum guard."
)

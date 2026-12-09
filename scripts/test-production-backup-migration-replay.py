from __future__ import annotations

import hashlib
import importlib.util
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

    statements = [
        "PRAGMA defer_foreign_keys=TRUE;",
        "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
        "CREATE TABLE players (player_id TEXT PRIMARY KEY, player_name TEXT NOT NULL);",
        "INSERT INTO players (player_id, player_name) VALUES ('351311', 'Naughty Souls Owner');",
        "CREATE TABLE companies (id INTEGER PRIMARY KEY, company_name TEXT NOT NULL);",
        "INSERT INTO companies (id, company_name) VALUES (1, 'Company A'), (2, 'Company B');",
        "CREATE TABLE archive_children (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL, FOREIGN KEY(parent_id) REFERENCES archive_parents(id));",
        "INSERT INTO archive_children (id, parent_id) VALUES (1, 7);",
        "CREATE TABLE archive_parents (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
        "INSERT INTO archive_parents (id, label) VALUES (7, 'Parent declared after child');",
    ]
    for index in range(15):
        statements.append("INSERT INTO d1_migrations (name) VALUES ('base_migration_%02d.sql');" % index)

    for number in range(13, 44):
        filename = f"{number:04d}_fixture.sql"
        (migrations / filename).write_text(
            f"CREATE TABLE migration_test_{number} (id INTEGER PRIMARY KEY);\n",
            encoding="utf-8",
        )
        statements.append(
            "INSERT INTO d1_migrations (name) VALUES ('" + filename + "');"
        )

    sql.write_text("\n".join(statements) + "\n", encoding="utf-8")
    original_sql = sql.read_text(encoding="utf-8")
    sql_hash = hashlib.sha256(sql.read_bytes()).hexdigest()

    result = module.replay_backup(sql, migrations, sql_hash)
    assert result["result"] == "success"
    assert result["starting_migration_count"] == 46
    assert result["final_migration_count"] == 46
    assert result["replayed_migrations"] == []
    assert result["preserved_existing_tables"] == result["starting_application_table_count"]
    assert result["starting_application_row_count"] == result["final_application_row_count"]
    assert result["row_count_decreases"] == 0
    assert result["foreign_key_violations"] == 0
    assert result["integrity_check"] == "ok"

    # Every checked-in migration must already be present in this production snapshot.
    missing_migration_sql = original_sql.replace(
        "INSERT INTO d1_migrations (name) VALUES ('0039_fixture.sql');\n", ""
    )
    sql.write_text(missing_migration_sql, encoding="utf-8")
    missing_hash = hashlib.sha256(sql.read_bytes()).hexdigest()
    try:
        module.replay_backup(sql, migrations, missing_hash)
        raise AssertionError("Expected a missing applied migration to be rejected.")
    except RuntimeError as error:
        assert "missing applied migrations" in str(error)

    # A migration absent from the checked-in ledger must not be silently accepted as pending.
    sql.write_text(
        original_sql.replace(
            "INSERT INTO d1_migrations (name) VALUES ('0043_fixture.sql');\n", ""
        ),
        encoding="utf-8",
    )
    missing_latest_hash = hashlib.sha256(sql.read_bytes()).hexdigest()
    try:
        module.replay_backup(sql, migrations, missing_latest_hash)
        raise AssertionError("Expected the latest missing migration to be rejected.")
    except RuntimeError as error:
        assert "missing applied migrations" in str(error)

    # The backup must contain the exact expected number of migration ledger entries.
    sql.write_text(
        original_sql + "INSERT INTO d1_migrations (name) VALUES ('unexpected_extra.sql');\n",
        encoding="utf-8",
    )
    extra_hash = hashlib.sha256(sql.read_bytes()).hexdigest()
    try:
        module.replay_backup(sql, migrations, extra_hash)
        raise AssertionError("Expected an unexpected migration ledger entry to be rejected.")
    except RuntimeError as error:
        assert "46 applied migration ledger entries" in str(error)

    try:
        module.replay_backup(sql, migrations, "0" * 64)
        raise AssertionError("Expected a checksum mismatch to be rejected.")
    except RuntimeError as error:
        assert "SHA-256 did not match" in str(error)

print(
    "PASS local production-backup ledger validation: 46 applied entries through 0043, "
    "no pending migrations, SQLite integrity, foreign keys, preserved tables and rows, and checksum guard."
)

#!/usr/bin/env python3
"""Offline replay of pending portal D1 migrations against a normalized production export.

This program uses Python's local SQLite library only. It never contacts Cloudflare,
Torn, D1, Queues, or any remote service.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path


FIRST_RELEASE_MIGRATION_NUMBER = 13
EXPECTED_LEGACY_MIGRATION_LEDGER_ENTRIES = 17


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def quote_identifier(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def application_table_counts(connection: sqlite3.Connection) -> dict[str, int]:
    rows = connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' "
        "AND name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY name"
    ).fetchall()
    counts: dict[str, int] = {}
    for (name,) in rows:
        count = connection.execute(
            f"SELECT COUNT(*) FROM {quote_identifier(name)}"
        ).fetchone()[0]
        counts[str(name)] = int(count)
    return counts


def read_migration_ledger(connection: sqlite3.Connection) -> tuple[set[str], set[str]]:
    table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'"
    ).fetchone()
    if not table:
        raise RuntimeError("Restored SQL is missing the d1_migrations ledger table.")
    columns = {
        str(row[1])
        for row in connection.execute("PRAGMA table_info('d1_migrations')").fetchall()
    }
    if "name" not in columns:
        raise RuntimeError("The d1_migrations ledger does not expose a name column.")
    applied = {
        str(row[0])
        for row in connection.execute("SELECT name FROM d1_migrations").fetchall()
    }
    return applied, columns


def record_migration(connection: sqlite3.Connection, columns: set[str], name: str) -> None:
    fields = ["name"]
    values = ["?"]
    parameters: list[str] = [name]
    if "applied_at" in columns:
        fields.append("applied_at")
        values.append("CURRENT_TIMESTAMP")
    connection.execute(
        "INSERT INTO d1_migrations (" + ", ".join(fields) + ") VALUES (" + ", ".join(values) + ")",
        parameters,
    )
    connection.commit()


def replay_backup(
    sql_path: Path,
    migrations_dir:
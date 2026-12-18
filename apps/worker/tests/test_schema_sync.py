"""Guard against drift between the worker's test schema and the real Prisma schema.

The worker bootstraps test databases from tests/fixtures/schema.sql, a hand-kept
copy of apps/web/prisma/schema.prisma (Prisma owns the real schema — there are no
migrations). If a column is added to Prisma but not mirrored here, worker tests
would pass against a schema production never uses. This test fails loudly on any
such drift (it's how the missing status_history table was caught).

It compares the columns with their nullability, and the indexes. SQLite reads the
fixture, so how its SQL is written does not matter.
"""
from __future__ import annotations

import ast
import re
import sqlite3
from pathlib import Path

import pytest

SCHEMA_SQL = Path(__file__).parent / "fixtures" / "schema.sql"
PRISMA = Path(__file__).parents[3] / "apps" / "web" / "prisma" / "schema.prisma"


def _prisma_facts(text: str) -> set[tuple]:
    """("column", table, name, nullable) and ("index", table, columns, unique) of every
    model; a relation field is no column."""
    # Strip // comments first: some contain { }
    # that would otherwise prematurely close the brace-matched model body.
    models = dict(re.findall(r"model\s+(\w+)\s*\{(.*?)\}", re.sub(r"//.*", "", text), re.S))
    out: set[tuple] = set()
    for name, body in models.items():
        for line in filter(None, map(str.strip, body.splitlines())):
            if line.startswith("@@"):
                block = re.fullmatch(r"@@(index|unique)\(\[([\w\s,]+)\]\)", line)
                assert block, f"{name}: this guard does not read {line!r}"
                out.add(("index", name, tuple(re.findall(r"\w+", block[2])), block[1] == "unique"))
                continue
            field, raw_type, *attributes = line.split()
            if raw_type.rstrip("?[]") in models:   # a relation field, not a column
                continue
            out.add(("column", name, field, raw_type.endswith("?")))
            if "@unique" in attributes:
                out.add(("index", name, (field,), True))
    return out


def _sql_facts(text: str) -> set[tuple]:
    """The same of the tables that `text` creates."""
    conn = sqlite3.connect(":memory:")
    conn.executescript(text)
    out: set[tuple] = set()
    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table' "
                                 "AND name NOT LIKE 'sqlite_%'").fetchall():
        for _, column, _, notnull, _, _ in conn.execute(f'PRAGMA table_info("{table}")'):
            out.add(("column", table, column, not notnull))
        for _, index, unique, origin, _ in conn.execute(f'PRAGMA index_list("{table}")').fetchall():
            if origin != "pk":      # not the index SQLite makes itself for a text primary key
                columns = tuple(r[2] for r in conn.execute(f'PRAGMA index_info("{index}")'))
                out.add(("index", table, columns, bool(unique)))
    conn.close()
    return out


def _compare(prisma_text: str, sql_text: str) -> None:
    prisma, sql = _prisma_facts(prisma_text), _sql_facts(sql_text)
    # Nothing read is a broken reader or file, never a match.
    for side, facts in (("schema.prisma", prisma), ("schema.sql", sql)):
        assert {f[0] for f in facts} == {"column", "index"}, f"no column or no index read from {side}"
    assert not prisma - sql, f"schema.sql lacks (Prisma drift): {sorted(prisma - sql, key=str)}"
    assert not sql - prisma, f"schema.sql has, and Prisma has not: {sorted(sql - prisma, key=str)}"


@pytest.mark.skipif(not PRISMA.exists(), reason="prisma schema not present")
def test_schema_sql_matches_prisma_models():
    _compare(PRISMA.read_text(), SCHEMA_SQL.read_text())


_MODEL = "model a {\n  x String @unique\n}\n"
_TABLE = "CREATE TABLE a (x TEXT NOT NULL);"


@pytest.mark.parametrize("prisma,sql", [
    ("", ""), (_MODEL, ""), ("", _TABLE + "CREATE UNIQUE INDEX u ON a(x);"),
    ("model a {\n  x String\n}\n", _TABLE)])
def test_the_guard_fails_when_it_reads_nothing(prisma, sql):
    _compare(_MODEL, _TABLE + "CREATE UNIQUE INDEX u ON a(x);")
    with pytest.raises(AssertionError, match="no column or no index read"):
        _compare(prisma, sql)


@pytest.mark.skipif(not PRISMA.exists(), reason="prisma schema not present")
@pytest.mark.parametrize("extra,drift", [
    ("CREATE TABLE stray (id INTEGER NOT NULL);", ("column", "stray", "id", False)),
    ("ALTER TABLE pass_records ADD COLUMN stray TEXT;", ("column", "pass_records", "stray", True)),
    ("CREATE INDEX stray ON pass_records(status);", ("index", "pass_records", ("status",), False)),
    ("DROP INDEX pass_records_started_at_idx;", ("index", "pass_records", ("started_at",), False)),
])
def test_the_guard_sees_a_one_line_unquoted_table_and_an_index_on_one_side(extra, drift):
    sql = _sql_facts(SCHEMA_SQL.read_text() + extra)
    assert sql ^ _prisma_facts(PRISMA.read_text()) == {drift}


_DDL = re.compile(r"\b(?:CREATE|ALTER|DROP)\s+(?:(?:UNIQUE|TEMP|TEMPORARY|VIRTUAL)\s+)?"
                  r"(?:TABLE|INDEX|VIEW|TRIGGER)\b", re.I)


def _ddl_in(source: str) -> list[str]:
    """The DDL in the string literals of `source`: comments are not read, implicitly
    concatenated literals are one, and an f-string's placeholders read as a word."""
    nodes = list(ast.walk(ast.parse(source)))
    parts = {id(v) for n in nodes if isinstance(n, ast.JoinedStr) for v in n.values}
    found = []
    for node in nodes:
        if isinstance(node, ast.JoinedStr):
            text = " x ".join(v.value for v in node.values if isinstance(v, ast.Constant))
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in parts:
            text = node.value
        else:
            continue
        found += _DDL.findall(text)
    return found


def test_the_worker_issues_no_ddl():
    """Prisma owns the schema. SQL reaches sqlite only as a string, so a DDL statement in
    any module would be in one of these literals."""
    assert _ddl_in('db.execute("CREATE TABLE t (x TEXT)")') == ["CREATE TABLE"]
    assert _ddl_in('db.execute("alter table t " "add column y")') == ["alter table"]
    assert _ddl_in('db.execute(f"DROP INDEX {name}")') == ["DROP INDEX"]
    assert _ddl_in('# DROP TABLE t\nx = "drop the table"') == []
    package = Path(__file__).parents[1] / "ats_worker"
    files = sorted(package.rglob("*.py"))
    assert len(files) > 20, "the guard read no worker module"
    found = {str(f.relative_to(package)): d for f in files if (d := _ddl_in(f.read_text("utf8")))}
    assert found == {}

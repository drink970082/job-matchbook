#!/usr/bin/env node
// Fail if apps/worker/tests/fixtures/schema.sql drifts from the Prisma schema.
// Prisma owns the real schema (no migrations); the fixture is a hand-kept copy
// the worker tests bootstrap from. Mirrors the pytest guard tests/test_schema_sync.py so
// `make check-schema` works without Python. It compares the names of tables and columns,
// and the indexes (table, columns in order, unique or not); the pytest guard compares
// nullability too. SQLite reads the fixture, so how its SQL is written does not matter.
// Run: node --no-warnings tools/check_schema_drift.mjs [--self-test]
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const index = (table, columns, unique) => `${unique ? 'unique ' : ''}index ${table}(${columns.join(', ')})`

// Both readers return {tables: {name: Set of columns}, indexes: Set of index()}.
function readPrisma(text) {
    const models = {}
    // Strip // comments first: some contain { } that would break brace-matching.
    for (const m of text.replace(/\/\/.*/g, '').matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\}/g)) models[m[1]] = m[2]
    const tables = {}
    const indexes = new Set()
    for (const [name, body] of Object.entries(models)) {
        tables[name] = new Set()
        for (const line of body.split('\n').map((l) => l.trim())) {
            const block = line.match(/^@@(index|unique)\(\[([\w\s,]+)\]\)$/)
            if (block) indexes.add(index(name, block[2].split(',').map((c) => c.trim()), block[1] === 'unique'))
            else if (line.startsWith('@@')) throw new Error(`${name}: this guard does not read "${line}"`)
            const [field, type] = line.split(/\s+/)
            if (!type || line.startsWith('@@')) continue
            if (type.replace(/[?[\]]/g, '') in models) continue // relation field, not a column
            tables[name].add(field)
            if (/\s@unique\b/.test(line)) indexes.add(index(name, [field], true))
        }
    }
    return { tables, indexes }
}

function readSql(text) {
    const db = new DatabaseSync(':memory:')
    db.exec(text)
    const all = (sql, ...args) => db.prepare(sql).all(...args)
    const tables = {}
    const indexes = new Set()
    for (const { name } of all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) {
        tables[name] = new Set(all('SELECT name FROM pragma_table_info(?)', name).map((c) => c.name))
        // Not the index SQLite makes itself for a text primary key.
        for (const i of all("SELECT name, \"unique\" FROM pragma_index_list(?) WHERE origin<>'pk'", name)) {
            indexes.add(index(name, all('SELECT name FROM pragma_index_info(?) ORDER BY seqno', i.name).map((c) => c.name), i.unique))
        }
    }
    return { tables, indexes }
}

function drift(prismaText, sqlText) {
    const prisma = readPrisma(prismaText)
    const sql = readSql(sqlText)
    const found = []
    // Nothing read is a broken reader or file, never a match.
    for (const [file, { tables, indexes }] of [['schema.prisma', prisma], ['schema.sql', sql]]) {
        if (!Object.keys(tables).length) found.push(`no table read from ${file}`)
        if (!indexes.size) found.push(`no index read from ${file}`)
    }
    for (const [table, fields] of Object.entries(prisma.tables)) {
        const cols = sql.tables[table]
        if (!cols) { found.push(`schema.sql is missing table "${table}"`); continue }
        for (const f of fields) if (!cols.has(f)) found.push(`"${table}" is missing column "${f}"`)
        for (const c of cols) if (!fields.has(c)) found.push(`"${table}" has column "${c}" not in Prisma`)
    }
    for (const t of Object.keys(sql.tables)) if (!(t in prisma.tables)) found.push(`schema.sql has table "${t}" not in Prisma`)
    for (const i of prisma.indexes) if (!sql.indexes.has(i)) found.push(`schema.sql is missing ${i}`)
    for (const i of sql.indexes) if (!prisma.indexes.has(i)) found.push(`schema.sql has ${i} not in Prisma`)
    return found
}

if (process.argv.includes('--self-test')) {
    const prisma = 'model a {\n  id Int @id\n  x String @unique\n  y Int? // {\n\n  @@index([x, y])\n}\n'
    const table = 'CREATE TABLE "a" (\n  "id" INTEGER NOT NULL PRIMARY KEY,\n  "x" TEXT NOT NULL,\n  "y" INTEGER\n);\n'
    const unique = 'CREATE UNIQUE INDEX u ON a(x);'
    const both = `${unique} CREATE INDEX i ON a(x, y);`
    const cases = [
        ['in sync', table + both, 0],
        ['one line, no quotes', `CREATE TABLE a (id INTEGER PRIMARY KEY, x TEXT, y INTEGER); ${both}`, 0],
        ['a column on one line only in SQL', `CREATE TABLE a (id INTEGER PRIMARY KEY, x TEXT, y INTEGER, z TEXT); ${both}`, 1],
        ['a table on one line only in SQL', `${table + both} CREATE TABLE b (id INTEGER PRIMARY KEY);`, 1],
        ['nothing read from the SQL', '', 5],
        ['a missing table', 'CREATE TABLE b (id INTEGER PRIMARY KEY); CREATE INDEX j ON b(id);', 5],
        ['a missing index', table + unique, 1],
        ['an index only in SQL', `${table + both} CREATE INDEX j ON a(y);`, 1],
        ['another column order', `${table + unique} CREATE INDEX i ON a(y, x);`, 2],
        ['not unique', `${table} CREATE INDEX u ON a(x); CREATE INDEX i ON a(x, y);`, 2],
    ]
    const wrong = cases.filter(([, sql, want]) => drift(prisma, sql).length !== want)
    if (drift('', '').length !== 4) wrong.push(['nothing read from either side'])
    if (wrong.length) {
        console.error('check_schema_drift self-test FAILED:', wrong.map(([name]) => name).join('; '))
        process.exit(1)
    }
    console.log(`check_schema_drift self-test: ${cases.length + 1} cases pass`)
}

const found = drift(readFileSync(join(root, 'apps/web/prisma/schema.prisma'), 'utf8'),
    readFileSync(join(root, 'apps/worker/tests/fixtures/schema.sql'), 'utf8'))
if (found.length) {
    console.error(found.map((f) => 'DRIFT: ' + f).join('\n'))
    console.error('\nschema.sql is OUT OF SYNC with apps/web/prisma/schema.prisma')
    process.exit(1)
}
console.log('schema.sql is in sync with apps/web/prisma/schema.prisma')

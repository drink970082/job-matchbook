# MCP keys made in the web (#550)

**Status:** proposed. No code before the operator approves it.

Today a client's key is a line in the root `.env`, read at the start of the web. This note
moves creating, listing and revoking a key to Settings, "Connect an AI client".

## What the user does

1. In Settings, gives the key a name ("Claude on my laptop") and picks "Read and write" or
   "Read only".
2. Sees the key once, already inside the ready-to-paste text of each client. Leaving the page
   loses it; the way back is a new key.
3. Sees a list of keys: name, scope, created, last used, "Revoke". A revoked key fails on
   its next request.

No `.env` edit, no restart, no second file.

## Storage

```prisma
model api_keys {
  id           Int     @id @default(autoincrement())
  name         String
  scope        String  // 'read' | 'read_write'
  key_hash     String  @unique // sha256 hex
  created_at   String
  last_used_at String?
  revoked_at   String?
}
```

- The key is `ats_` and 256 random bits in base64url. The value is random, so SHA-256 is
  enough, as in the [OAuth design](2026-12-18-mcp-oauth.md), section 5.3.
- `last_used_at` is written at most once a minute per key, so reading does not write each time.
- A revoked row stays, for the list and the audit log. The audit row holds the name and the
  scope, never the key or its hash.
- The table is additive: `prisma db push`, then the new web.

## Checking a key

- `keyScope` (`lib/api-v1.ts`) checks the two `.env` keys as it does today, then a stored key
  that is not revoked. It becomes async; its two callers are the MCP listener and
  `POST /api/v1/watchlist`.
- The `.env` keys keep working and cannot be revoked in the web. The list shows each one that
  is set as "from `.env`", so a client that uses one is no surprise.
- `503` stays for an install with no `.env` key and no stored key. Once a key row exists, a
  wrong or revoked key gets `401`.
- MCP and `/api/v1` cannot create, list or revoke a key.

## One list with OAuth

An OAuth grant (#421) and a key are both "a client that can connect". Settings shows one list,
"Connected clients", with a kind per row. The tables stay apart: a grant has a client, a
redirect address and rotating tokens, and a key has none of them. This issue builds the list
with keys; #421 adds its grants.

## The setup checklist

"Connect an AI client" ticks on the first authorized MCP request with any key, a read-only or
an `.env` one included. One `app_settings` row keeps that time. An install where an MCP write
is already recorded stays ticked.

## Risk

The web has no login: whoever can open it can already change every setting. A key adds one
thing, access that lasts after they leave.

- The list and "last used" make a foreign key visible.
- The create action must refuse a request whose `Host` is not an address the operator uses,
  because a web page that rebinds its DNS name to `127.0.0.1` passes the `Origin` check and
  could read the new key. Allowed: loopback, and names in a `WEB_HOSTS` line of `.env`
  that a user of a private mesh sets. This guard covers key creation only.

## Tests

A read key sees no write tool; a revoked key gets `401` on MCP and `/api/v1`; both `.env` keys
still work; the key is in no log, audit row or later page; a foreign `Host` creates nothing.

## To decide

1. **Do the `.env` keys stay for good?** Recommended: yes. They cost a few lines, and removing
   them would break connected clients.
2. **Is the extra `WEB_HOSTS` line acceptable** for someone who opens the web by a mesh name?
   Recommended: yes. Without it that person creates keys on the machine itself.

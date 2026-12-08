# @cosmo-loop/action-gate-mcp-kb

A Model Context Protocol server (stdio transport) named `actiongate-kb` that exposes the ActionGate knowledge base to any MCP-capable agent. It does not open the knowledge store or the database itself; every tool call is proxied to the `/api/kb/*` routes of the running `@cosmo-loop/action-gate-server`, so the agent reads through the same surface as the Studio UI.

This application is part of the repository and is **not published to npm** (`"private": true` in its `package.json`).

## Tools

| Tool | Input | Returns |
|---|---|---|
| `kb_search` | `q`, optional `domain`, `grade`, `tier`, `type`, `limit` (1–100) | Ranked hits (BM25-lite lexical search) with id, title, full grade word, partition, tier, type and snippet. `grade` is a comma list of `VERIFIED`, `DICTIONARY`, `INFERRED`, `DRAFT`, or `all`; the default is `VERIFIED,DICTIONARY`. `INFERRED` and `DRAFT` hits are labelled `(unreviewed)`. When nothing matches and a grade, tier or type filter applied, the answer says how many hits the query has without those filters. |
| `kb_get` | `id`, optional `offset`, `max_chars` (1000–100000) | One node: title, grade, tier, type, provenance, file path, body, outgoing links and backlinks. The body is cut at `max_chars` (default 20000) with a marker that gives the `offset` to continue from. |
| `kb_backlinks` | `id` | Nodes that link to the given node. |
| `kb_stats` | optional `domain` | Node counts by grade, tier, type and partition; stale count; link count. |
| `kb_map` | optional `tier`, `domain` | A compact index of `VERIFIED` documents grouped by tier and type, intended for session start. Sections are counted, not listed; past 400 documents the map says how many it left out. |

## What the client model sees

The server reads the knowledge base with the operator's token, so every partition, tier and grade is reachable through these tools. The citation gate does not apply here: what `kb_search` and `kb_get` return reaches the client model as plain reference text. Two limits keep that honest:

- Unreviewed grades (`DRAFT`, `INFERRED`, possibly written by a model) are returned only when the client asks for them with `grade`, and are always labelled.
- `ACTIONGATE_MCP_DOMAINS` pins the partitions every tool may read; a request for another partition is refused and nodes outside the pin read as not found; backlinks from outside the pin are left out. Forward links are printed as stored, so `kb_get` can show the id (never the content) of a linked node in another partition.

Do not attach this server to an agent that acts for end users who should not see the whole knowledge base.

## Running from the repository root

The package has no root-level script; build it with the workspace flag and point the MCP client at the compiled entry.

The KB server must be running first; follow [Running from the repository root](../server/README.md#running-from-the-repository-root) in the server README (it builds the core and creates `apps/server/.env` and `apps/server/actiongate.sources.json`, without which the server cannot start). Then:

```bash
npm run build --workspace @cosmo-loop/action-gate-mcp-kb   # tsc → apps/mcp-kb/dist
node apps/mcp-kb/dist/index.js                               # stdio; normally launched by the MCP client
```

A typical MCP client registration:

```json
{
  "mcpServers": {
    "actiongate-kb": {
      "command": "node",
      "args": ["/path/to/action-gate/apps/mcp-kb/dist/index.js"],
      "env": { "ACTIONGATE_API": "http://127.0.0.1:8790" }
    }
  }
}
```

`npm run map --workspace @cosmo-loop/action-gate-mcp-kb` runs `dist/session-map.js`, which prints the `kb_map` output to stdout for use in a session-start hook; when the map cannot be built it prints one line naming the server URL and the cause (unreachable, or token rejected) instead of failing.

## Configuration

| Variable | Role |
|---|---|
| `ACTIONGATE_API` | Base URL of the ActionGate server; default `http://127.0.0.1:8790`. |
| `ACTIONGATE_API_TOKEN` | Bearer token for the server's `/api/*` routes. If unset, the server's `apps/server/.env` in the same checkout is read for the value; if neither has it, requests are sent without a header. |
| `ACTIONGATE_MCP_DOMAINS` | Optional comma list of partitions the tools may read. Unset means every partition. |

Requests time out after a few seconds per call; a `404` from the server is returned as "not found" rather than an error. A node id is sent with each `/`-separated segment percent-encoded; an id with an empty, `.` or `..` segment, and a server answer that is not a node, also read as "not found". Any other failure is a tool error that names the server URL; a `401` or `403` says that the token is missing or does not match.

## Tests

```bash
node apps/mcp-kb/test/mcp-kb.test.mjs
```

The test starts the MCP server from source over stdio against a stand-in for the server API (`test/fake-api.mjs`); it needs no knowledge root, database or model.

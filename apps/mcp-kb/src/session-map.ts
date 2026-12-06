#!/usr/bin/env node
/**
 * For the SessionStart hook — prints the KB map to stdout. When the map cannot be built only one line says why
 * (unreachable server, rejected token, …) and the session is never blocked.
 *  .claude/settings.local.json hooks.SessionStart → node .../dist/session-map.js
 */
import { buildMap } from './kb-client.js';

try {
  // build first: a header printed before a failure would read as a healthy, empty knowledge base
  const map = await buildMap();
  console.log('=== ActionGate KB — MCP actiongate-kb: kb_search / kb_get / kb_backlinks / kb_map ===');
  console.log(map);
} catch (e: any) {
  console.log(`=== ActionGate KB unavailable: ${e?.message ?? e}. The kb_* tools fail until this is fixed; read the repository docs directly meanwhile. ===`);
}

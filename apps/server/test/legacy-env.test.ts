// Only ACTIONGATE_* and the providers' own variables configure the server: the retired names are ignored, so a deployment that
//  still sets one notices (no provider, the default model) instead of running on a name the documentation no longer lists.
//  Run: npx tsx apps/server/test/legacy-env.test.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter } from './helpers.js';

const { chk, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-env-'));
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_MODEL', 'ACTIONGATE_MODEL_AGENT', 'ACTIONGATE_MODEL_DRAFT', 'ACTIONGATE_KB_PATH', 'ACTIONGATE_KNOWLEDGE_ENABLED']) delete process.env[k];
Object.assign(process.env, {
  ACTIONGATE_KB_ROOT: join(root, 'kb'), ACTIONGATE_SOURCES: join(root, 'none.json'), ACTIONGATE_AGENT_LOG_DIR: root, NODE_ENV: 'development',
  CLAUDE_API_KEY: 'legacy-key', MCP_CLAUDE_MODEL: 'legacy-model', STUDIO_AGENT_MODEL_ID: 'anthropic::legacy-agent-model',
  ENT_KB_PATH: join(root, 'legacy-kb'), ENT_KNOWLEDGE_ENABLED: 'false',
});
try {
  console.log('== retired environment names ==\n');
  const providers = await import('../src/providers.js');
  const llm = await import('../src/llm.js');
  const agent = await import('../src/agent.js');
  const { config } = await import('../src/config.js');
  chk('CLAUDE_API_KEY alone configures no provider', providers.providerDefs().providers.length === 0, JSON.stringify(providers.providerDefs()));
  chk('CLAUDE_API_KEY alone does not enable server-side drafting', llm.llmEnabled() === false);
  chk('MCP_CLAUDE_MODEL does not pick the draft model', llm.llmModelName() === 'claude-sonnet-5-5', llm.llmModelName());
  process.env.ANTHROPIC_API_KEY = 'k';
  chk('STUDIO_AGENT_MODEL_ID does not pick the agent model', !providers.defaultModelRef('agent').includes('legacy-agent-model'), providers.defaultModelRef('agent'));
  chk('ACTIONGATE_MODEL_AGENT does', (process.env.ACTIONGATE_MODEL_AGENT = 'chosen-agent-model', providers.defaultModelRef('agent')) === 'anthropic::chosen-agent-model', providers.defaultModelRef('agent'));
  chk('ENT_KB_PATH is not reported as the KB path', agent.agentInfo().kbPath === config.kbRoot, agent.agentInfo().kbPath);
  agent.agentCatalog(); // sets up the core knowledge environment
  chk('ENT_KB_PATH does not stop the server from pointing the citation gate at its KB root', process.env.ACTIONGATE_KB_PATH === config.kbRoot, String(process.env.ACTIONGATE_KB_PATH));
  chk('ENT_KNOWLEDGE_ENABLED does not switch knowledge off', process.env.ACTIONGATE_KNOWLEDGE_ENABLED === 'true', String(process.env.ACTIONGATE_KNOWLEDGE_ENABLED));
} finally { rmSync(root, { recursive: true, force: true }); }
end();

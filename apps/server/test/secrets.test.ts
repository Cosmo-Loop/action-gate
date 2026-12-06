// Extractors and redact(): no secret value reaches a node body. Run: npx tsx apps/server/test/secrets.test.ts
import './helpers.js';   // first: reads local configuration from an empty directory, not from the developer's own files
import { configFileExtractor, configShape } from '../src/extractors/config-file.js';
import { declarationWork, redact, redactProse } from '../src/extractors/peers.js';
import { blankWork, tsContractExtractor } from '../src/extractors/ts-contract.js';
import { tsModuleExtractor } from '../src/extractors/ts-module.js';
import { extractors, redacting } from '../src/registry.js';
// @ts-expect-error — plain ESM module without declarations
import { scanSecrets } from '../../../packages/adapter-dev/src/workspace.mjs';

let pass = 0, tot = 0;
const chk = (label: string, cond: boolean, extra = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '   -> ' + extra : ''}`); };
const body = async (key: string, content: string, configText?: 'raw') =>
  (await configFileExtractor.extract({ key, kind: 'file', content } as never, { ns: 'cfg', tier: 'tenant', configText } as never))[0].body;

// [file, content, secrets that must not appear, keys that must stay visible (shape mode)]
const cases: [string, string, string[], string[]][] = [
  ['deploy/db.json', '{ "user": "app", "password": "hunter2", "connectString": "db:1521/x", "nested": { "apiKey": "sk-live-123", "port": 5432 } }', ['hunter2', 'sk-live-123', 'db:1521'], ['password', 'apiKey', 'connectString']],
  ['app.env.example', 'DB_PASSWORD=hunter2b\nANTHROPIC_API_KEY=sk-ant-REALKEY\nGITEA_TOKEN=abcdef123456\nAWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI\nexport PGPASS=plainpass\nDATABASE_URL=postgres://admin:s3cret@db.internal:5432/app', ['hunter2b', 'sk-ant-REALKEY', 'abcdef123456', 'wJalrXUtnFEMI', 'plainpass', 's3cret'], ['DB_PASSWORD', 'GITEA_TOKEN', 'DATABASE_URL']],
  ['docker-compose.yml', 'services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: composepw\n      - MYSQL_ROOT_PASSWORD=rootpw\n    command: ["--auth", "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"]', ['composepw', 'rootpw', 'eyJhbGciOi'], ['POSTGRES_PASSWORD', 'environment']],
  ['ops/nginx.conf', 'server {\n  listen 443;\n  proxy_set_header Authorization "Bearer abcdefghijklmnop";\n  auth_basic_user_file /etc/secret/htpasswd;\n}', ['abcdefghijklmnop', '/etc/secret/htpasswd'], ['proxy_set_header', 'listen']],
  ['deploy.sh', '#!/bin/sh\n# token: commentsecret\ncurl -H "Authorization: Bearer shtokenvalue123" https://deploy:pw123@git.example.com/x\nTOKEN=sh-token-xyz ./run', ['commentsecret', 'shtokenvalue123', 'pw123', 'sh-token-xyz'], ['TOKEN']],
  ['Dockerfile', 'FROM node:20\nENV NPM_TOKEN=npm_abcdef0123456789\nARG GH=ghp_abcdefghijklmnopqrstuvwxyz0123\nRUN npm ci', ['npm_abcdef0123456789', 'ghp_abcdefghij'], ['FROM', 'ENV', 'RUN']],
  ['next.config.js', 'module.exports = {\n  env: {\n    apiKey: "sk-js-secret-0000000000",\n    upstream: "https://svc:jspw@api.internal",\n  },\n};', ['sk-js-secret', 'jspw'], ['apiKey', 'upstream', 'module.exports']],
  ['settings.toml', '[database]\nurl = "mysql://root:tomlpw@localhost/app"\npassword = "tomlpass"', ['tomlpw', 'tomlpass'], ['[database]', 'password']],
];

console.log('== config-file extractor: shape mode (default) ==');
for (const [key, content, secrets, keys] of cases) {
  const b = await body(key, content);
  const leaked = secrets.filter((s) => b.includes(s));
  chk(`${key}: no secret in the node body`, leaked.length === 0, leaked.join(', '));
  const lost = keys.filter((k) => !b.includes(k));
  chk(`${key}: keys stay visible`, lost.length === 0, lost.join(', '));
}
chk('shape mode stores no value at all (even harmless ones)', !(await body('a.json', '{"host":"build-host-7","port":8080}')).match(/build-host-7|8080/));
chk('the node says that values are not stored', (await body('a.json', '{"a":1}')).includes('values are not stored'));
chk('invalid JSON falls back to the line view without values', !configShape('x.json', '{ "password": "loose", // c\n }').includes('loose'));

console.log('\n== config-file extractor: raw mode (explicit opt-in) ==');
for (const [key, content, secrets] of cases) {
  const b = await body(key, content, 'raw');
  const leaked = secrets.filter((s) => s !== '/etc/secret/htpasswd' && s !== 'db:1521' && b.includes(s));
  chk(`${key}: raw text still has every secret redacted`, leaked.length === 0, leaked.join(', '));
}
const rawDb = await body('deploy/db.json', cases[0][1], 'raw');
chk('raw mode keeps non-secret values', rawDb.includes('db:1521/x') && rawDb.includes('5432'));

console.log('\n== redact() on prose and code (shared by markdown, PL/SQL, VB extractors) ==');
const prose = 'author: Kim\nstatus: verified\nThe operator confirms each command.\nSee https://example.com/docs for details.';
chk('ordinary prose is unchanged', redact(prose) === prose, redact(prose));
chk('PL/SQL assignment is redacted', !redact("V_PASSWORD := 'plsqlpw';").includes('plsqlpw'));
chk('identified by is redacted', !redact('CREATE USER app IDENTIFIED BY dbuserpw;').includes('dbuserpw'));
chk('a private key block is redacted', !redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----').includes('MIIEpAIBAAKCAQEA'));
chk('an AWS access key id is redacted', !redact('key AKIAABCDEFGHIJKLMNOP here').includes('AKIAABCDEFGHIJKLMNOP'));
chk('redact is idempotent', redact(redact('PASSWORD=x1\nurl=https://u:p@h')) === redact('PASSWORD=x1\nurl=https://u:p@h'));


console.log('\n== config-file shape: block scalars and free-text lines ==');
{
  const yml = 'app:\n  passphrase: |\n    correct horse battery staple\n    second line words\n  next: >-\n    folded secretword here\n  after: x\nlist:\n  - |\n    listblock words\n';
  const shape = configShape('ci.yml', yml);
  chk('YAML block scalar body is dropped whole (no first word left)', !/correct|second|folded|listblock/.test(shape), shape);
  chk('keys after a block scalar are kept', shape.includes('after: [redacted]') && shape.includes('next: >-'), shape);
  const sh = configShape('run.sh', 'TOKEN=x\ncurl -u admin:pw https://h\nsomeword otherword\n');
  chk('a free-text line in a non-directive format is dropped, not reduced to its first word', !/someword|curl/.test(sh), sh);
  chk('nginx directives keep their name', configShape('site.conf', 'listen 443;').includes('listen [redacted];'));
  chk('Dockerfile instructions keep their name', configShape('Dockerfile', 'RUN npm ci').includes('RUN [redacted]'));
}

console.log('\n== redactProse() (markdown): secrets go, documentation facts stay ==');
for (const s of ['`maxTokens: 2048` for each step', 'Token budget per step', 'tokens: 1200', 'salt: 2.5 g', 'bypass: never', 'passes: 3', 'Bearer tokens are short-lived', 'Use a Basic authentication header']) {
  chk(`unchanged: ${s}`, redactProse(s) === s, redactProse(s));
}
for (const [s, secret] of [['password: hunter2', 'hunter2'], ['DB_PASSWORD=pw0rd1', 'pw0rd1'], ['`api_key: sk-live-abcdefghijklmnop`', 'sk-live'], ['dbPassword = "camelpw"', 'camelpw'], ['accessToken: tok123abc', 'tok123abc'],
  ['Authorization: Bearer abc123def456', 'abc123def456'], ['Authorization: Token zz9zz9zz9', 'zz9zz9zz9'], ['postgres://u:urlpw@h/db', 'urlpw'], ['CREATE USER a IDENTIFIED BY idpw;', 'idpw'], ['GITEA_TOKEN=abcdef123456', 'abcdef123456']] as const) {
  chk(`redacted: ${s}`, !redactProse(s).includes(secret), redactProse(s));
}
chk('the closing backtick of inline code survives', redactProse('`password: x1`') === '`password: [redacted]`', redactProse('`password: x1`'));

console.log('\n== redaction: deploy-note lines and vendor token shapes ==');
{
  const lines = ['SMTP_PASS=Mailpw#2026', 'DB_PASS: "db pass 2026"', 'mail.pass = mailpw77', 'dbPass: camelpw77', 'AUTH_KEY=k-2026-abc', 'curl -u admin:Adm1n-pw https://h',
    'key AIzaSyA1234567890abcdefghijklmnopqrstuv', 'sk_live_51HxAbCdEfGhIjKlMnOp', 'rk_test_51HxAbCdEfGhIjKlMnOp', 'npm_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'];
  const values = ['Mailpw#2026', 'db pass 2026', 'mailpw77', 'camelpw77', 'k-2026-abc', 'Adm1n-pw', 'AIzaSyA1234567890', 'sk_live_51Hx', 'rk_test_51Hx', 'npm_AbCd'];
  lines.forEach((l, i) => {
    chk(`prose: ${l}`, !redactProse(l).includes(values[i]), redactProse(l));
    chk(`code: ${l}`, !redact(l).includes(values[i]), redact(l));
  });
  for (const s2 of ['bypass: never', 'passes: 3', 'overpass: closed', 'compass: north']) chk(`unchanged: ${s2}`, redactProse(s2) === s2, redactProse(s2));
  // what the dev adapter's write scanner calls a secret, the KB redaction removes as well (one list of vendor shapes in practice)
  const vendor = ['sk-ant-abcdefghijklmnop1234', 'sk-proj-abcdefghijklmnop12345678', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'github_pat_abcdefghijklmnopqrstuv',
    'glpat-abcdefghijklmnopqrstuv', 'xoxb-1234567890-abcdef', 'AIzaSyA1234567890abcdefghijklmnopqrstuvw', 'sk_live_abcdefghijklmnop1234', 'AKIAABCDEFGHIJKLMNOP', 'npm_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'];
  for (const v of vendor) {
    chk(`scanner and redaction agree: ${v.slice(0, 8)}…`, !!scanSecrets(v) && !redact(v).includes(v.slice(6)) && !redactProse(v).includes(v.slice(6)), `${scanSecrets(v)} / ${redact(v)} / ${redactProse(v)}`);
  }
}

console.log('\n== TypeScript extractors: source text in a node body is redacted ==');
{
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const src = [
    '/* deploy notes: password=Hunter2Hunter2! and Authorization: Bearer sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA */',
    "export const API_KEY = 'sk-ant-api03-REALSECRETREALSECRET0123';",
    "export const DB_URL = 'postgres://admin:Sup3rS3cret@db.internal:5432/app';",
    'export async function callUpstream() {',
    "  const password = 'plaintextpw-9f8e7d';",
    "  return fetch('https://api.example.com', { headers: { authorization: 'Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789' } });",
    '}',
    "export const cfg = { clientSecret: 'objsecret-1234', region: 'eu-1' };",
    '/** Connects. Example: connect({ token: "doctoken-5678" }) */',
    "export function connect(user: string, password = 'defaultpw-4321') { return user + password; }",
    'export interface Opts { /** default sk-ant-membersecret00000000 */ key?: string; host: string }',
    "export type Seed = 'AKIAABCDEFGHIJKLMNOP';",
  ].join('\n');
  const secrets = ['REALSECRETREALSECRET0123', 'Sup3rS3cret', 'plaintextpw-9f8e7d', 'ghp_abcdefghij', 'Hunter2Hunter2!', 'sk-ant-api03-AAAA', 'objsecret-1234', 'doctoken-5678', 'defaultpw-4321', 'membersecret', 'AKIAABCDEFGHIJKLMNOP'];
  const unit = { key: 'src/client.ts', kind: 'file', content: src } as never;
  const nodes = [...await tsContractExtractor.extract(unit, conn), ...await tsModuleExtractor.extract(unit, conn)];
  chk('every exported symbol still becomes a node', ['api_key', 'db_url', 'callupstream', 'cfg', 'connect', 'opts', 'seed'].every((n) => nodes.some((x) => x.id.endsWith(n))) && nodes.some((x) => x.type === 'module'), nodes.map((x) => x.id).join(', '));
  for (const n of nodes) {
    const leaked = secrets.filter((x) => n.body.includes(x));
    chk(`${n.id}: no secret in the body`, leaked.length === 0, leaked.join(', '));
  }
  chk('the declaration stays readable around the redacted value', nodes.some((n) => n.body.includes("export const API_KEY = '[redacted]'")) && nodes.some((n) => n.body.includes("region: 'eu-1'")));
}

console.log('\n== every registered extractor passes through redaction on its way to the store ==');
{
  const leaky = { id: 'leaky', method: 'deterministic' as const, accepts: () => true,
    extract: async () => [{ id: 'x/doc/a', type: 'doc', title: 'token: titlesecret99', body: 'DB_PASSWORD=bodysecret99\nnothing else', grade: 'DICTIONARY' as const, tier: 'tenant', meta: { note: 'api_key: metasecret99', n: 3, list: ['password=listsecret99'] } }] };
  const [d] = await redacting(leaky).extract({} as never, {} as never);
  const all = JSON.stringify(d);
  chk('a custom extractor that forgets redaction is redacted by the registry', !/titlesecret99|bodysecret99|metasecret99|listsecret99/.test(all), all);
  chk('non-string meta stays as it was', (d.meta as { n: number }).n === 3);
  chk('every built-in extractor is wrapped', extractors.every((e) => e.extract.toString().includes('redactValue')), extractors.map((e) => e.id).join(','));
}

console.log('\n== TypeScript extractors: annotated constants, fallbacks and default props ==');
{
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const src = [
    "export const API_KEY: string = 'annotated-0001';",
    'export const GH_TOKEN: Readonly<string> = "annotated-0002";',
    "export const SIGNING_KEY: Record<string, string> = { a: 'annotated-0003' };",
    "export const KEY = process.env.KEY ?? 'fallback-0004';",
    "export const secret = process.env.S || 'fallback-0005';",
    "export const authToken = flag ? 'ternary-0006' : 'ternary-0007';",
    "export const creds = ['admin', 'array-0008'];",
    "export const pw = 'short-0009';",
    'export const DB_PASSWORD =',
    "  process.env.DB_PASSWORD ?? 'nextline-0010';",
    "/** Widget. */ export function Widget({ apiKey = 'default-0011', label = 'Plain label' }: { apiKey?: string; label?: string }) { return null; }",
    'export const Other = ({ token = "default-0012" }: { token?: string }) => null;',
  ].join('\n');
  const unit = { key: 'src/vars.tsx', kind: 'file', content: src } as never;
  const nodes = [...await tsContractExtractor.extract(unit, conn), ...await tsModuleExtractor.extract(unit, conn)];
  const leaked = nodes.flatMap((n) => [...`${n.title}\n${n.body}`.matchAll(/(?:annotated|fallback|ternary|array|short|nextline|default)-\d{4}/g)].map((m) => `${n.id}: ${m[0]}`));
  chk('no literal of a secret-named constant, fallback or default prop reaches a node', leaked.length === 0, leaked.join(', '));
  const body = (n: string) => nodes.find((x) => x.id.endsWith(n))?.body ?? '';
  chk('the type annotation stays readable; only the value goes', body('api_key').includes("export const API_KEY: string = '[redacted]'") && body('gh_token').includes('Readonly<string> = "[redacted]"'), '');
  chk('a secret-named prop shows no default in the props table; other defaults stay', /\| apiKey \|[^\n]*\| `\[redacted\]` \|/.test(body('widget')) && body('widget').includes("'Plain label'"), '');
  chk('the expression before a fallback is code and stays', body('-key').includes("process.env.KEY ?? '[redacted]'"), '');
}

console.log('\n== redaction: one secret-named assignment cannot hide behind another name ==');
for (const [s, secret] of [['notes: password=behind-0001 and more', 'behind-0001'], ['label: x, token = "behind-0002"', 'behind-0002'], ["V_PASSWORD := NVL(p_in, 'behind-0003');", 'behind-0003']] as const) {
  chk(`code: ${s}`, !redact(s).includes(secret), redact(s));
}
chk('prose: notes: password=behind-0004', !redactProse('notes: password=behind-0004').includes('behind-0004'), redactProse('notes: password=behind-0004'));
chk('a lower-case `key` attribute or an identifier value is code, not a secret', redact('<li key="row-1">') === '<li key="row-1">' && redact('const storageKey = makeKey(id);') === 'const storageKey = makeKey(id);', redact('<li key="row-1">'));

console.log('\n== prose keeps test reports and comments readable ==');
for (const s of ['Pass: 2 of 3 tests', 'first pass: parse the file', 'PASS: 12 tests', 'max_tokens: 1024', 'silently passed: 3 unchecked']) chk(`unchanged: ${s}`, redactProse(s) === s, redactProse(s));
{
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const src = '/** Runs in two steps. first pass: parse the file; max_tokens: 1024 per call. */\nexport function run(limit: number) { return limit; }';
  const [n] = await tsContractExtractor.extract({ key: 'src/run.ts', kind: 'file', content: src } as never, conn);
  chk('JSDoc is prose: its facts stay (the code rule applies to the source only)', n.body.includes('first pass: parse the file; max_tokens: 1024 per call.'), '');
}

console.log('\n== prose: a secret word anywhere in a name, not only as a whole segment ==');
{
  for (const n of ['PGPASSWORD', 'DBPASSWORD', 'GITHUBTOKEN', 'GITLABTOKEN', 'APITOKEN', 'ACCESSTOKEN', 'SECRETKEY', 'refreshtoken', 'adminpassword', 'jwtsecret', 'authtoken', 'BOTTOKEN',
    'stripeSecretKey', 'passwordFile', 'DB_PASSWORD_FILE', 'DB_PW', 'ldap_bind_pw', 'x-api-key', 'client.secret']) {
    const l = `${n}=Val-2026-zz`;
    chk(`prose redacts ${n}`, !redactProse(l).includes('Val-2026'), redactProse(l));
  }
  for (const l of ['tokenizer: bpe', 'secretary: Kim', 'passwords: 3 attempts', 'maxTokens: 2048', 'TOKENS: 5', 'bypass: never']) chk(`prose keeps ${l}`, redactProse(l) === l, redactProse(l));
  const md = '# Deploy\n\n```sh\nexport PGPASSWORD=pgpw-2026-zz\nGITHUBTOKEN=ghtok-2026-zz\n```\n\nSet `jwtsecret: jwt-2026-zz` in the env.\n';
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, contains: () => false, peerConnectors: () => [], resolveInPeers: () => null, keys: () => [] } as never;
  const nodes = await extractors.find((e) => e.id === 'markdown')!.extract({ key: 'docs/deploy.md', kind: 'file', content: md } as never, conn);
  chk('a deploy note with names written without a separator keeps no value', nodes.length > 0 && !nodes.some((n) => /2026-zz/.test(n.body)), nodes.map((n) => n.body).join(' | '));
}

console.log('\n== code: a secret-named declaration loses its whole initialiser, however it is written ==');
{
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const src = [
    "export const PASSWORD_A = 'abc\\'INIT-01x';",
    'export const DB_PASSWORD_B = `line1',
    'INIT-02`;',
    "export const API_TOKEN_C = 'part-' +",
    "  'INIT-03';",
    "export const cfg = { ['api' + 'Key']: 'INIT-04', label: 'Plain label' };",
    'export const DB_PASSWORD_D = "abc\\"INIT-05x";',
    'export const AUTH_TOKEN = flag',
    "  ? 'INIT-06'",
    "  : 'INIT-07';",
    "export function setUp(o: Record<string, string>) { o['to' + 'ken'] = 'INIT-08'; return o; }",
    'export const SECRET_TPL = `a ${x} INIT-09',
    '  more`;',
  ].join('\n');
  const unit = { key: 'src/init.ts', kind: 'file', content: src } as never;
  const nodes = [...await tsContractExtractor.extract(unit, conn), ...await tsModuleExtractor.extract(unit, conn)];
  const leaked = nodes.flatMap((n) => [...n.body.matchAll(/INIT-\d\d/g)].map((m) => `${n.id}: ${m[0]}`));
  chk('escaped quotes, multi-line templates, concatenation, ternaries and computed keys leave no value in a node', leaked.length === 0, leaked.join(', '));
  chk('an entry next to a computed key keeps its own value', nodes.some((n) => n.body.includes("label: 'Plain label'")), '');
  // the text rule (PL/SQL, VB, comments) follows the statement over lines and escapes too
  for (const [code, secret] of [["V_PASSWORD := 'part-' ||\n  'INIT-10';", 'INIT-10'], ["const token = 'a\\'INIT-11';", 'INIT-11'], ['password = "x\\"INIT-12"', 'INIT-12'],
    ["const SECRET = cond\n  ? 'INIT-13'\n  : 'INIT-14';", 'INIT-1'], ['apiKey: `one\nINIT-15`', 'INIT-15'],
    // typed declarations, where the type follows the name, and the doubled quote of SQL and Visual Basic
    ["v_password VARCHAR2(30) := 'ab''INIT-16';", 'INIT-16'], ['Dim password As String = "ab""INIT-17"', 'INIT-17'], ['Private Const DB_PASS As String = "INIT-18"', 'INIT-18'],
    ["c_token CONSTANT VARCHAR2(30 CHAR) NOT NULL := 'INIT-19';", 'INIT-19'], ["v_secret VARCHAR2(30) DEFAULT 'INIT-20';", 'INIT-20']] as const) {
    chk(`redact(): ${JSON.stringify(code)}`, !redact(code).includes(secret), redact(code));
  }
  // the window of the text rule is not widened inside brackets: a false hit in a comment must not blank a whole function
  const ttl = "/** proposalTtlMs: how long a proposal waits */\nexport function make(o) {\n  run(() => {\n" + "    log('step done');\n".repeat(60) + "  });\n}\n";
  chk('redact(): a secret-like name in a comment does not blank the literals of the code below it', (redact(ttl).match(/'step done'/g) || []).length >= 20, String((redact(ttl).match(/'step done'/g) || []).length));
  {
    const vb = 'Public Class F\n  Private Sub Button1_Click(sender As Object, e As EventArgs) Handles Button1.Click\n    Dim password As String = "INIT-21"\n    Dim label As String = "Plain label"\n  End Sub\nEnd Class\n';
    const vbNodes = await extractors.find((e) => e.id === 'vb-form')!.extract({ key: 'ui/F.vb', kind: 'file', content: vb } as never, { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, contains: () => false, peerConnectors: () => [], resolveInPeers: () => null, keys: () => [] } as never);
    chk('a Visual Basic handler body keeps no typed secret and keeps its other values', !JSON.stringify(vbNodes).includes('INIT-21') && JSON.stringify(vbNodes).includes('Plain label'), JSON.stringify(vbNodes).slice(0, 200));
  }
  chk('redact(): `passing the default` in a string is English, not a typed declaration', redact("chk('passing the default policy', f() === '[]')") === "chk('passing the default policy', f() === '[]')", redact("chk('passing the default policy', f() === '[]')"));
  chk('a statement after a secret-named one keeps its literal', redact("const token = getToken()\nconst label = 'Plain label'").includes("'Plain label'"), redact("const token = getToken()\nconst label = 'Plain label'"));
}

console.log('\n== JWT shape: the same tokens as a pattern anchored at `eyJ`, without its cost ==');
{
  const old = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g;   // the reference on short inputs, where it is cheap
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
  for (const s2 of [jwt, `x-${jwt}`, `a.${jwt}.tail`, `x_${jwt}`, `xeyJhbGciOiJIUzI1NiJ9.${jwt}`, `?t=${jwt}&u=1`, `${jwt}.${jwt}`, 'eyJshort.eyJzdWIiOiIxIn0.c2ln', `eyJ-eyJ-${jwt}`, `ab-${jwt.replace('.', '..')}`]) {
    const want = s2.replace(old, '[redacted]');
    chk(`JWT: ${s2.slice(0, 40)}`, redact(s2) === want && redactProse(s2) === want, `${redact(s2)} vs ${want}`);
  }
}

console.log('\n== redaction runs in linear time (extraction runs on the server event loop) ==');
{
  // shapes on which a name pattern with a floating secret word, or an assignment that rescans its value, backtracks
  const shapes: [string, (n: number) => string][] = [
    ['pass…', (n) => 'pass'.repeat(n / 4)], ['pass_…', (n) => 'pass_'.repeat(n / 5)], ['token_…', (n) => 'token_'.repeat(n / 6)], ['a=a=…', (n) => 'a='.repeat(n / 2)],
    ['a:a:…', (n) => 'a:'.repeat(n / 2)], ['token=…', (n) => 'token='.repeat(n / 6)], ['a.a.…', (n) => 'a.'.repeat(n / 2)], ['k: x …', (n) => 'k: x '.repeat(n / 5)],
    ["key='…", (n) => "key='".repeat(n / 5)], ['password: ␠…', (n) => 'password:' + ' '.repeat(n)], ['secret = a, …', (n) => 'secret = a, '.repeat(n / 12)],
    ['eyJ-…', (n) => 'eyJ-'.repeat(n / 4)], ['x.eyJ-…', (n) => 'x.' + 'eyJ-'.repeat(n / 4)], ['token=`…', (n) => 'token=`'.repeat(n / 7)], ["pw='\\'…", (n) => "pw='\\'".repeat(n / 5)],
    ["'token=\\''…", (n) => "'token=\\''".repeat(n / 10)], ['"token=\\""…', (n) => '"token=\\""'.repeat(n / 10)], ['`token=\\``…', (n) => '`token=\\``'.repeat(n / 10)],
    ['token = a +⏎…', (n) => 'token = a +\n'.repeat(n / 12)], ['token = (⏎…', (n) => 'token = (\n'.repeat(n / 10)], ['GITHUBTOKEN…', (n) => 'GITHUBTOKEN'.repeat(n / 11) + '=1'],
  ];
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const timed = (f: () => unknown) => { const t = performance.now(); f(); return performance.now() - t; };
  const extractMs = async (content: string) => { const t = performance.now(); await tsContractExtractor.extract({ key: 'src/blob.ts', kind: 'file', content } as never, conn); await tsModuleExtractor.extract({ key: 'src/blob.ts', kind: 'file', content } as never, conn); return performance.now() - t; };
  // small inputs first, with a bound far above linear cost: a polynomial pattern already takes seconds here, and the large
  // inputs below (where it would not finish at all) run only when these pass
  const small = shapes.map(([nm, f]) => [nm, Math.max(timed(() => redact(f(4000))), timed(() => redactProse(f(4000))))] as const);
  const slowSmall = small.filter(([, ms]) => ms > 1000);
  const blob = (n: number) => `export const BLOB = '${'pass'.repeat(n / 4)}';\n/* ${'pass'.repeat(n / 4)} */\n/** ${'eyJ-'.repeat(n / 4)} */\nexport function f() { return 1; }`;
  const blobSmall = await extractMs(blob(4000));
  chk('4 000-character adversarial inputs redact in well under a second', slowSmall.length === 0, slowSmall.map(([n, ms]) => `${n} ${ms.toFixed(0)} ms`).join(', '));
  chk('a TypeScript file with a 4 000-character `passpass…` constant and comment extracts in well under a second', blobSmall < 1000, `${blobSmall.toFixed(0)} ms`);
  if (slowSmall.length === 0 && blobSmall < 1000) {
    const big = shapes.map(([nm, f]) => [nm, Math.max(timed(() => redact(f(200000))), timed(() => redactProse(f(200000))))] as const).filter(([, ms]) => ms > 3000);
    chk('200 000-character adversarial inputs redact in a few seconds at most', big.length === 0, big.map(([n, ms]) => `${n} ${ms.toFixed(0)} ms`).join(', '));
    const blobBig = await extractMs(blob(48000));
    chk('a TypeScript file with a 48 000-character `passpass…` constant and comment extracts in a few seconds at most', blobBig < 3000, `${blobBig.toFixed(0)} ms`);
  }
}

console.log('\n== the declaration rule and the syntax-tree blanking do work linear in their input (counted, no clock) ==');
{
  // Each shape makes many secret-named heads reach the same literals: an escaped quote that a head reads as the start of a literal
  // (`'token=\''`), heads packed ahead of a long run of literals, white space or brackets. Work per character must not grow with
  // the size of the text, and no literal is blanked twice.
  const shapes: [string, (n: number) => string][] = [
    ["'token=\\''…", (n) => "x = " + "'token=\\''".repeat(n / 10)], ['"token=\\""…', (n) => 'x = ' + '"token=\\""'.repeat(n / 10)],
    ['`token=\\``…', (n) => 'x = ' + '`token=\\``'.repeat(n / 10)], ["'pw=\\''…", (n) => 'x = ' + "'pw=\\''".repeat(n / 7)], ["'token:\\''…", (n) => 'x = ' + "'token:\\''".repeat(n / 10)],
    ["pw= ×200 then 'a' …", (n) => 'pw='.repeat(200) + " 'a'".repeat(n / 4)], ['pw= ×200 then spaces', (n) => 'pw='.repeat(200) + '('.repeat(5) + ' '.repeat(n)],
    ['pw=( ×200 then brackets', (n) => 'pw=('.repeat(200) + '('.repeat(n)], ["pw='a' then line breaks", (n) => "pw='a'".repeat(200) + '\n'.repeat(n) + '+'],
    ["token = token = … ['x', …]", (n) => 'token = '.repeat(n / 16) + '[' + "'x',".repeat(n / 8) + '];'],
  ];
  const work = (t: string) => { declarationWork.steps = 0; declarationWork.spans = 0; redact(t); return { ...declarationWork }; };
  for (const [nm, f] of shapes) {
    const a = work(f(10000)); const b = work(f(100000)); const t = f(100000);
    const literals = (t.match(/["'`]/g) || []).length;
    chk(`declaration rule on ${nm}: ten times the text, at most about ten times the steps`, b.steps <= 12 * Math.max(a.steps, 1000), `${a.steps} -> ${b.steps}`);
    chk(`declaration rule on ${nm}: a bounded number of steps per character`, b.steps <= 80 * t.length, `${b.steps} steps for ${t.length} characters`);
    chk(`declaration rule on ${nm}: at most one span per literal`, b.spans <= literals, `${b.spans} spans, ${literals} quotes`);
  }
  // the syntax tree: a chain of secret-named assignments over a wide array is walked once, and a deep one does not exhaust the stack
  const conn = { ns: 'app', tier: 'tenant', root: '/nonexistent', accepts: () => false, peerConnectors: () => [], resolveInPeers: () => null } as never;
  const visits = async (d: number, w: number) => {
    blankWork.visits = 0;
    const nodes = await tsContractExtractor.extract({ key: 'src/chain.ts', kind: 'file', content: `export const token = ${'token = '.repeat(d)}[${"'VAL-zz',".repeat(w)}];\n` } as never, conn);
    return { visits: blankWork.visits, leaked: nodes.some((n) => n.body.includes('VAL-zz')), nodes: nodes.length };
  };
  const small = await visits(100, 2000); const deep = await visits(1000, 2000); const wide = await visits(100, 20000);
  chk('syntax-tree blanking: a ten times deeper chain does not multiply the work by its depth', deep.visits <= small.visits + 4 * 900, `${small.visits} -> ${deep.visits}`);
  chk('syntax-tree blanking: a ten times wider initialiser costs about ten times the work', wide.visits <= 12 * small.visits, `${small.visits} -> ${wide.visits}`);
  chk('syntax-tree blanking: the chained initialiser leaves no value', small.nodes > 0 && !small.leaked && !deep.leaked && !wide.leaked, '');
  let err = '';
  try { await tsContractExtractor.extract({ key: 'src/deep.ts', kind: 'file', content: `export const token = ${'token = '.repeat(4000)}'VAL-zz';\n` } as never, conn); } catch (e) { err = String((e as Error).message); }
  chk('syntax-tree blanking: a 4 000-deep assignment chain extracts without exhausting the stack', err === '', err);
}

console.log(`\n${pass}/${tot} ${pass === tot ? 'PASS' : 'FAIL'}`);
process.exit(pass === tot ? 0 : 1);

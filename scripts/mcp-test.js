import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const useKapso = process.argv.includes('--kapso');
process.env.SQLITE_PATH = './data/mcp-test.sqlite';
process.env.LOG_LEVEL = 'error';
process.env.APP_BASE_URL = 'http://localhost:3000';
process.env.TOKEN_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.CONNECT_TOKEN_SECRET = 'mcp-test-connect-secret-0123456789';
process.env.INTEGRATION_ADMIN_WA_IDS = '919876543210';
process.env.KAPSO_API_KEY = 'test-kapso-key';
process.env.KAPSO_MCP_ENABLED = 'true';
process.env.KAPSO_MCP_ALLOW_WRITE = 'false';

const dbPath = resolve(process.cwd(), process.env.SQLITE_PATH);
for (const suffix of ['', '-wal', '-shm']) {
  try {
    rmSync(dbPath + suffix, { force: true });
  } catch {
    // ignore cleanup errors
  }
}

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

async function main() {
  const { getDb, closeDb } = await import('../src/memory/db.js');
  const { runMigrations } = await import('../src/memory/migrate.js');
  const db = getDb();
  runMigrations({ db });
  runMigrations({ db });

  const {
    createTokenCipher,
    createConnectToken,
    verifyConnectToken,
    decryptText,
    encryptText,
    hashToken,
  } = await import('../src/integrations/crypto.js');
  const { createSessionValue, verifySessionValue } = await import(
    '../src/integrations/session.js'
  );
  const { ensureCatalogSynced, isAdminUser, listAvailableIntegrations, getConnectionSummary, findMcpToolForUser, getMcpToolsForUser, disconnectIntegration } =
    await import('../src/integrations/service.js');
  const { syncCatalog, listCatalog, upsertUserIntegration, replaceToolCache } = await import(
    '../src/integrations/repository.js'
  );
  const { INTEGRATION_CATALOG } = await import('../src/integrations/catalog.js');
  const {
    toGeminiSchema,
    namespacedToolName,
    toolLooksLikeWrite,
    filterMcpTools,
    convertMcpTool,
  } = await import('../src/mcp/schema.js');
  const { getMcpToolSurface, getMcpToolForUser } = await import('../src/mcp/tools.js');
  const { listMcpTools } = await import('../src/mcp/client.js');

  ensureCatalogSynced();

  console.log('\nSchema and catalog');
  const catalog = listCatalog();
  check('catalog contains all integrations', catalog.length === 5, `count=${catalog.length}`);
  check('Kapso is present', catalog.some((row) => row.key === 'kapso'));
  check(
    'integration tables exist',
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_integrations'").get()
  );
  check(
    'migration is idempotent',
    db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count === 4
  );

  syncCatalog([
    ...INTEGRATION_CATALOG,
    {
      key: 'probe',
      name: 'Probe',
      serverUrl: 'https://example.com/mcp',
      authType: 'api_key',
    },
  ]);
  check('catalog sync inserts rows', listCatalog().some((row) => row.key === 'probe'));
  syncCatalog(INTEGRATION_CATALOG);
  check('catalog sync disables absent rows', !listCatalog().some((row) => row.key === 'probe'));

  console.log('\nEncryption and tokens');
  const cipher = createTokenCipher(process.env.TOKEN_ENCRYPTION_KEY);
  const envelope = cipher.encryptJson({ token: 'secret-value' });
  check('AES round-trip', cipher.decryptJson(envelope).token === 'secret-value');
  check('tampered ciphertext is rejected', throws(() => cipher.decryptText({ ...envelope, tag: 'AAAA' })));
  check('default encryption round-trip', decryptText(encryptText('hello')) === 'hello');
  check('invalid key is rejected', throws(() => createTokenCipher('short')));

  const link = createConnectToken({ userId: 42, secret: process.env.CONNECT_TOKEN_SECRET });
  const verified = verifyConnectToken(link.token, { secret: process.env.CONNECT_TOKEN_SECRET });
  check('signed connect token verifies', verified.ok && verified.payload.uid === 42);
  check('connect token hash matches', verified.tokenHash === hashToken(link.token));
  check(
    'tampered connect token is rejected',
    !verifyConnectToken(`${link.token}x`, { secret: process.env.CONNECT_TOKEN_SECRET }).ok
  );
  check(
    'expired connect tokens cannot be created',
    throws(() =>
      createConnectToken({
        userId: 1,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        secret: process.env.CONNECT_TOKEN_SECRET,
      })
    )
  );

  const session = createSessionValue({ userId: 42 });
  check('portal session verifies', verifySessionValue(session.value).ok);
  check('portal session carries CSRF', verifySessionValue(session.value).payload.csrf === session.csrf);
  check('tampered session is rejected', !verifySessionValue(`${session.value}x`).ok);

  console.log('\nMCP schema conversion');
  const converted = toGeminiSchema({
    $defs: { when: { type: 'string', description: 'ISO time' } },
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Title' },
      when: { $ref: '#/$defs/when' },
      attendees: { type: 'array', items: { type: 'string' } },
      mode: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    },
    required: ['title', 'when'],
    additionalProperties: false,
  });
  check('object schema converts', converted.type === 'OBJECT');
  check('ref resolves', converted.properties.when.type === 'STRING');
  check('array items convert', converted.properties.attendees.items.type === 'STRING');
  check('nullable union converts', converted.properties.mode.type === 'STRING' && converted.properties.mode.nullable === true);
  check('required stays valid', converted.required.join(',') === 'title,when');

  const longName = namespacedToolName('google_calendar', 'a'.repeat(80));
  check('namespaced names are <= 64 chars', longName.length <= 64);
  check('namespaced names are Gemini-safe', /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(longName));
  check('write detection flags create_event', toolLooksLikeWrite({ name: 'create_event' }));
  check('write detection flags send_email', toolLooksLikeWrite({ name: 'send_email' }));
  check('write detection clears list_events', !toolLooksLikeWrite({ name: 'list_events' }));
  check('write detection flags post_page_comment', toolLooksLikeWrite({ name: 'post_page_comment' }));
  check('write detection flags untrash_message', toolLooksLikeWrite({ name: 'untrash_message' }));
  check(
    'readOnlyHint overrides name heuristic',
    !toolLooksLikeWrite({ name: 'create_preview', annotations: { readOnlyHint: true } })
  );

  const fakeTools = [
    { name: 'status', inputSchema: { type: 'object', properties: {} } },
    { name: 'send_email', inputSchema: { type: 'object', properties: {} } },
  ];
  check(
    'read-only filter removes writes',
    filterMcpTools({ key: 'kapso' }, fakeTools, { allowWrite: false, limit: 10 }).length === 1
  );
  check(
    'allowlist filters tools',
    filterMcpTools({ key: 'kapso' }, fakeTools, { allowlist: ['status'], limit: 10 }).length === 1
  );
  check(
    'denylist filters tools',
    filterMcpTools({ key: 'gmail' }, fakeTools, { denylist: ['send_email'], limit: 10 }).length === 1
  );
  check(
    'per-integration cap applies',
    filterMcpTools({ key: 'kapso' }, [...fakeTools, ...fakeTools], { limit: 2 }).length === 2
  );

  const convertedTool = convertMcpTool(
    { key: 'github', name: 'GitHub' },
    { name: 'create_issue', description: 'Create an issue', inputSchema: { type: 'object' } }
  );
  check('converted tool is namespaced', convertedTool.namespacedName.startsWith('github__'));
  check('converted write tool is detected', convertedTool.isWrite);

  console.log('\nAdmin and tool surfaces');
  const adminId = Number(
    db.prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('919876543210', 'p')").run()
      .lastInsertRowid
  );
  const normalId = Number(
    db.prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('911111111111', 'p')").run()
      .lastInsertRowid
  );
  check('admin number is recognized', isAdminUser('919876543210'));
  check('normal number is not admin', !isAdminUser('911111111111'));

  const adminCatalog = listAvailableIntegrations({ userId: adminId, waId: '919876543210' });
  const normalCatalog = listAvailableIntegrations({ userId: normalId, waId: '911111111111' });
  check('admin sees Kapso', adminCatalog.some((row) => row.key === 'kapso' && !row.hidden));
  check('normal user does not see Kapso', normalCatalog.every((row) => row.key !== 'kapso'));
  check(
    'admin summary includes Kapso',
    getConnectionSummary({ userId: adminId, waId: '919876543210' }).some((row) => row.key === 'kapso')
  );
  check(
    'normal summary excludes Kapso',
    getConnectionSummary({ userId: normalId, waId: '911111111111' }).every((row) => row.key !== 'kapso')
  );

  upsertUserIntegration({
    userId: normalId,
    integrationKey: 'github',
    status: 'connected',
    accountLabel: 'test',
    credentials: { token: 'fake-token' },
  });
  replaceToolCache({
    userId: normalId,
    integrationKey: 'github',
    tools: [
      convertMcpTool(
        { key: 'github', name: 'GitHub' },
        { name: 'list_issues', description: 'List issues', inputSchema: { type: 'object' } }
      ),
      convertMcpTool(
        { key: 'github', name: 'GitHub' },
        { name: 'create_issue', description: 'Create issue', inputSchema: { type: 'object' } }
      ),
    ],
  });
  replaceToolCache({
    userId: null,
    integrationKey: 'kapso',
    tools: [
      convertMcpTool(
        { key: 'kapso', name: 'Kapso' },
        { name: 'status', description: 'Status', inputSchema: { type: 'object' } }
      ),
    ],
  });

  const surface = await getMcpToolSurface({ userId: normalId, waId: '911111111111' });
  check('user gets cached GitHub tools without network', surface.length === 2);
  check('write tool requires confirmation', surface.find((tool) => tool.remoteName === 'create_issue')?.requiresConfirmation === true);
  check('read tool does not require confirmation', surface.find((tool) => tool.remoteName === 'list_issues')?.requiresConfirmation === false);
  check(
    'normal user cannot resolve Kapso tool',
    (await findMcpToolForUser({
      userId: normalId,
      waId: '911111111111',
      namespacedName: 'kapso__status',
    })) === null
  );
  check(
    'admin can resolve Kapso tool',
    Boolean(
      await findMcpToolForUser({
        userId: adminId,
        waId: '919876543210',
        namespacedName: 'kapso__status',
      })
    )
  );

  const githubTool = await getMcpToolForUser({
    userId: normalId,
    waId: '911111111111',
    name: 'github__create_issue',
  });
  check('confirmed tool can be rebuilt', Boolean(githubTool) && githubTool.requiresConfirmation);

  disconnectIntegration({ userId: normalId, integrationKey: 'github' });
  check(
    'disconnect removes tools',
    (await findMcpToolForUser({
      userId: normalId,
      waId: '911111111111',
      namespacedName: 'github__list_issues',
    })) === null
  );
  check('system disconnect is blocked', throws(() => disconnectIntegration({ userId: adminId, integrationKey: 'kapso' })));

  if (useKapso) {
    console.log('\nKapso live probe');
    const tools = await listMcpTools({
      serverUrl: 'https://api.kapso.ai/mcp',
      headers: { authorization: `Bearer ${process.env.KAPSO_API_KEY}` },
    });
    check('Kapso returns tools', tools.length > 0, `count=${tools.length}`);
    check('Kapso exposes status', tools.some((tool) => tool.name === 'status'));
  }

  closeDb();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

main()
  .then(() => {
    console.log(failures === 0 ? '\nAll MCP tests passed.' : `\n${failures} MCP test(s) failed.`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });

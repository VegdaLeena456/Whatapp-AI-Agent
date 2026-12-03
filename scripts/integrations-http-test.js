import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const port = 3217;
process.env.SQLITE_PATH = './data/integrations-http-test.sqlite';
process.env.PORT = String(port);
process.env.APP_BASE_URL = `http://127.0.0.1:${port}`;
process.env.LOG_LEVEL = 'error';
process.env.TOKEN_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.CONNECT_TOKEN_SECRET = 'http-test-connect-secret-0123456789';
process.env.INTEGRATION_ADMIN_WA_IDS = '919876543210';
process.env.KAPSO_API_KEY = 'test-kapso-key';
process.env.KAPSO_PROJECT_ID = 'test-project';
process.env.KAPSO_PHONE_NUMBER_ID = 'test-phone';
process.env.GEMINI_API_KEY = 'test-gemini';
process.env.GEMINI_MODEL = 'test-model';
process.env.KAPSO_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.REMINDER_SCHEDULER_ENABLED = 'false';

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

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`${process.env.APP_BASE_URL}/health`);
      if (response.ok) return true;
    } catch {
      // not ready yet
    }
    await sleep(250);
  }
  return false;
}

function cookiePair(setCookie) {
  return String(setCookie || '').split(';')[0];
}

async function main() {
  const { getDb, closeDb } = await import('../src/memory/db.js');
  const { runMigrations } = await import('../src/memory/migrate.js');
  const { createConnectionLink } = await import('../src/integrations/service.js');

  const db = getDb();
  runMigrations({ db });
  const normalId = Number(
    db.prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('911111111111', 'p')").run()
      .lastInsertRowid
  );
  const adminId = Number(
    db.prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('919876543210', 'p')").run()
      .lastInsertRowid
  );
  const normalLink = createConnectionLink({ userId: normalId });
  const adminLink = createConnectionLink({ userId: adminId });
  closeDb();

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let serverLog = '';
  child.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  try {
    console.log('\nHTTP routes');
    check('server starts and health is ok', await waitForHealth(), serverLog.slice(-500));

    const invalidPortal = await fetch(`${process.env.APP_BASE_URL}/integrations`, {
      redirect: 'manual',
    });
    check('portal requires a session', invalidPortal.status === 401);

    const firstOpen = await fetch(normalLink.url, { redirect: 'manual' });
    const firstCookie = cookiePair(firstOpen.headers.get('set-cookie'));
    check('one-time link redirects to portal', firstOpen.status === 303);
    check('one-time link sets a portal cookie', firstCookie.startsWith('wa_agent_connect='));

    const secondOpen = await fetch(normalLink.url, { redirect: 'manual' });
    check('one-time link cannot be reused', secondOpen.status === 400);

    const normalPortal = await fetch(`${process.env.APP_BASE_URL}/integrations`, {
      headers: { cookie: firstCookie },
      redirect: 'manual',
    });
    const normalHtml = await normalPortal.text();
    check('normal portal renders', normalPortal.status === 200 && normalHtml.includes('Connected apps'));
    check('normal portal lists GitHub', normalHtml.includes('GitHub'));
    check('normal portal lists Google Calendar', normalHtml.includes('Google Calendar'));
    check('normal portal hides Kapso', !normalHtml.includes('Kapso (admin only)'));
    check(
      'portal sends a locked-down CSP',
      String(normalPortal.headers.get('content-security-policy')).includes("default-src 'none'")
    );

    const adminOpen = await fetch(adminLink.url, { redirect: 'manual' });
    const adminCookie = cookiePair(adminOpen.headers.get('set-cookie'));
    const adminPortal = await fetch(`${process.env.APP_BASE_URL}/integrations`, {
      headers: { cookie: adminCookie },
      redirect: 'manual',
    });
    const adminHtml = await adminPortal.text();
    check('admin portal renders', adminPortal.status === 200);
    check('admin portal shows Kapso', adminHtml.includes('Kapso (admin only)'));
    check('admin portal shows system status', adminHtml.includes('Connected (system)'));
    check('admin portal hides token values', !adminHtml.includes('test-kapso-key'));
  } finally {
    child.kill();
    await sleep(300);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main()
  .then(() => {
    console.log(failures === 0 ? '\nAll integration HTTP tests passed.' : `\n${failures} HTTP test(s) failed.`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });

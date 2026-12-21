// probe: drive the production page like a user — type into #cmd, read output
import { chromium } from 'playwright';
const PORT = process.env.APPPORT || '8777';
const b = await chromium.launch(); const pg = await b.newPage();
pg.on('pageerror', (e) => console.log('[pageerror] ' + e.message));
await pg.goto('http://127.0.0.1:' + PORT + '/app.html');
await pg.waitForFunction("window.__out && window.__out.length > 10", null, { timeout: 90000 });
console.log('BOOT-OK');
await pg.fill('#cmd', 'echo app-$((6*7))-ok'); await pg.press('#cmd', 'Enter');
await pg.waitForFunction("window.__out.includes('app-42-ok')", null, { timeout: 20000 });
console.log('ECHO-OK (guest computed 6*7)');
await pg.fill('#cmd', 'echo saved-app > /root/state.txt'); await pg.press('#cmd', 'Enter');
await pg.waitForFunction("window.__out.includes('[recycled]')", null, { timeout: 45000 });
console.log('RECYCLED');
await pg.evaluate(() => { window.__out = ''; });
await pg.fill('#cmd', 'cat /root/state.txt'); await pg.press('#cmd', 'Enter');
await pg.waitForFunction("window.__out.includes('saved-app')", null, { timeout: 40000 });
console.log('APP-ROUNDTRIP-OK');
await b.close(); process.exit(0);

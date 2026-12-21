// proof: python3 is not there at boot; the first call lazily fetches it and it works
import { chromium } from 'playwright';
const b = await chromium.launch(); const pg = await b.newPage();
pg.on('pageerror', (e) => console.log('[pageerror] ' + e.message));
await pg.goto('http://127.0.0.1:8777/app.html');
await pg.waitForFunction("window.__out && window.__out.length > 10", null, { timeout: 150000 });
console.log('BOOT-OK');
await pg.fill('#cmd', 'which python3'); await pg.press('#cmd', 'Enter'); await pg.waitForTimeout(2500);
console.log('which python3 -> ' + (await pg.evaluate(() => window.__out.split('\n').filter((l) => l.includes('python3') || l.includes('not found')).pop() || '?')));
const t0 = Date.now();
await pg.fill('#cmd', 'python3 -c "print(6*7)"'); await pg.press('#cmd', 'Enter');
await pg.waitForFunction("window.__out.includes('42')", null, { timeout: 180000, polling: 500 });
console.log('PYTHON-ON-DEMAND-OK in ' + Math.round((Date.now() - t0) / 1000) + ' s (first call includes the lazy fetch)');
const t1 = Date.now();
await pg.fill('#cmd', 'python3 -c "print(10*10)"'); await pg.press('#cmd', 'Enter');
await pg.waitForFunction("window.__out.includes('100')", null, { timeout: 60000, polling: 300 });
console.log('second call: ' + Math.round((Date.now() - t1) / 1000) + ' s (already installed)');
await b.close(); process.exit(0);

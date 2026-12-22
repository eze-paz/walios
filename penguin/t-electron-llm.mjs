// an LLM drives the Electron penguin window via CDP; you watch the window act
import { chromium } from 'playwright';
const LLM = 'http://127.0.0.1:18080/v1/chat/completions';
const post = (body) => fetch(LLM, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const b = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = b.contexts()[0];
let pg = ctx.pages().find((p) => p.url().includes('8777'));
if (!pg) { pg = await ctx.newPage(); await pg.goto('http://127.0.0.1:8777/app.html'); }
console.log('window: ' + pg.url());
await pg.waitForFunction("window.__out && window.__out.length > 10", null, { timeout: 150000 });
console.log('BOOT-OK (the machine in the window is up)');
for (let turn = 1; turn <= 5; turn++) {
  const out = await pg.evaluate(() => window.__out.slice(-700));
  const r = await post({ model: 'local/qwen4-35b', messages: [
    { role: 'system', content: 'You are using a small Linux (busybox) machine called penguin running in a browser window. Reply with exactly ONE shell command line, nothing else: no markdown, no explanation.' },
    { role: 'user', content: 'Terminal so far:\n' + out + '\n\nWhat command do you run next?' } ], max_tokens: 80 });
  const raw = (r.choices?.[0]?.message?.content || '').trim();
  const cmd = raw.replace(/```[a-z]*|`/g, '').split('\n').filter((l) => l.trim()).pop() || '';
  if (!cmd) { console.log('turn ' + turn + ': LLM said: ' + raw.slice(0, 120)); break; }
  console.log('\n[turn ' + turn + '] $ ' + cmd);
  await pg.fill('#cmd', cmd); await pg.press('#cmd', 'Enter');
  await pg.waitForTimeout(6000);
  const after = await pg.evaluate(() => window.__out.slice(-600));
  console.log(after.split('\n').slice(-7).join('\n'));
}
console.log('\nDEMO-DONE');
process.exit(0);

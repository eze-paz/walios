// qwen4-35b drives the penguin machine: the LLM types shell commands into the page
import { chromium } from 'playwright';
const CDPP = process.env.CDPP || '0';
const APPURL = process.env.APPURL || 'http://127.0.0.1:8777/app.html';
const TURNS = +(process.env.TURNS || 4);
const LLM = 'http://127.0.0.1:18080/v1/chat/completions';
const MODEL = 'local/qwen4-35b';
const post = (body) => fetch(LLM, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(r.status + ' ' + JSON.stringify(j).slice(0, 140)); return j; });
const textOf = (m) => { const c = m && m.content; return Array.isArray(c) ? c.map((p) => (p && p.text) || '').join('') : String(c || ''); };
const cmdOf = (m) => {
  let t = textOf(m).replace(/<think[\s\S]*?<\/think>/gi, '').replace(/```\w*|`/g, '');
  const lines = t.split('\n').map((s) => s.trim()).filter(Boolean).map((l) => l.replace(/^\$\s+/, '')).filter(Boolean);
  let cmd = lines.pop() || '';
  if (!cmd) cmd = String((m && m.reasoning_content) || '').split('\n').map((s) => s.trim()).filter(Boolean).pop() || '';
  return cmd;
};
let pg;
if (CDPP !== '0') {
  const b = await chromium.connectOverCDP('http://127.0.0.1:' + CDPP);
  const ctx = b.contexts()[0];
  pg = ctx.pages().find((p) => p.url().includes('8777'));
  if (!pg) { pg = await ctx.newPage(); await pg.goto(APPURL); }
  console.log('driving the real window: ' + pg.url());
} else {
  const b = await chromium.launch();
  pg = await b.newPage();
  await pg.goto(APPURL);
  console.log('(headless) ' + APPURL);
}
await pg.waitForFunction("window.__out && window.__out.length > 10", null, { timeout: 150000 });
console.log('BOOT-OK (penguin machine up)');
for (let turn = 1; turn <= TURNS; turn++) {
  const out = await pg.evaluate(() => window.__out.slice(-700));
  const sys = { role: 'system', content: 'You are using a small Linux (busybox) machine called penguin running in a browser window. Reply with exactly ONE shell command line, nothing else: no markdown, no explanation.' };
  const usr = { role: 'user', content: 'Terminal so far:\n' + out + '\n\nWhat command do you run next?' };
  const bodies = [
    { model: MODEL, messages: [sys, usr], max_tokens: 700, chat_template_kwargs: { enable_thinking: false } },
    { model: MODEL, messages: [sys, usr], max_tokens: 700 },
  ];
  let cmd = '', raw = '';
  for (const body of bodies) {
    try {
      const r = await post(body);
      raw = JSON.stringify(r).slice(0, 180);
      const m = (r.choices && r.choices[0] && r.choices[0].message) || {};
      cmd = cmdOf(m) || String((r.choices && r.choices[0] && r.choices[0].text) || '').trim();
      if (cmd) break;
    } catch (e) { raw = 'ERR ' + e.message; }
  }
  if (!cmd) { console.log('turn ' + turn + ': no usable command. last reply: ' + raw); break; }
  if (turn === 1) console.log('[llm] ' + raw.slice(0, 140));
  console.log('\n[turn ' + turn + '] $ ' + cmd);
  await pg.fill('#cmd', cmd);
  await pg.press('#cmd', 'Enter');
  await pg.waitForTimeout(6000);
  console.log((await pg.evaluate(() => window.__out.slice(-500))).split('\n').slice(-6).join('\n'));
}
console.log('\nDEMO-DONE');
process.exit(0);

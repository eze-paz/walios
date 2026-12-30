#!/usr/bin/env node
// Collects tests/bench/python/results-*.json into one markdown table (median ms per workload,
// lower is better), printed to stdout and appended to $GITHUB_STEP_SUMMARY when set.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORDER = ['native', 'walios', 'pyodide', 'unkernel', 'tablinux', 'v86', 'c2w', 'webvm'];
const res = ORDER.map((e) => { try { return JSON.parse(fs.readFileSync(path.join(HERE, `results-${e}.json`), 'utf8')); } catch (_) { return null; } })
  .filter(Boolean);
const names = [...new Set(res.flatMap((r) => Object.keys(r.rows)))];
const cell = (r, n) => (r.rows[n] ? r.rows[n].median_ms.toFixed(1) : '—');
const lines = [
  '### Python CPU benchmark (median ms of 5 runs after a warm-up, lower is better)',
  '',
  '| workload | ' + res.map((r) => r.engine).join(' | ') + ' |',
  '|---|' + res.map(() => '---:|').join(''),
  ...names.map((n) => `| ${n} | ` + res.map((r) => cell(r, n)).join(' | ') + ' |'),
  '| **total** | ' + res.map((r) => names.every((n) => r.rows[n]) ? '**' + names.reduce((s, n) => s + r.rows[n].median_ms, 0).toFixed(1) + '**' : '—').join(' | ') + ' |',
  '| python | ' + res.map((r) => r.python || '—').join(' | ') + ' |',
  '| startup: page load to the first line of Python (s) | ' + res.map((r) => (r.startup_s == null ? '—' : r.startup_s)).join(' | ') + ' |',
  '| runtime | ' + res.map((r) => r.version || '—').join(' | ') + ' |',
  '',
];
const md = lines.join('\n');
console.log(md);
// The totals as an annotation too: readable on the run's page and through the API without a login.
if (process.env.GITHUB_ACTIONS) console.log('::notice title=Python benchmark::' + res.map((r) => r.engine + ': ' + names.map((n) => cell(r, n)).join(' ') + ' ms, startup ' + (r.startup_s ?? '-') + ' s').join('%0A'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
fs.writeFileSync(path.join(HERE, 'results.md'), md + '\n');

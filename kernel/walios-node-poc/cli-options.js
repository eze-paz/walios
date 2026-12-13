'use strict';
// node's command line, parsed the way node parses it -- against node v22's own option table.
//
// node-options.json is generated from the v22 source (src/node_options.cc for names, types and
// aliases; node_options.h for defaults: see node-suite/mkopts.py). It backs both halves:
//   - internalBinding('options').getCLIOptionsValues(): EVERY option has its real default, so
//     lib/ code that reads one (net's --network-family-autoselection-attempt-timeout, ...)
//     gets 250, not undefined -> NaN.
//   - the CLI: `node --expose-internals --no-warnings -r ./x.js t.js` is accepted the way node
//     accepts it, and `node --bogus` is still "bad option" (exit 9).
// Must run BEFORE boot: lib/internal/options.js caches the values on its first read.

const TABLE = require('./node-options.json');
const T = { kNoOp: 0, kV8Option: 1, kBoolean: 2, kInteger: 3, kUInteger: 4, kString: 5, kHostPort: 6, kStringList: 7 };

function defaults() {
  const v = {};
  for (const [k, o] of Object.entries(TABLE.options)) {
    v[k] = o.type === T.kStringList ? [] : o.type === T.kHostPort ? { host: '127.0.0.1', port: 9229 } : o.value;
  }
  return v;
}

// argv (without argv[0]) -> { values, execArgv, script, scriptArgs, error }
function parseCli(args) {
  const values = defaults();
  const execArgv = [];
  let i = 0, error = null, script = null, evalGiven = false;
  const expand = (a) => {
    // "-pe" style and the "--x=" alias forms
    if (TABLE.aliases[a]) return TABLE.aliases[a].slice();
    return [a];
  };
  while (i < args.length) {
    let a = args[i];
    if (a === '--') { execArgv.push(a); i++; break; }
    if (a === '-' || !a.startsWith('-')) break;                       // the script (or stdin)
    let inline;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const raw = args[i];
    let names = expand(a);
    if (names.length === 1 && TABLE.aliases[a + '=']) names = TABLE.aliases[a + '='].slice();
    // --no-foo for booleans
    let negate = false;
    let name = names[0];
    if (!TABLE.options[name] && name.startsWith('--no-') && TABLE.options['--' + name.slice(5)] &&
        TABLE.options['--' + name.slice(5)].type === T.kBoolean) { name = '--' + name.slice(5); negate = true; }
    const opt = TABLE.options[name];
    if (!opt) {
      // V8's own flags (--expose-gc, --stack-size=...): node hands them to V8, which this
      // node cannot reconfigure (it is the page's V8). Accepted, as a node with such a V8 would.
      if (/^--(expose[-_]gc|allow[-_]natives[-_]syntax|stack[-_]size|max[-_]old[-_]space[-_]size|max[-_]semi[-_]space[-_]size|harmony[\w-]*|no[-_]opt|always[-_]opt|predictable|random[-_]seed|single[-_]threaded|v8[-_]options|turbo[\w-]*|no[-_]turbo[\w-]*|expose[-_]externalize[-_]string|js[-_][\w-]+|no[-_]js[-_][\w-]+|experimental[-_]wasm[\w-]*|wasm[\w-]*|interrupt[-_]budget|gc[-_]interval|optimize[-_]for[-_]size|enable[-_][\w-]+|disable[-_][\w-]+)$/.test(name)) {
        execArgv.push(raw); i++; continue;
      }
      error = 'bad option: ' + raw; break;
    }
    execArgv.push(raw); i++;
    let value;
    switch (opt.type) {
      case T.kNoOp: case T.kV8Option: continue;
      case T.kBoolean: value = !negate; break;
      default: {
        if (inline !== undefined) value = inline;
        else if (names.length > 1) value = names.slice(1).join(' ');
        else {
          if (i >= args.length) { error = raw + ' requires an argument'; break; }
          value = args[i]; execArgv.push(value); i++;
        }
      }
    }
    if (error) break;
    // "--print <arg>" is node's alias for -pe: -p followed by code means print AND eval it
    if (opt.type === T.kBoolean && TABLE.aliases[name + ' <arg>'] && i < args.length && !args[i].startsWith('-')) {
      names = expand(TABLE.aliases[name + ' <arg>'][0]);
    }
    // the other names of a multi-name alias: booleans are set, a valued one takes the next arg
    for (const extra of names.slice(1)) {
      const eo = TABLE.options[extra];
      if (!eo) continue;
      if (eo.type === T.kBoolean) values[extra] = true;
      else if (opt.type === T.kBoolean) {
        if (i >= args.length) { error = raw + ' requires an argument'; break; }
        values[extra] = args[i]; execArgv.push(args[i]); i++;
      }
    }
    if (error) break;
    if (opt.type === T.kStringList) values[name] = values[name].concat([value]);
    else if (opt.type === T.kInteger || opt.type === T.kUInteger) values[name] = Number(value);
    else if (opt.type === T.kHostPort) {
      const m = /^(?:(.*):)?(\d+)$/.exec(String(value));
      values[name] = m ? { host: m[1] || '127.0.0.1', port: Number(m[2]) } : { host: String(value), port: 9229 };
    } else values[name] = value;
    if (name === '--eval' || names.includes('--eval')) evalGiven = true;
  }
  // with -e/-p the remaining args are all script arguments (process.argv[1...])
  if (!error && !evalGiven && i < args.length) script = args[i++];
  return { values, execArgv, script, scriptArgs: args.slice(i), evalGiven, error };
}

// NODE_OPTIONS: the same parser, only options marked kAllowedInEnvvar.
function parseNodeOptions(str) {
  const parts = (String(str || '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []).map((s) => s.replace(/^(["'])(.*)\1$/, '$2'));
  for (const p of parts) {
    const n = p.split('=')[0];
    const o = TABLE.options[n] || TABLE.options[(TABLE.aliases[n] || [])[0]];
    if (o && o.env !== 0) return { error: p + ' is not allowed in NODE_OPTIONS' };
  }
  return parseCli(parts);
}

function optionsInfo() {
  const options = new Map(), aliases = new Map();
  for (const [k, o] of Object.entries(TABLE.options)) options.set(k, { helpText: '', envVarSettings: o.env, type: o.type, defaultIsTrue: o.defaultIsTrue });
  for (const [k, v] of Object.entries(TABLE.aliases)) aliases.set(k, v);
  return { options, aliases };
}

module.exports = { parseCli, parseNodeOptions, optionsInfo, defaults, TYPES: T };

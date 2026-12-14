# node-options.json for walios-node: node v22's CLI option table, from its own source.
# Names, types and aliases are parsed from src/node_options.cc; defaults from the struct
# initializers in src/node_options.h (field -> option via the &Class::field in AddOption);
# where the header gives no parseable default, the value a real node (v24) reports is used.
# Usage: python -I mkopts.py <node-v22.tar.gz> <opts-v24.json> <out.json>
import sys, tarfile, re, json
src, v24p, out = sys.argv[1:4]
v24 = json.load(open(v24p))
with tarfile.open(src, 'r:gz') as t:
    root = t.getmembers()[0].name.split('/')[0]
    cc = t.extractfile(root + '/src/node_options.cc').read().decode()
    hh = t.extractfile(root + '/src/node_options.h').read().decode()

# field defaults: `  bool foo = true;`, `  int64_t x = 10;`, `  std::string s = "x";`
defaults = {}
for m in re.finditer(r'^\s*(bool|u?int\d*_t|int|unsigned|double|std::string|std::vector<std::string>|HostPort)\s+(\w+)\s*(?:=\s*([^;{]+)|\{([^;]*)\})?;', hh, re.M):
    typ, field, init, brace = m.group(1), m.group(2), m.group(3), m.group(4)
    v = (init if init is not None else brace)
    defaults[field] = (typ, None if v is None else v.strip())

TYPES = {'kNoOp': 0, 'kV8Option': 1, 'kBoolean': 2, 'kInteger': 3, 'kUInteger': 4, 'kString': 5, 'kHostPort': 6, 'kStringList': 7}
opts, aliases = {}, {}
for m in re.finditer(r'AddOption\(\s*"(--[\w-]+)"\s*,(.*?)\);', cc, re.S):
    name, rest = m.group(1), m.group(2)
    env = 0 if 'kAllowedInEnvvar' in rest else 1
    fm = re.search(r'&\w+::(\w+)', rest)
    field = fm.group(1) if fm else None
    typ = None
    if 'V8Option{}' in rest or 'V8Option()' in rest: typ = 1
    elif 'NoOp{}' in rest or 'NoOp()' in rest: typ = 0
    elif field and field in defaults:
        ft = defaults[field][0]
        typ = 2 if ft == 'bool' else 7 if 'vector' in ft else 5 if 'string' in ft else 6 if ft == 'HostPort' else 4 if ft.startswith('u') else 3
    elif name in v24['types']: typ = v24['types'][name][0]
    else: typ = 2
    default_is_true = 'kDefaultIsTrue' in rest or ', true)' in rest.replace(' ', ' ')
    # the value
    val = None
    if field and field in defaults and defaults[field][1] is not None:
        raw = defaults[field][1]
        if typ == 2: val = raw == 'true'
        elif typ in (3, 4):
            try: val = int(eval(raw.replace('LL', '').replace('ULL', '').replace('UL', '').replace('U', '')))
            except Exception: val = v24['values'].get(name)
        elif typ == 5: val = raw.strip('"') if raw.startswith('"') else ''
        elif typ == 7: val = []
        else: val = v24['values'].get(name) if typ in (2, 3, 4) else None
    elif name in v24['values'] and typ in (2, 3, 4): val = v24['values'][name]
    elif typ == 2: val = False
    elif typ == 7: val = []
    elif typ == 5: val = ''
    if typ == 5 and not isinstance(val, str): val = ''
    if typ == 7 and not isinstance(val, list): val = []
    opts[name] = {'type': typ, 'env': env, 'value': val, 'defaultIsTrue': bool(default_is_true)}
for m in re.finditer(r'AddAlias\(\s*"([^"]+)"\s*,\s*(\{[^}]*\}|"[^"]*")\s*\)', cc):
    a, target = m.group(1), m.group(2)
    aliases[a] = re.findall(r'"([^"]+)"', target)
json.dump({'node': root, 'options': opts, 'aliases': aliases}, open(out, 'w'), indent=0, sort_keys=True)
diff = [k for k in opts if k in v24['values'] and opts[k]['value'] != v24['values'][k] and opts[k]['type'] not in (0, 1)]
print(len(opts), 'options,', len(aliases), 'aliases; differ from v24:', diff[:30])

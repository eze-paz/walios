# run.mjs: X86_SEQ={tag: {env}}: the program run once for each, one process after another in one page
p='tests/x86/run.mjs'; s=open(p).read(); a="  if (c.kind === 'exact') return "
assert s.count(a)==1
s=s.replace(a,"""  if (process.env.X86_SEQ) return 'sh /opt/x86_64/.own.sh; ' + JSON.parse(process.env.X86_SEQ).map(([t, e]) => `echo "T tag ${t}" >>/tmp/e; ${e} blink -0 ${q(p)} ${q(p)} ${a.map(q).join(' ')} >/tmp/o 2>>/tmp/e </dev/null; echo "T rc $? $(tr '\\\\n' ' ' </tmp/o | head -c 90)" >>/tmp/e; `).join('') + 'ls -l /rec; echo "__rc=0"; echo __err; cat /tmp/e';
"""+a)
open(p,'w').write(s)

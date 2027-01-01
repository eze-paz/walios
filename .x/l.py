import json, re, collections
for _ in range(12):
    d = [{"id": i, "name": "n%d" % (i * 7 % 1000), "v": [i, i / 3, str(i)]} for i in range(6000)]
    s = json.dumps(d); e = json.loads(s); c = collections.Counter(x["name"] for x in e)
    r = (len(s), len(re.findall(r'"n(\d+)"', s)), sum(c.values()), sum(hash(k) & 1 for k in map(str, range(50000))) > 0, sorted(e, key=lambda x: x["name"])[5]["id"])
print(r)

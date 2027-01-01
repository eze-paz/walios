const d = Array.from({ length: 60000 }, (_, i) => ({ id: i, name: 'n' + (i * 7 % 1000), v: [i, i / 3, String(i)] }));
const s = JSON.stringify(d), e = JSON.parse(s), m = new Map(); for (const x of e) m.set(x.name, (m.get(x.name) || 0) + 1);
let h = 0; for (let k = 0; k < 200; k++) for (let i = 0; i < s.length; i += 7) h = (h * 31 + s.charCodeAt(i)) | 0; console.log(s.length, m.size, h, e.sort((a, b) => a.name < b.name ? -1 : 1)[5].id);

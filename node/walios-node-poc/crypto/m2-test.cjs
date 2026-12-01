const fs = require('fs'), nc = require('node:crypto');
const { makeCryptoBinding } = require('./crypto-binding.js');
const realm = { Buffer, loadWasm: () => fs.readFileSync(process.argv[2]), pending: { n: 0 } };
const b = makeCryptoBinding(realm);
let ok = 0, bad = 0;
const eq = (n, a, w) => { const s = Buffer.compare(Buffer.from(a), Buffer.from(w)) === 0; s ? ok++ : bad++; console.log((s ? 'OK  ' : 'BAD ') + n + (s ? '' : ' got ' + Buffer.from(a).toString('hex') + ' want ' + Buffer.from(w).toString('hex'))); };
const t = (n, f) => { try { f(); } catch (e) { bad++; console.log('BAD ' + n + ' threw ' + (e.code || '') + ' ' + e.message + '\n' + e.stack); } };
const expectCode = (n, f, code) => { try { f(); bad++; console.log('BAD ' + n + ' did not throw'); } catch (e) { if (e.code === code) { ok++; console.log('OK  ' + n + ' -> ' + e.code + ': ' + e.message); } else { bad++; console.log('BAD ' + n + ' -> ' + e.code + ': ' + e.message); } } };
const data = Buffer.from('hello walios '.repeat(50));

t('hash', () => { const h = new b.Hash('sha256', undefined, -1, {}); h.update(data); h.update('xyz', 'utf8');
  eq('hash sha256', h.digest(), nc.createHash('sha256').update(data).update('xyz').digest());
  eq('hash 2nd digest same', Buffer.from(h.digest('hex')), Buffer.from(nc.createHash('sha256').update(data).update('xyz').digest('hex'))); });
t('hash copy', () => { const h = new b.Hash('sha512', undefined, -1, {}); h.update('a'); const c = new b.Hash(h, undefined, -1, {}); c.update('b'); eq('hash copy', c.digest(), nc.createHash('sha512').update('ab').digest()); });
t('shake', () => { const h = new b.Hash('shake256', 40, -1, {}); h.update(data); eq('shake256/40', h.digest(), nc.createHash('shake256', { outputLength: 40 }).update(data).digest());
  const h2 = new b.Hash('shake128', undefined, -1, {}); h2.update(data); eq('shake128 default', h2.digest(), nc.createHash('shake128').update(data).digest()); });
expectCode('not xof', () => new b.Hash('sha256', 28, -1, {}), 'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH');
t('bad digest', () => { try { new b.Hash('nope', undefined, -1, {}); bad++; } catch (e) { console.log('OK  bad digest ->', e.message, e.code); ok++; } });
t('oneshot', () => eq('oneshot sha1 hex', Buffer.from(b.oneShotDigest('sha1', -1, {}, 'abc', 'hex')), Buffer.from(nc.hash('sha1', 'abc'))));
t('hmac', () => { const m = new b.Hmac(); m.init('sha384', Buffer.from('k')); m.update(data); eq('hmac', m.digest(), nc.createHmac('sha384', 'k').update(data).digest()); eq('hmac 2nd digest empty', m.digest(), Buffer.alloc(0)); });
expectCode('hmac bad digest', () => new b.Hmac().init('nope', Buffer.from('k')), 'ERR_CRYPTO_INVALID_DIGEST');
t('pbkdf2', () => { const [e, r] = new b.PBKDF2Job(b.kCryptoJobSync, Buffer.from('pw'), Buffer.from('salt'), 1000, 32, 'sha256').run(); if (e) throw e; eq('pbkdf2', new Uint8Array(r), nc.pbkdf2Sync('pw', 'salt', 1000, 32, 'sha256')); });
t('scrypt', () => { const [e, r] = new b.ScryptJob(b.kCryptoJobSync, Buffer.from('pw'), Buffer.from('salt'), 1024, 8, 1, 32 << 20, 32).run(); if (e) throw e; eq('scrypt', new Uint8Array(r), nc.scryptSync('pw', 'salt', 32, { N: 1024 })); });
expectCode('scrypt bad N', () => new b.ScryptJob(b.kCryptoJobSync, Buffer.from('pw'), Buffer.from('salt'), 3, 8, 1, 32 << 20, 32), 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS');
t('hkdf', () => { const k = new b.KeyObjectHandle(); k.init(b.kKeyTypeSecret, Buffer.from('ikm')); const [e, r] = new b.HKDFJob(b.kCryptoJobSync, 'sha256', k, Buffer.from('salt'), Buffer.from('info'), 42).run(); if (e) throw e; eq('hkdf', new Uint8Array(r), Buffer.from(nc.hkdfSync('sha256', 'ikm', 'salt', 'info', 42))); });
t('hashjob', () => { const [e, r] = new b.HashJob(b.kCryptoJobSync, 'sha384', data).run(); if (e) throw e; eq('hashjob', new Uint8Array(r), nc.createHash('sha384').update(data).digest()); });
t('hmacjob', () => { const k = new b.KeyObjectHandle(); k.init(b.kKeyTypeSecret, Buffer.from('key')); const [e, r] = new b.HmacJob(b.kCryptoJobSync, b.kSignJobModeSign, 'sha256', k, data).run(); if (e) throw e; const want = nc.createHmac('sha256', 'key').update(data).digest(); eq('hmacjob sign', new Uint8Array(r), want);
  const [e2, v] = new b.HmacJob(b.kCryptoJobSync, b.kSignJobModeVerify, 'sha256', k, data, want).run(); v === true ? ok++ : (bad++, console.log('BAD hmacjob verify', e2, v)); });
t('gcm', () => { const key = nc.randomBytes(32), iv = nc.randomBytes(12); const c = new b.CipherBase(true); c.initiv('aes-256-gcm', key, iv, -1); c.setAAD(Buffer.from('aad'), -1); const ct = Buffer.concat([c.update(data), c.final()]); const tag = c.getAuthTag();
  const w = nc.createCipheriv('aes-256-gcm', key, iv); w.setAAD(Buffer.from('aad')); const wct = Buffer.concat([w.update(data), w.final()]); eq('gcm ct', ct, wct); eq('gcm tag', tag, w.getAuthTag());
  const d = new b.CipherBase(false); d.initiv('aes-256-gcm', key, iv, -1); d.setAAD(Buffer.from('aad'), -1); d.setAuthTag(tag); eq('gcm dec', Buffer.concat([d.update(ct), d.final()]), data);
  const d2 = new b.CipherBase(false); d2.initiv('aes-256-gcm', key, iv, -1); d2.setAuthTag(Buffer.alloc(16)); d2.update(ct); try { d2.final(); bad++; console.log('BAD bad tag accepted'); } catch (e) { console.log('OK  gcm bad tag ->', e.message); ok++; } });
t('ccm', () => { const key = nc.randomBytes(16), iv = nc.randomBytes(12); const c = new b.CipherBase(true); c.initiv('aes-128-ccm', key, iv, 16); c.setAAD(Buffer.from('aad'), data.length); const ct = Buffer.concat([c.update(data), c.final()]);
  const w = nc.createCipheriv('aes-128-ccm', key, iv, { authTagLength: 16 }); w.setAAD(Buffer.from('aad'), { plaintextLength: data.length }); eq('ccm ct', ct, Buffer.concat([w.update(data), w.final()])); eq('ccm tag', c.getAuthTag(), w.getAuthTag());
  const d = new b.CipherBase(false); d.initiv('aes-128-ccm', key, iv, 16); d.setAuthTag(c.getAuthTag()); d.setAAD(Buffer.from('aad'), ct.length); eq('ccm dec', Buffer.concat([d.update(ct), d.final()]), data); });
expectCode('ccm no taglen', () => new b.CipherBase(true).initiv('aes-128-ccm', Buffer.alloc(16), Buffer.alloc(12), -1), 'ERR_CRYPTO_INVALID_AUTH_TAG');
t('cbc', () => { const key = nc.randomBytes(16), iv = nc.randomBytes(16); const c = new b.CipherBase(true); c.initiv('aes-128-cbc', key, iv, -1); const w = nc.createCipheriv('aes-128-cbc', key, iv); eq('cbc', Buffer.concat([c.update(data), c.final()]), Buffer.concat([w.update(data), w.final()])); });
t('ecb nopad', () => { const key = nc.randomBytes(16); const c = new b.CipherBase(true); c.initiv('aes-128-ecb', key, null, -1); c.setAutoPadding(false); const w = nc.createCipheriv('aes-128-ecb', key, null); w.setAutoPadding(false); eq('ecb nopad', Buffer.concat([c.update(Buffer.alloc(32, 7)), c.final()]), Buffer.concat([w.update(Buffer.alloc(32, 7)), w.final()])); });
t('chacha', () => { const key = nc.randomBytes(32), iv = nc.randomBytes(12); const c = new b.CipherBase(true); c.initiv('chacha20-poly1305', key, iv, -1); const ct = Buffer.concat([c.update(data), c.final()]); const w = nc.createCipheriv('chacha20-poly1305', key, iv); eq('chacha ct', ct, Buffer.concat([w.update(data), w.final()])); eq('chacha tag', c.getAuthTag(), w.getAuthTag()); });
expectCode('bad iv', () => new b.CipherBase(true).initiv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(3), -1), 'ERR_CRYPTO_INVALID_IV');
expectCode('bad key', () => new b.CipherBase(true).initiv('aes-128-cbc', Buffer.alloc(5), Buffer.alloc(16), -1), 'ERR_CRYPTO_INVALID_KEYLEN');
expectCode('unknown cipher', () => new b.CipherBase(true).initiv('nope', Buffer.alloc(5), null, -1), 'ERR_CRYPTO_UNKNOWN_CIPHER');
expectCode('final twice', () => { const c = new b.CipherBase(true); c.initiv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(16), -1); c.final(); c.final(); }, 'ERR_CRYPTO_INVALID_STATE');
t('bad decrypt', () => {
  const key = nc.randomBytes(16), iv = nc.randomBytes(16); let wantCode;
  try { const w = nc.createDecipheriv('aes-128-cbc', key, iv); w.update(Buffer.alloc(16)); w.final(); } catch (e) { wantCode = e.code; }
  const d = new b.CipherBase(false); d.initiv('aes-128-cbc', key, iv, -1); d.update(Buffer.alloc(16));
  try { d.final(); console.log('    (padding happened to be valid)'); ok++; }
  catch (e) { const same = e.code === wantCode; console.log((same ? 'OK  ' : 'BAD ') + 'bad decrypt ->', e.code, '| node:', wantCode, '|', e.message, '|', e.library, '|', e.reason); same ? ok++ : bad++; }
});
t('cipherinfo', () => {
  eq('cipherinfo cbc', Buffer.from(JSON.stringify(b.getCipherInfo({}, 'aes-128-cbc'))), Buffer.from(JSON.stringify(nc.getCipherInfo('aes-128-cbc'))));
  eq('cipherinfo nid', Buffer.from(JSON.stringify(b.getCipherInfo({}, 419))), Buffer.from(JSON.stringify(nc.getCipherInfo(419))));
  eq('cipherinfo gcm iv8', Buffer.from(JSON.stringify(b.getCipherInfo({}, 'aes-128-gcm', undefined, 8))), Buffer.from(JSON.stringify(nc.getCipherInfo('aes-128-gcm', { ivLength: 8 }))));
  (b.getCipherInfo({}, 'aes-128-cbc', undefined, 8) === undefined) ? ok++ : bad++;
});
t('lists', () => { console.log('    hashes', b.getHashes().length, 'ciphers', b.getCiphers().length, 'curves', b.getCurves().length, '| node', nc.getHashes().length, nc.getCiphers().length, nc.getCurves().length); ok++; });
t('prime', () => { const [e, r] = new b.RandomPrimeJob(b.kCryptoJobSync, 64, false).run(); if (e) throw e; const p = BigInt('0x' + Buffer.from(r).toString('hex')); const [, r2] = new b.CheckPrimeJob(b.kCryptoJobSync, new Uint8Array(r), 0).run(); (r2 === true && nc.checkPrimeSync(p)) ? ok++ : (bad++, console.log('BAD prime', p, r2)); });
t('random', () => { const buf = Buffer.alloc(100000); new b.RandomBytesJob(b.kCryptoJobSync, buf, 10, 99990).run(); (buf.subarray(10).some((x) => x) && buf[0] === 0) ? ok++ : bad++; });
t('secretkey', () => { const [, h] = new b.SecretKeyGenJob(b.kCryptoJobSync, 256).run(); h.getSymmetricKeySize() === 32 ? ok++ : bad++; const j = h.exportJwk({ kty: "oct" }, false); const h2 = new b.KeyObjectHandle(); h2.initJwk(j) === b.kKeyTypeSecret ? ok++ : bad++; h.equals(h2) ? ok++ : bad++; });
t('timing', () => { b.timingSafeEqual(Buffer.from('ab'), Buffer.from('ab')) === true ? ok++ : bad++; });
expectCode('timing len', () => b.timingSafeEqual(Buffer.from('ab'), Buffer.from('a')), 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH');
t('mem stable', () => { for (let i = 0; i < 3000; i++) { const h = new b.Hash('sha256', undefined, -1, {}); h.update(data); h.digest(); const c = new b.CipherBase(true); c.initiv('aes-128-gcm', Buffer.alloc(16), Buffer.alloc(12), -1); c.update(data); c.final(); } console.log('    3000 hash+gcm rounds ok'); ok++; });
t('async', () => { const j = new b.PBKDF2Job(b.kCryptoJobAsync, Buffer.from('pw'), Buffer.from('salt'), 1, 8, 'sha1'); j.ondone = (e, r) => eq('async pbkdf2 ondone', new Uint8Array(r), nc.pbkdf2Sync('pw', 'salt', 1, 8, 'sha1')); j.run() === undefined ? ok++ : bad++; });
setTimeout(() => console.log(bad ? `FAIL ${ok} ok ${bad} bad` : `PASS ${ok}`), 100);

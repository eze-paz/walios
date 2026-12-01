// m2-keys-test.cjs <crypto.wasm>: milestone 2 of walios-node's crypto binding (crypto-binding.js over
// crypto.wasm) against this Node's own crypto: keys (parse/export PEM/DER/JWK, encrypted PKCS#8,
// details), key-pair jobs, Sign/Verify/SignJob, RSA encryption, ECDH, DH, webcrypto jobs, X509, SPKAC.
const fs = require('fs'), path = require('path'), nc = require('node:crypto');
const { makeCryptoBinding } = require('./crypto-binding.js');
const realm = { Buffer, loadWasm: () => fs.readFileSync(process.argv[2]), pending: { n: 0 } };
const b = makeCryptoBinding(realm);
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'm2-fixtures.json'), 'utf8'));
let ok = 0, bad = 0;
const pass = (n, cond, extra) => { cond ? ok++ : bad++; console.log((cond ? 'OK  ' : 'BAD ') + n + (cond || extra === undefined ? '' : '  ' + extra)); };
const eqb = (n, a, w) => pass(n, Buffer.compare(Buffer.from(a), Buffer.from(w)) === 0, 'got ' + Buffer.from(a).toString('hex').slice(0, 120) + ' want ' + Buffer.from(w).toString('hex').slice(0, 120));
const eqj = (n, a, w) => { const sa = JSON.stringify(a), sw = JSON.stringify(w); pass(n, sa === sw, 'got ' + sa + ' want ' + sw); };
const t = (n, f) => { try { f(); } catch (e) { bad++; console.log('BAD ' + n + ' threw ' + (e.code || '') + ' ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 6).join('\n')); } };
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort());
const { kKeyTypePublic: PUB, kKeyTypePrivate: PRIV, kKeyFormatPEM: PEM, kKeyFormatDER: DER, kKeyFormatJWK: JWK,
  kKeyEncodingPKCS1: PKCS1, kKeyEncodingPKCS8: PKCS8, kKeyEncodingSPKI: SPKI, kKeyEncodingSEC1: SEC1, kCryptoJobSync: SYNC } = b;

const privHandle = (pem, pass, fmt) => { const h = new b.KeyObjectHandle(); h.init(PRIV, Buffer.from(pem), fmt === undefined ? PEM : fmt, fmt === undefined ? undefined : b.kKeyEncodingPKCS8, pass); return h; };
const pubHandle = (pem) => { const h = new b.KeyObjectHandle(); h.init(PUB, Buffer.from(pem), PEM, undefined, undefined); return h; };

const kinds = {
  rsa: nc.generateKeyPairSync('rsa', { modulusLength: 2048 }),
  'rsa-pss': nc.generateKeyPairSync('rsa-pss', { modulusLength: 2048, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 32 }),
  ec: nc.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  ed25519: nc.generateKeyPairSync('ed25519'),
  x25519: nc.generateKeyPairSync('x25519'),
  ed448: nc.generateKeyPairSync('ed448'),
  dsa: nc.generateKeyPairSync('dsa', { modulusLength: 2048, divisorLength: 256 }),
  dh: nc.generateKeyPairSync('dh', { group: 'modp14' }),
};

for (const [name, kp] of Object.entries(kinds)) t('keys ' + name, () => {
  const privPem = kp.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const pubPem = kp.publicKey.export({ format: 'pem', type: 'spki' });
  const h = privHandle(privPem);
  const p = pubHandle(pubPem);
  pass(`${name} type`, h.getAsymmetricKeyType() === kp.privateKey.asymmetricKeyType, h.getAsymmetricKeyType());
  eqb(`${name} pkcs8 der`, h.export(DER, PKCS8), kp.privateKey.export({ format: 'der', type: 'pkcs8' }));
  pass(`${name} spki pem`, p.export(PEM, SPKI) === pubPem);
  // the public half of a private key, as createPublicKey(privateKey)
  const pp = new b.KeyObjectHandle(); pp.init(PUB, Buffer.from(privPem), PEM, undefined, undefined);
  pass(`${name} public from private`, pp.export(PEM, SPKI) === pubPem);
  pass(`${name} equals`, pp.equals(p) === true);
  if (['rsa', 'rsa-pss', 'ec', 'dsa'].includes(name)) eqj(`${name} keyDetail`, sortKeys(normDetail(h.keyDetail({}))), sortKeys(normDetail(kp.privateKey.asymmetricKeyDetails)));
  if (['rsa', 'ec', 'ed25519', 'x25519', 'ed448'].includes(name)) {
    eqj(`${name} jwk priv`, sortKeys(h.exportJwk({}, false)), sortKeys(kp.privateKey.export({ format: 'jwk' })));
    eqj(`${name} jwk pub`, sortKeys(p.exportJwk({}, false)), sortKeys(kp.publicKey.export({ format: 'jwk' })));
  }
  // encrypted PKCS#8 round trip: mine encrypts, node decrypts; node encrypts, mine decrypts
  const enc = h.export(PEM, PKCS8, 'aes-256-cbc', Buffer.from('s3cret'));
  const back = nc.createPrivateKey({ key: enc, passphrase: 's3cret' });
  pass(`${name} encrypted pkcs8 (node reads mine)`, back.export({ format: 'pem', type: 'pkcs8' }) === privPem);
  const nodeEnc = kp.privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-128-cbc', passphrase: 'pw2' });
  pass(`${name} encrypted pkcs8 (mine reads node)`, privHandle(nodeEnc, Buffer.from('pw2')).export(PEM, PKCS8) === privPem);
  try { privHandle(nodeEnc); pass(`${name} missing passphrase`, false); } catch (e) { pass(`${name} missing passphrase (PEM: node 22 + OpenSSL 3 says interrupted or cancelled)`, /interrupted or cancelled/.test(e.message), e.message); }
  const nodeDer = kp.privateKey.export({ format: 'der', type: 'pkcs8', cipher: 'aes-128-cbc', passphrase: 'pw2' });
  try { privHandle(nodeDer, undefined, b.kKeyFormatDER); pass(`${name} missing passphrase DER`, false); } catch (e) { pass(`${name} missing passphrase DER`, e.code === 'ERR_MISSING_PASSPHRASE', e.code + ' ' + e.message); }
});
function normDetail(d) { const o = { ...d }; if (o.publicExponent !== undefined) o.publicExponent = typeof o.publicExponent === 'bigint' ? o.publicExponent.toString() : BigInt('0x' + Buffer.from(o.publicExponent).toString('hex')).toString(); return o; }

t('pkcs1 + sec1', () => {
  const r = privHandle(kinds.rsa.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  pass('pkcs1 private pem', r.export(PEM, PKCS1) === kinds.rsa.privateKey.export({ format: 'pem', type: 'pkcs1' }));
  const pub = pubHandle(kinds.rsa.publicKey.export({ format: 'pem', type: 'spki' }));
  eqb('pkcs1 public der', pub.export(DER, PKCS1), kinds.rsa.publicKey.export({ format: 'der', type: 'pkcs1' }));
  const der = new b.KeyObjectHandle(); der.init(PUB, kinds.rsa.publicKey.export({ format: 'der', type: 'pkcs1' }), DER, PKCS1, undefined);
  pass('pkcs1 public der parse', der.equals(pub));
  const e = privHandle(kinds.ec.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  pass('sec1 pem', e.export(PEM, SEC1) === kinds.ec.privateKey.export({ format: 'pem', type: 'sec1' }));
  const rp = new b.KeyObjectHandle(); rp.init(PRIV, kinds.rsa.privateKey.export({ format: 'der', type: 'pkcs1' }), DER, PKCS1, undefined);
  pass('pkcs1 private der parse', rp.equals(r));
});

t('jwk import', () => {
  for (const name of ['rsa', 'ec']) {
    const jwk = kinds[name].privateKey.export({ format: 'jwk' });
    const h = new b.KeyObjectHandle();
    const type = h.initJwk(jwk, name === 'ec' ? 'P-256' : undefined);
    pass(`${name} initJwk type`, type === PRIV);
    pass(`${name} initJwk pkcs8`, h.export(PEM, PKCS8) === kinds[name].privateKey.export({ format: 'pem', type: 'pkcs8' }));
  }
  const ed = kinds.ed25519.publicKey.export({ format: 'jwk' });
  const h = new b.KeyObjectHandle();
  pass('initEDRaw', h.initEDRaw('Ed25519', Buffer.from(ed.x, 'base64url'), PUB) === true && h.export(PEM, SPKI) === kinds.ed25519.publicKey.export({ format: 'pem', type: 'spki' }));
  const ecpt = kinds.ec.publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
  const h2 = new b.KeyObjectHandle();
  pass('initECRaw', h2.initECRaw('prime256v1', ecpt) === true && h2.export(PEM, SPKI) === kinds.ec.publicKey.export({ format: 'pem', type: 'spki' }));
});

t('keygen jobs', () => {
  const enc = [PEM, SPKI, PEM, PKCS8, undefined, undefined];
  const cases = [
    ['rsa', new b.RsaKeyPairGenJob(SYNC, b.kKeyVariantRSA_SSA_PKCS1_v1_5, 1024, 65537, ...enc)],
    ['rsa-pss', new b.RsaKeyPairGenJob(SYNC, b.kKeyVariantRSA_PSS, 1024, 3, 'sha256', undefined, 16, ...enc)],
    ['dsa', new b.DsaKeyPairGenJob(SYNC, 1024, 160, ...enc)],
    ['ec', new b.EcKeyPairGenJob(SYNC, 'secp384r1', b.OPENSSL_EC_NAMED_CURVE, ...enc)],
    ['ed25519', new b.NidKeyPairGenJob(SYNC, b.EVP_PKEY_ED25519, ...enc)],
    ['x448', new b.NidKeyPairGenJob(SYNC, b.EVP_PKEY_X448, ...enc)],
    ['dh', new b.DhKeyPairGenJob(SYNC, 'modp5', ...enc)],
  ];
  for (const [name, job] of cases) {
    const [err, pair] = job.run();
    if (err) { pass('keygen ' + name, false, err.message); continue; }
    const priv = nc.createPrivateKey(pair[1]), pub = nc.createPublicKey(pair[0]);
    pass('keygen ' + name, priv.asymmetricKeyType === name && nc.createPublicKey(priv).export({ format: 'pem', type: 'spki' }) === pub.export({ format: 'pem', type: 'spki' }), priv.asymmetricKeyType);
  }
  const [e2, kh] = new b.NidKeyPairGenJob(SYNC, b.EVP_PKEY_ED25519, undefined, undefined, undefined, undefined, undefined, undefined).run();
  pass('keygen handles', !e2 && kh[0] instanceof b.KeyObjectHandle && kh[1].getAsymmetricKeyType() === 'ed25519');
  const [e3, jw] = new b.EcKeyPairGenJob(SYNC, 'P-256', 1, JWK, undefined, JWK, undefined, undefined, undefined).run();
  pass('keygen jwk', !e3 && jw[0].kty === 'EC' && typeof jw[1].d === 'string');
});

const msg = Buffer.from('walios signs this '.repeat(20));
t('Sign/Verify', () => {
  for (const [name, alg, opts] of [['rsa', 'sha256', {}], ['rsa', 'sha256', { padding: nc.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 }], ['ec', 'sha384', {}], ['ec', 'sha256', { dsaEncoding: 'ieee-p1363' }], ['dsa', 'sha256', {}], ['rsa-pss', 'sha256', {}]]) {
    const kp = kinds[name];
    const s = new b.Sign(); s.init(alg); s.update(msg);
    const pad = opts.padding, salt = opts.saltLength, enc = opts.dsaEncoding === 'ieee-p1363' ? 1 : 0;
    const sig = s.sign(Buffer.from(kp.privateKey.export({ format: 'pem', type: 'pkcs8' })), PEM, undefined, undefined, pad, salt, enc);
    pass(`sign ${name}/${alg}${enc ? '/p1363' : ''}${pad ? '/pss' : ''} (node verifies)`, nc.verify(alg, msg, { key: kp.publicKey, padding: pad, saltLength: salt, dsaEncoding: opts.dsaEncoding }, sig));
    const nsig = nc.sign(alg, msg, { key: kp.privateKey, padding: pad, saltLength: salt, dsaEncoding: opts.dsaEncoding });
    const v = new b.Verify(); v.init(alg); v.update(msg);
    pass(`verify ${name}/${alg} (node signed)`, v.verify(Buffer.from(kp.publicKey.export({ format: 'pem', type: 'spki' })), PEM, undefined, undefined, nsig, pad, salt, enc) === true);
  }
  const s = new b.Sign(); s.init('sha256');
  try { s.sign(privHandle(kinds.ed25519.privateKey.export({ format: 'pem', type: 'pkcs8' })), undefined, undefined, undefined, undefined, undefined, 0); pass('sign ed25519 unsupported', false); } catch (e) { pass('sign ed25519 unsupported', e.code === 'ERR_CRYPTO_UNSUPPORTED_OPERATION', e.code); }
});

t('SignJob', () => {
  for (const [name, alg, enc] of [['ed25519', undefined, 0], ['ed448', undefined, 0], ['ec', 'sha256', 1], ['rsa', 'sha512', 0]]) {
    const kp = kinds[name];
    const key = privHandle(kp.privateKey.export({ format: 'pem', type: 'pkcs8' }));
    const [err, sig] = new b.SignJob(SYNC, b.kSignJobModeSign, key, undefined, undefined, undefined, msg, alg, undefined, undefined, enc).run();
    if (err) { pass('SignJob ' + name, false, err.message); continue; }
    pass(`SignJob sign ${name} (node verifies)`, nc.verify(alg || null, msg, { key: kp.publicKey, dsaEncoding: enc ? 'ieee-p1363' : 'der' }, Buffer.from(sig)));
    const nsig = nc.sign(alg || null, msg, { key: kp.privateKey, dsaEncoding: enc ? 'ieee-p1363' : 'der' });
    const pub = pubHandle(kp.publicKey.export({ format: 'pem', type: 'spki' }));
    const [e2, ok2] = new b.SignJob(SYNC, b.kSignJobModeVerify, pub, undefined, undefined, undefined, msg, alg, undefined, undefined, enc, nsig).run();
    pass(`SignJob verify ${name}`, !e2 && ok2 === true, e2 && e2.message);
  }
});

t('RSA encryption', () => {
  const kp = kinds.rsa, label = Buffer.from('lbl');
  const privPem = Buffer.from(kp.privateKey.export({ format: 'pem', type: 'pkcs8' })), pubPem = Buffer.from(kp.publicKey.export({ format: 'pem', type: 'spki' }));
  const ct = b.publicEncrypt(pubPem, PEM, undefined, undefined, msg.subarray(0, 100), nc.constants.RSA_PKCS1_OAEP_PADDING, 'sha256', label);
  eqb('publicEncrypt OAEP (node decrypts)', nc.privateDecrypt({ key: kp.privateKey, oaepHash: 'sha256', oaepLabel: label }, ct), msg.subarray(0, 100));
  const nct = nc.publicEncrypt({ key: kp.publicKey, oaepHash: 'sha256', oaepLabel: label }, msg.subarray(0, 50));
  eqb('privateDecrypt OAEP', b.privateDecrypt(privPem, PEM, undefined, undefined, nct, nc.constants.RSA_PKCS1_OAEP_PADDING, 'sha256', label), msg.subarray(0, 50));
  const sig = b.privateEncrypt(privPem, PEM, undefined, undefined, msg.subarray(0, 40), nc.constants.RSA_PKCS1_PADDING);
  eqb('privateEncrypt (node publicDecrypts)', nc.publicDecrypt(kp.publicKey, sig), msg.subarray(0, 40));
  eqb('publicDecrypt', b.publicDecrypt(pubPem, PEM, undefined, undefined, nc.privateEncrypt(kp.privateKey, msg.subarray(0, 30)), nc.constants.RSA_PKCS1_PADDING), msg.subarray(0, 30));
  try { b.privateDecrypt(privPem, PEM, undefined, undefined, nct, nc.constants.RSA_PKCS1_PADDING); console.log('    (PKCS1 private decrypt allowed: implicit rejection available)'); ok++; }
  catch (e) { console.log('    PKCS1 private decrypt ->', e.code, e.message); ok++; }
});

t('ECDH', () => {
  const mine = new b.ECDH('prime256v1'); mine.generateKeys();
  const theirs = nc.createECDH('prime256v1'); theirs.generateKeys();
  eqb('ECDH secret', mine.computeSecret(theirs.getPublicKey()), theirs.computeSecret(mine.getPublicKey(4)));
  const c = mine.getPublicKey(2);
  eqb('ECDH compressed', c, nc.ECDH.convertKey(mine.getPublicKey(4), 'prime256v1', 'hex', 'buffer', 'compressed'));
  eqb('ECDHConvertKey', b.ECDHConvertKey(c, 'prime256v1', 4), mine.getPublicKey(4));
  const other = new b.ECDH('prime256v1'); other.setPrivateKey(theirs.getPrivateKey());
  eqb('ECDH setPrivateKey derives public', other.getPublicKey(4), theirs.getPublicKey());
  pass('ECDH bad point', mine.computeSecret(Buffer.from([4, 1, 2, 3])) === 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY');
  const a = privHandle(kinds.ec.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const other2 = nc.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const bp = pubHandle(other2.publicKey.export({ format: 'pem', type: 'spki' }));
  const [e, bits] = new b.ECDHBitsJob(SYNC, bp, a).run();
  eqb('ECDHBitsJob', new Uint8Array(bits || []), nc.diffieHellman({ privateKey: kinds.ec.privateKey, publicKey: other2.publicKey }));
  const x = privHandle(kinds.x25519.privateKey.export({ format: 'pem', type: 'pkcs8' })), x2 = nc.generateKeyPairSync('x25519');
  eqb('statelessDH x25519', b.statelessDH(x, pubHandle(x2.publicKey.export({ format: 'pem', type: 'spki' }))), nc.diffieHellman({ privateKey: kinds.x25519.privateKey, publicKey: x2.publicKey }));
});

t('DiffieHellman', () => {
  const g = new b.DiffieHellmanGroup('modp14'); const pk = g.generateKeys();
  const n = nc.getDiffieHellman('modp14'); n.generateKeys();
  eqb('DH group secret', g.computeSecret(n.getPublicKey()), n.computeSecret(pk));
  pass('DH verifyError', g.verifyError === n.verifyError, g.verifyError + ' vs ' + n.verifyError);
  const d = new b.DiffieHellman(n.getPrime(), n.getGenerator());
  d.generateKeys();
  eqb('DH from prime', d.computeSecret(n.getPublicKey()), n.computeSecret(d.getPublicKey()));
  try { new b.DiffieHellman(1, 2); pass('DH bad prime length', false); } catch (e) { pass('DH bad prime length', /modulus too small|Invalid prime length/.test(e.message), e.message); }
  try { new b.DiffieHellmanGroup('modp99'); pass('DH unknown group', false); } catch (e) { pass('DH unknown group', e.code === 'ERR_CRYPTO_UNKNOWN_DH_GROUP', e.code); }
});

// webcrypto jobs: async, compared with node's subtle
const subtle = nc.webcrypto.subtle;
async function webcrypto() {
  const run = (job) => new Promise((res, rej) => { job.ondone = (e, r) => (e ? rej(e) : res(r)); job.run(); });
  const raw = nc.randomBytes(32), iv = nc.randomBytes(16), data = nc.randomBytes(100);
  const secret = new b.KeyObjectHandle(); secret.init(b.kKeyTypeSecret, raw);
  for (const [alg, variant, args, nodeAlg] of [
    ['AES-CTR', b.kKeyVariantAES_CTR_256, [iv, 64], { name: 'AES-CTR', counter: iv, length: 64 }],
    ['AES-CBC', b.kKeyVariantAES_CBC_256, [iv], { name: 'AES-CBC', iv }],
    ['AES-GCM', b.kKeyVariantAES_GCM_256, [iv.subarray(0, 12), 16, Buffer.from('aad')], { name: 'AES-GCM', iv: iv.subarray(0, 12), additionalData: Buffer.from('aad') }],
  ]) {
    const key = await subtle.importKey('raw', raw, alg, false, ['encrypt', 'decrypt']);
    const want = Buffer.from(await subtle.encrypt(nodeAlg, key, data));
    const got = Buffer.from(await run(new b.AESCipherJob(b.kCryptoJobAsync, b.kWebCryptoCipherEncrypt, secret, data, variant, ...args)));
    eqb('AESCipherJob ' + alg, got, want);
    const dargs = alg === 'AES-GCM' ? [args[0], want.subarray(-16), args[2]] : args;
    const plain = Buffer.from(await run(new b.AESCipherJob(b.kCryptoJobAsync, b.kWebCryptoCipherDecrypt, secret, alg === 'AES-GCM' ? want.subarray(0, -16) : want, variant, ...dargs)));
    eqb('AESCipherJob ' + alg + ' decrypt', plain, data);
  }
  { // CTR counter wrap: a 4-bit counter at 0xe wraps after 2 blocks
    const civ = Buffer.alloc(16, 0); civ[15] = 0x0e;
    const key = await subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt']);
    const want = Buffer.from(await subtle.encrypt({ name: 'AES-CTR', counter: civ, length: 4 }, key, data.subarray(0, 64)));
    eqb('AESCipherJob CTR wrap', Buffer.from(await run(new b.AESCipherJob(b.kCryptoJobAsync, 0, secret, data.subarray(0, 64), b.kKeyVariantAES_CTR_256, civ, 4))), want);
  }
  { const kek = nc.randomBytes(16), kh = new b.KeyObjectHandle(); kh.init(b.kKeyTypeSecret, kek);
    const wrapKey = await subtle.importKey('raw', kek, 'AES-KW', false, ['wrapKey']);
    const inner = await subtle.importKey('raw', raw, 'AES-CBC', true, ['encrypt']);
    const want = Buffer.from(await subtle.wrapKey('raw', inner, wrapKey, 'AES-KW'));
    eqb('AESCipherJob KW', Buffer.from(await run(new b.AESCipherJob(b.kCryptoJobAsync, 0, kh, raw, b.kKeyVariantAES_KW_128))), want); }
  { const kp = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    const ct = await subtle.encrypt({ name: 'RSA-OAEP', label: Buffer.from('L') }, kp.publicKey, data.subarray(0, 60));
    const pkcs8 = Buffer.from(await subtle.exportKey('pkcs8', kp.privateKey));
    const h = new b.KeyObjectHandle(); h.init(PRIV, pkcs8, DER, PKCS8, undefined);
    eqb('RSACipherJob decrypt', Buffer.from(await run(new b.RSACipherJob(b.kCryptoJobAsync, 1, h, ct, b.kKeyVariantRSA_OAEP, 'sha256', Buffer.from('L')))), data.subarray(0, 60));
    const ex = Buffer.from(await run(new b.RSAKeyExportJob(b.kCryptoJobAsync, b.kWebCryptoKeyFormatPKCS8, h, b.kKeyVariantRSA_OAEP)));
    eqb('RSAKeyExportJob pkcs8', ex, pkcs8); }
  { const ecp = pubHandle(kinds.ec.publicKey.export({ format: 'pem', type: 'spki' }));
    eqb('ECKeyExportJob raw', Buffer.from(await run(new b.ECKeyExportJob(b.kCryptoJobAsync, b.kWebCryptoKeyFormatRaw, ecp))), kinds.ec.publicKey.export({ format: 'der', type: 'spki' }).subarray(-65));
    eqb('ECKeyExportJob spki', Buffer.from(await run(new b.ECKeyExportJob(b.kCryptoJobAsync, b.kWebCryptoKeyFormatSPKI, ecp))), kinds.ec.publicKey.export({ format: 'der', type: 'spki' }));
    const edp = pubHandle(kinds.ed25519.publicKey.export({ format: 'pem', type: 'spki' }));
    eqb('ECKeyExportJob raw ed25519', Buffer.from(await run(new b.ECKeyExportJob(b.kCryptoJobAsync, 0, edp))), Buffer.from(kinds.ed25519.publicKey.export({ format: 'jwk' }).x, 'base64url')); }
}

t('X509', () => {
  for (const name of ['rsaCert', 'ecCert']) {
    const mine = b.parseX509(Buffer.from(fx[name])), node = new nc.X509Certificate(fx[name]);
    for (const k of ['subject', 'issuer', 'subjectAltName', 'infoAccess', 'validFrom', 'validTo', 'fingerprint', 'fingerprint256', 'fingerprint512', 'serialNumber'])
      pass(`${name} ${k}`, mine[k]() === node[k], JSON.stringify(mine[k]()) + ' vs ' + JSON.stringify(node[k]));
    eqj(`${name} keyUsage`, mine.keyUsage(), node.keyUsage);
    pass(`${name} validToDate`, mine.validToDate().getTime() === node.validToDate.getTime());
    pass(`${name} pem`, mine.pem() === node.toString());
    eqb(`${name} raw`, mine.raw(), node.raw);
    pass(`${name} ca`, mine.checkCA() === node.ca);
    pass(`${name} checkHost`, mine.checkHost('a.walios.test', 0) === node.checkHost('a.walios.test') && mine.checkHost('nope.example', 0) === undefined);
    pass(`${name} checkEmail`, mine.checkEmail('t@walios.test', 0) === node.checkEmail('t@walios.test'));
    pass(`${name} checkIP`, mine.checkIP('127.0.0.1', 0) === node.checkIP('127.0.0.1'));
    pass(`${name} checkIssued self`, mine.checkIssued(mine) === node.checkIssued(node));
    pass(`${name} verify self`, mine.verify(mine.publicKey()) === true);
    const key = privHandle(fx[name === 'rsaCert' ? 'rsaKey' : 'ecKey']);
    pass(`${name} checkPrivateKey`, mine.checkPrivateKey(key) === true);
    // node's toLegacyObject() post-processes infoAccess (lib/internal/crypto/x509.js); the binding hands over the string
    const lm = mine.toLegacy(), ln = node.toLegacyObject();
    delete ln.infoAccess; const lmInfo = lm.infoAccess; delete lm.infoAccess;
    pass(`${name} toLegacy.infoAccess string`, lmInfo === node.infoAccess, JSON.stringify(lmInfo));
    for (const k of Object.keys(ln)) {
      const a = lm[k], w = ln[k];
      const same = Buffer.isBuffer(w) ? Buffer.compare(a, w) === 0 : JSON.stringify(a) === JSON.stringify(w);
      pass(`${name} toLegacy.${k}`, same, JSON.stringify(a) + ' vs ' + JSON.stringify(w));
    }
    const defined = (o) => Object.keys(o).filter((k) => o[k] !== undefined).sort().join();
    pass(`${name} toLegacy keys`, defined(lm) === defined(ln), defined(lm) + ' vs ' + defined(ln));
  }
  try { b.parseX509(Buffer.from('not a cert')); pass('parseX509 bad', false); } catch (e) { pass('parseX509 bad', !!e.code, e.code + ' ' + e.message); }
});

t('SPKAC', () => {
  const s = Buffer.from(fx.spkac);
  pass('certVerifySpkac', b.certVerifySpkac(s) === nc.Certificate.verifySpkac(s));
  eqb('certExportChallenge', b.certExportChallenge(s), nc.Certificate.exportChallenge(s));
  eqb('certExportPublicKey', b.certExportPublicKey(s), nc.Certificate.exportPublicKey(s));
});

webcrypto().catch((e) => { bad++; console.log('BAD webcrypto threw ' + (e.code || '') + ' ' + e.message + '\n' + e.stack); })
  .finally(() => { console.log(bad ? `M2 FAIL ${ok} ok ${bad} bad` : `M2 PASS ${ok}`); process.exitCode = bad ? 1 : 0; });

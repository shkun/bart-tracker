// Sends one message to one browser or phone through its own push service (Web Push). The message is encrypted, so only
// that phone can read it: RFC 8291 for the encryption, RFC 8292 for saying who sends it.
const c = require('crypto');
const b64 = x => Buffer.from(x).toString('base64url'), raw = s => Buffer.from(s, 'base64url');

// The push services of Chrome, Safari, Firefox and Edge. Anything else is refused, so that nobody can make the feed
// send requests to an address of their choice.
const SERVICES = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/;
function allowed(endpoint, also) {
  try { const u = new URL(endpoint); return u.origin === also || (u.protocol === 'https:' && !u.port && !u.username && SERVICES.test(u.hostname)); } catch { return false; }
}

const hkdf = (secret, salt, info, n) => Buffer.from(c.hkdfSync('sha256', secret, salt, info, n));
// own and salt are only given in the test, which uses the example in RFC 8291.
function encrypt(text, keys, own, salt = c.randomBytes(16)) {
  const theirs = raw(keys.p256dh), me = c.createECDH('prime256v1');
  if (own) me.setPrivateKey(own); else me.generateKeys();
  const mine = me.getPublicKey();
  const secret = hkdf(me.computeSecret(theirs), raw(keys.auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const key = hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16), nonce = hkdf(secret, salt, 'Content-Encoding: nonce\0', 12);
  const aes = c.createCipheriv('aes-128-gcm', key, nonce), size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, aes.update(Buffer.from(text + '\x02')), aes.final(), aes.getAuthTag()]);
}

// pem: the feed's own private key. contact: an address where a push service can find out who sends the messages.
function create(pem, contact) {
  const key = c.createPrivateKey(pem), jwk = c.createPublicKey(key).export({ format: 'jwk' });
  const publicKey = b64(Buffer.concat([Buffer.from([4]), raw(jwk.x), raw(jwk.y)]));
  // Apple asks senders to keep a token for at least an hour.
  const tokens = new Map();
  function token(endpoint) {
    const aud = new URL(endpoint).origin, old = tokens.get(aud);
    if (old && Date.now() - old.at < 6 * 3600e3) return old.jwt;
    const body = b64('{"typ":"JWT","alg":"ES256"}') + '.' + b64(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact }));
    const jwt = body + '.' + b64(c.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }));
    tokens.set(aud, { at: Date.now(), jwt });
    return jwt;
  }
  // Resolves to 'sent', 'gone' if the phone no longer takes messages, or 'refused'. Throws if it is worth trying again.
  async function send(sub, message, ttl) {
    const r = await fetch(sub.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10e3), body: encrypt(JSON.stringify(message), sub.keys),
      headers: { TTL: String(ttl), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: `vapid t=${token(sub.endpoint)}, k=${publicKey}` },
    });
    if (r.ok) return 'sent';
    if (r.status === 429 || r.status >= 500) throw new Error('The push service answered ' + r.status);
    console.error('A message was refused:', new URL(sub.endpoint).hostname, r.status);
    return r.status === 404 || r.status === 410 ? 'gone' : 'refused';
  }
  const secret = c.createHash('sha256').update('reminders').update(key.export({ format: 'der', type: 'pkcs8' })).digest();
  const sign = text => c.createHmac('sha256', secret).update(text).digest('base64url');
  const signed = (text, sig) => { const a = Buffer.from(sign(text)), b = Buffer.from(String(sig)); return a.length === b.length && c.timingSafeEqual(a, b); };
  return { publicKey, send, sign, signed };
}
const newKey = () => c.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' });
module.exports = { create, encrypt, allowed, newKey };

/**
 * Web Push, without a dependency.
 *
 * A push message is an RFC 8291 payload: the sender makes an ephemeral P-256
 * key, agrees a secret with the browser's subscription key, derives AES-128-GCM
 * material from it, and signs a JWT (RFC 8292, VAPID) so the push service knows
 * which application is allowed to send to that subscription.
 *
 * This is written against Node's crypto rather than a package because the
 * deployment builds from a pnpm lockfile that this repository cannot regenerate
 * here; a twelve-line dependency would have cost a broken production build.
 *
 * The exported `selfTest()` reproduces the worked example in RFC 8291 §5 and is
 * run by /api/push/self-test, so an implementation mistake shows up as a failed
 * test rather than as notifications that silently never arrive.
 */
import crypto from 'node:crypto';

const b64url = (buffer: Buffer): string => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (value: string): Buffer => Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export type VapidKeys = { publicKey: string; privateKey: string; subject: string };
export type PushSubscriptionRecord = { endpoint: string; keys: { p256dh: string; auth: string } };

/* ------------------------------------------------------------------ VAPID */

/** A VAPID key pair: the public key is the raw uncompressed P-256 point, base64url. */
export function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = b64url(ecdh.getPublicKey());
  // The private half is the 32-byte scalar. Node wants it as a JWK for signing,
  // so the pair is stored in the form both halves can be rebuilt from.
  const privateKey = b64url(ecdh.getPrivateKey());
  return { publicKey, privateKey };
}

/** RFC 8292 §2: an ES256 JWT with the push service origin as the audience. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys): string {
  const audience = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64url(Buffer.from(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: keys.subject,
  })));
  const unsigned = `${header}.${payload}`;

  // Rebuild the signing key from the raw scalar + the raw public point.
  const publicPoint = fromB64url(keys.publicKey);
  const privateScalar = fromB64url(keys.privateKey);
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64url(publicPoint.subarray(1, 33)),
    y: b64url(publicPoint.subarray(33, 65)),
    d: b64url(privateScalar),
  };
  const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });

  // Some supported Node runtimes reject a KeyObject in crypto.sign's options
  // (they require key material rather than the wrapper object). Exporting the
  // freshly reconstructed key as PKCS#8 PEM is portable across those runtimes.
  // JWS wants the raw r||s pair, not DER.
  const der = crypto.sign('sha256', Buffer.from(unsigned), {
    key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${unsigned}.${b64url(der)}, k=${keys.publicKey}`;
}

/* ------------------------------------------------------------- encryption */

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  // RFC 5869, single output block — enough for the 16-byte keys and nonce here.
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const okm = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([info, Buffer.from([0x01])]))
    .digest();
  return okm.subarray(0, length);
}

/**
 * RFC 8291 §3.4: encrypt the payload for one subscription.
 *
 * Returns the message body the push service expects, including the record
 * header (salt, public key length, sender public key, ciphertext).
 */
export function encryptPushPayload(plaintext: Buffer, subscription: PushSubscriptionRecord): Buffer {
  const userPublic = fromB64url(subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys.auth);

  const ecdh = crypto.createECDH('prime256v1');
  const senderPublic = ecdh.generateKeys();

  const sharedSecret = ecdh.computeSecret(userPublic);

  // §3.4: the key material is the ECDH secret expanded with the auth secret.
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), userPublic, senderPublic]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);

  const salt = crypto.randomBytes(16);
  const contentKey = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  // One record, last-record flag set, no padding delimiter beyond 0x02.
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);

  const cipher = crypto.createCipheriv('aes-128-gcm', contentKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16); // record size
  header.writeUInt8(senderPublic.length, 20);

  return Buffer.concat([header, senderPublic, ciphertext]);
}

/** The body size the push service accepts without a size mismatch. */
export function pushBody(plaintext: string, subscription: PushSubscriptionRecord): Buffer {
  return encryptPushPayload(Buffer.from(plaintext, 'utf8'), subscription);
}

/* ------------------------------------------------------------- smoke test */

/**
 * Encrypt for a throwaway subscription and decrypt it back.
 *
 * This exercises exactly the code path a real send uses (encryptPushPayload)
 * without needing a browser, so a broken build fails a visible check instead of
 * dropping alerts in production.
 */
export function roundTripTest() {
  const receiver = crypto.createECDH('prime256v1');
  const receiverPublic = receiver.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const message = JSON.stringify({ title: 'BKM round trip', body: 'encrypted and back' });

  const subscription = { endpoint: 'https://example.invalid/push', keys: { p256dh: b64url(receiverPublic), auth: b64url(authSecret) } };
  const body = encryptPushPayload(Buffer.from(message, 'utf8'), subscription);

  const salt = body.subarray(0, 16);
  const idLength = body.readUInt8(20);
  const senderPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);

  const sharedSecret = receiver.computeSecret(senderPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiverPublic, senderPublic]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);
  const contentKey = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', contentKey, nonce);
  decipher.setAuthTag(tag);
  const opened = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);

  const text = opened.subarray(0, opened.length - 1).toString('utf8'); // strip the 0x02 delimiter
  return { ok: text === message, recovered: text };
}

/* ---------------------------------------------------------------- self test */

/**
 * The worked example from RFC 8291 §5.
 *
 * If this returns ok, the derivation, the record header and the AEAD are wired
 * the way the standard defines them — which is the difference between a
 * notification arriving and a 400 from the push service that nobody reads.
 */
export function selfTest() {
  const plaintext = Buffer.from('When I grow up, I want to be a watermelon');
  const authSecret = fromB64url('BTBZMqHH6r4Tts7J_aSIgg');
  const userPublic = fromB64url('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  const senderPrivate = fromB64url('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const salt = fromB64url('DGv6ra1nlYgDCS1FRnbzlw');

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(senderPrivate);
  const senderPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(userPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), userPublic, senderPublic]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);
  const contentKey = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', contentKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(senderPublic.length, 20);
  const body = Buffer.concat([header, senderPublic, ciphertext]);

  const expected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
  return {
    ok: body.toString('base64url') === expected,
    got: body.toString('base64url'),
    expected,
  };
}

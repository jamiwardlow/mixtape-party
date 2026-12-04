import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

// ponytail: the key is derived from the session secret, so rotating that secret makes every sealed
// value unreadable (open() returns null). For a stored YouTube link that just means "link again".
// Add a dedicated key only if secrets need to rotate independently.
const keyFor = (secret: string) => Buffer.from(hkdfSync('sha256', secret, '', 'mixtape-secret-box', 32));

/** AES-256-GCM, packed as iv.tag.ciphertext (base64url). */
export function seal(plain: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

/** The original string, or null if it was sealed with another secret or has been tampered with. */
export function open(sealed: string, secret: string): string | null {
  try {
    const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

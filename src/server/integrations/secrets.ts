import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { HttpError } from '../ledger.js';

export function encryptionReady(key = process.env.INTEGRATIONS_ENCRYPTION_KEY) {
  return (
    !!key &&
    /^[A-Za-z0-9+/]{43}=$/.test(key) &&
    Buffer.from(key, 'base64').length === 32
  );
}
function keyBytes(key?: string) {
  if (!encryptionReady(key))
    throw new HttpError(
      503,
      'Account connections are not configured by the server administrator',
    );
  return Buffer.from(key!, 'base64');
}
export function seal(
  value: unknown,
  context: string,
  key = process.env.INTEGRATIONS_ENCRYPTION_KEY,
) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  cipher.setAAD(Buffer.from(context));
  return [
    'v1',
    iv.toString('base64'),
    Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]).toString('base64'),
    cipher.getAuthTag().toString('base64'),
  ].join('.');
}
export function unseal<T>(
  value: string,
  context: string,
  key = process.env.INTEGRATIONS_ENCRYPTION_KEY,
): T {
  const [version, iv, content, tag] = value.split('.');
  if (version !== 'v1' || !iv || !content || !tag)
    throw new Error('Invalid encrypted connection');
  const cipher = createDecipheriv(
    'aes-256-gcm',
    keyBytes(key),
    Buffer.from(iv, 'base64'),
  );
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(
    Buffer.concat([
      cipher.update(Buffer.from(content, 'base64')),
      cipher.final(),
    ]).toString('utf8'),
  );
}

export const MEDIA_LOGGER_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.apiKey',
  'req.body.apiSecret',
  'req.body.newApiKey',
  'req.body.newApiSecret',
  'req.body.masterKey',
  'req.body.password',
  '*.apiKey',
  '*.api_key',
  '*.apiSecret',
  '*.api_secret',
  '*.encryptedApiKey',
  '*.encrypted_api_key',
  '*.encryptedApiSecret',
  '*.encrypted_api_secret',
  '*.masterKey',
  '*.MEDIA_MASTER_KEY',
  '*.MEDIA_MASTER_KEY_PREVIOUS',
];

const SENSITIVE_KEY_PATTERN =
  /^(?:api_?key|api_?secret|new_?api_?key|new_?api_?secret|encrypted_?api_?key|encrypted_?api_?secret|master_?key|media_?master_?key|password|secret|authorization|cloudinary_?url)$/i;

/**
 * Scrubs inline secret patterns (Cloudinary URLs, HTTP Basic tokens, key=secret params) from strings.
 */
export function redactStringSecrets(input: string): string {
  if (typeof input !== 'string' || !input) return input;
  return input
    .replace(/cloudinary:\/\/[^:\s/@]+:[^@\s/]+@/gi, 'cloudinary://[REDACTED]:[REDACTED]@')
    .replace(/\bBasic\s+[A-Za-z0-9+/=_-]{8,}(?=\s|$|["',;])/gi, 'Basic [REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._+/=-]{12,}(?=\s|$|["',;])/gi, 'Bearer [REDACTED]')
    .replace(
      /(["']?(?:api_?secret|api_?key|encrypted_?api_?secret|encrypted_?api_?key|master_?key)["']?\s*[:=]\s*["']?)[^"',\s&}]+/gi,
      '$1[REDACTED]'
    );
}

/**
 * Deeply clones JSON-safe structures while replacing secret fields and scrubbing inline tokens.
 */
export function redactSensitiveData<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return redactStringSecrets(value) as unknown as T;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value;
  }

  if (seen.has(value as unknown as object)) {
    return '[Circular]' as unknown as T;
  }
  seen.add(value as unknown as object);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactStringSecrets(value.message),
      ...(typeof (value as any).code === 'string' ? { code: (value as any).code } : {}),
    } as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitiveData(v, seen);
    }
  }
  return out as T;
}

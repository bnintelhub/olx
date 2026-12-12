import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const VERSION_PATTERN = /^[a-zA-Z0-9_-]{1,20}$/;

export interface MasterKeyEntry {
  version: string;
  key: Buffer;
}

export interface EncryptedPayload {
  ciphertext: string;
  keyVersion: string;
}

export interface DecryptedPayload {
  plaintext: string;
  keyVersion: string;
}

export class EncryptionKeyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EncryptionKeyError';
    this.code = code;
  }
}

function decode32ByteKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  // Try standard base64 or base64url encoding resolving cleanly to 32 bytes (AES-256)
  const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalizedB64.padEnd(Math.ceil(normalizedB64.length / 4) * 4, '=');
  const decoded = Buffer.from(padded, 'base64');
  if (decoded.length === 32) {
    return decoded;
  }

  throw new EncryptionKeyError(
    'MEDIA_MASTER_KEY_INVALID',
    'MEDIA_MASTER_KEY entries must encode exactly 32 bytes (64 hex chars or 32-byte base64).'
  );
}

function parseVersionedKeySpec(spec: string, defaultVersion = 'v1'): MasterKeyEntry {
  const trimmed = spec.trim();
  const colonIdx = trimmed.indexOf(':');

  if (colonIdx > 0) {
    const version = trimmed.slice(0, colonIdx).trim();
    const secret = trimmed.slice(colonIdx + 1).trim();
    if (!VERSION_PATTERN.test(version)) {
      throw new EncryptionKeyError(
        'MEDIA_MASTER_KEY_INVALID_VERSION',
        `Invalid key version prefix "${version}". Use alphanumeric identifiers like "v1" or "v2".`
      );
    }
    return { version, key: decode32ByteKey(secret) };
  }

  return { version: defaultVersion, key: decode32ByteKey(trimmed) };
}

export class EncryptionService {
  private readonly primaryKeyOverride?: string;
  private readonly previousKeysOverride?: string;

  constructor(options?: { masterKey?: string; previousMasterKeys?: string }) {
    this.primaryKeyOverride = options?.masterKey;
    this.previousKeysOverride = options?.previousMasterKeys;
  }

  private resolveKeyRing(): { primary: MasterKeyEntry; ring: Map<string, Buffer> } {
    const rawPrimary = (this.primaryKeyOverride ?? process.env.MEDIA_MASTER_KEY ?? '').trim();
    if (!rawPrimary) {
      throw new EncryptionKeyError(
        'MEDIA_MASTER_KEY_MISSING',
        'MEDIA_MASTER_KEY environment variable is required to encrypt or decrypt credentials.'
      );
    }

    const primary = parseVersionedKeySpec(rawPrimary, 'v1');
    const ring = new Map<string, Buffer>([[primary.version, primary.key]]);

    const rawPrevious = (this.previousKeysOverride ?? process.env.MEDIA_MASTER_KEY_PREVIOUS ?? '').trim();
    if (rawPrevious) {
      for (const item of rawPrevious.split(',')) {
        const cleaned = item.trim();
        if (!cleaned) continue;
        const entry = parseVersionedKeySpec(cleaned, 'v0');
        if (!ring.has(entry.version)) {
          ring.set(entry.version, entry.key);
        }
      }
    }

    return { primary, ring };
  }

  getActiveKeyVersion(): string {
    return this.resolveKeyRing().primary.version;
  }

  encrypt(plaintext: string, aadContext = 'media_settings'): EncryptedPayload {
    if (typeof plaintext !== 'string' || plaintext.length === 0) {
      throw new EncryptionKeyError('EMPTY_PLAINTEXT', 'Cannot encrypt empty secret value.');
    }

    const { primary } = this.resolveKeyRing();
    const iv = crypto.randomBytes(IV_LENGTH_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, primary.key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    cipher.setAAD(Buffer.from(`${primary.version}:${aadContext}`, 'utf8'));

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const ciphertext = [
      primary.version,
      iv.toString('base64url'),
      authTag.toString('base64url'),
      encrypted.toString('base64url'),
    ].join(':');

    return { ciphertext, keyVersion: primary.version };
  }

  decryptWithVersion(ciphertext: string, aadContext = 'media_settings'): DecryptedPayload {
    if (typeof ciphertext !== 'string' || !ciphertext) {
      throw new EncryptionKeyError('INVALID_CIPHERTEXT', 'Encrypted value is missing or malformed.');
    }

    const parts = ciphertext.split(':');
    if (parts.length !== 4) {
      throw new EncryptionKeyError('INVALID_CIPHERTEXT', 'Encrypted value must have 4 versioned segments.');
    }

    const [version, ivB64, tagB64, dataB64] = parts;
    if (!VERSION_PATTERN.test(version)) {
      throw new EncryptionKeyError('INVALID_KEY_VERSION', 'Encrypted value has an invalid key version.');
    }

    const { ring } = this.resolveKeyRing();
    const key = ring.get(version);
    if (!key) {
      throw new EncryptionKeyError(
        'UNKNOWN_KEY_VERSION',
        `Master key version "${version}" is not available in MEDIA_MASTER_KEY or MEDIA_MASTER_KEY_PREVIOUS.`
      );
    }

    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encrypted = Buffer.from(dataB64, 'base64url');

    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new EncryptionKeyError('INVALID_CIPHERTEXT', 'Ciphertext IV or authentication tag length is invalid.');
    }

    try {
      const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
        authTagLength: AUTH_TAG_LENGTH_BYTES,
      });
      decipher.setAuthTag(authTag);
      decipher.setAAD(Buffer.from(`${version}:${aadContext}`, 'utf8'));

      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      return { plaintext: decrypted, keyVersion: version };
    } catch {
      throw new EncryptionKeyError(
        'DECRYPTION_FAILED',
        'Decryption failed: authentication tag mismatch or tampered ciphertext.'
      );
    }
  }

  decrypt(ciphertext: string, aadContext = 'media_settings'): string {
    return this.decryptWithVersion(ciphertext, aadContext).plaintext;
  }

  static parseKeyVersion(ciphertext?: string | null): string | null {
    if (!ciphertext || typeof ciphertext !== 'string') return null;
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || !VERSION_PATTERN.test(parts[0])) return null;
    return parts[0];
  }

  static maskSecret(secret?: string | null): string {
    if (!secret || typeof secret !== 'string') return '';
    const trimmed = secret.trim();
    if (trimmed.length <= 4) return '••••';
    return `••••${trimmed.slice(-4)}`;
  }
}

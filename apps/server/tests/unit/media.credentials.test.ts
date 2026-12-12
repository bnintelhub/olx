import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import { FastifyInstance } from 'fastify';
import {
  EncryptionKeyError,
  EncryptionService,
  redactSensitiveData,
  redactStringSecrets,
} from '@olx/shared';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import * as redisConfig from '../../src/config/redis';
import { MediaSettingsService } from '../../src/modules/media/media-settings.service';
import { MediaCredentialsService } from '../../src/modules/media/media-credentials.service';

const KEY_V1 = `v1:${crypto.createHash('sha256').update('master-secret-v1-test').digest('hex')}`;
const KEY_V2 = `v2:${crypto.createHash('sha256').update('master-secret-v2-test').digest('hex')}`;

describe('Step 3: EncryptionService (AES-256-GCM) & Key Rotation', () => {
  it('performs encrypt/decrypt roundtrip with key-version prefix and fails when master key is missing', () => {
    const svc = new EncryptionService({ masterKey: KEY_V1 });
    const secret = 'cldnry_super_secret_value_9876';

    const { ciphertext, keyVersion } = svc.encrypt(secret, 'media_settings:default:api_secret');
    expect(keyVersion).toBe('v1');
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(ciphertext).not.toContain(secret);

    const decrypted = svc.decrypt(ciphertext, 'media_settings:default:api_secret');
    expect(decrypted).toBe(secret);
    expect(EncryptionService.maskSecret(secret)).toBe('••••9876');

    const unconfigured = new EncryptionService({ masterKey: '' });
    expect(() => unconfigured.encrypt(secret)).toThrowError(EncryptionKeyError);
  });

  it('detects tampering on ciphertext, IV, authTag, or AAD context swap', () => {
    const svc = new EncryptionService({ masterKey: KEY_V1 });
    const { ciphertext } = svc.encrypt('top_secret_api_key_5544', 'media_settings:default:api_key');

    const parts = ciphertext.split(':');
    expect(parts).toHaveLength(4);

    // Tamper ciphertext segment
    const flippedCipher = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA`;
    expect(() => svc.decrypt(flippedCipher, 'media_settings:default:api_key')).toThrowError(
      /tampered ciphertext|authentication tag mismatch/i
    );

    // Tamper auth tag segment
    const flippedTag = `${parts[0]}:${parts[1]}:${parts[2].slice(0, -2)}BB:${parts[3]}`;
    expect(() => svc.decrypt(flippedTag, 'media_settings:default:api_key')).toThrowError(
      /tampered ciphertext|authentication tag mismatch/i
    );

    // Cross-column AAD swap must fail authentication
    expect(() => svc.decrypt(ciphertext, 'media_settings:default:api_secret')).toThrowError(
      /tampered ciphertext|authentication tag mismatch/i
    );
  });

  it('decrypts previous v1 ciphertexts using MEDIA_MASTER_KEY_PREVIOUS during rotation to v2', () => {
    const oldSvc = new EncryptionService({ masterKey: KEY_V1 });
    const v1Cipher = oldSvc.encrypt('api_secret_xyz_1234', 'media_settings:default:api_secret').ciphertext;

    const rotatedSvc = new EncryptionService({
      masterKey: KEY_V2,
      previousMasterKeys: KEY_V1,
    });

    expect(rotatedSvc.decrypt(v1Cipher, 'media_settings:default:api_secret')).toBe('api_secret_xyz_1234');

    const reencrypted = rotatedSvc.encrypt('api_secret_xyz_1234', 'media_settings:default:api_secret');
    expect(reencrypted.keyVersion).toBe('v2');
    expect(reencrypted.ciphertext.startsWith('v2:')).toBe(true);
    expect(rotatedSvc.decrypt(reencrypted.ciphertext, 'media_settings:default:api_secret')).toBe(
      'api_secret_xyz_1234'
    );
  });
});

describe('Step 3: Log Redaction Filter', () => {
  it('redacts secrets recursively in objects, headers, errors, and Cloudinary URLs', () => {
    const raw = {
      cloudName: 'demo-cloud',
      apiKey: '123456789012345',
      apiSecret: 'my_super_secret_9999',
      nested: {
        encryptedApiSecret: 'v1:iv:tag:cipher',
        authorization: 'Basic dXNlcjpzZWNyZXQ=',
      },
      err: new Error('Upload failed for cloudinary://key123:secret456@demo-cloud'),
    };

    const redacted = redactSensitiveData(raw);
    const serialized = JSON.stringify(redacted);

    expect(serialized).not.toContain('123456789012345');
    expect(serialized).not.toContain('my_super_secret_9999');
    expect(serialized).not.toContain('v1:iv:tag:cipher');
    expect(serialized).not.toContain('dXNlcjpzZWNyZXQ=');
    expect(serialized).not.toContain('secret456');
    expect(redacted.cloudName).toBe('demo-cloud');
    expect(redactStringSecrets('Authorization: Basic AbCdEfGhIjKlMnOp==')).toBe(
      'Authorization: Basic [REDACTED]'
    );
  });
});

describe('Step 3: Admin Credentials HTTP API (Never Returns Secrets, RBAC Enforced)', () => {
  let app: FastifyInstance;
  let storedRow: any;
  let originalMasterKey: string | undefined;
  let originalPreviousKeys: string | undefined;
  let adminToken: string;
  let moderatorToken: string;

  beforeAll(async () => {
    originalMasterKey = process.env.MEDIA_MASTER_KEY;
    originalPreviousKeys = process.env.MEDIA_MASTER_KEY_PREVIOUS;
    app = await buildApp();
    await app.ready();

    adminToken = app.jwt.sign({ userId: 'usr_super_admin', role: 'SUPER_ADMIN' });
    moderatorToken = app.jwt.sign({ userId: 'usr_mod', role: 'MODERATOR' });
  });

  afterAll(async () => {
    await app.close();
    if (originalMasterKey === undefined) delete process.env.MEDIA_MASTER_KEY;
    else process.env.MEDIA_MASTER_KEY = originalMasterKey;

    if (originalPreviousKeys === undefined) delete process.env.MEDIA_MASTER_KEY_PREVIOUS;
    else process.env.MEDIA_MASTER_KEY_PREVIOUS = originalPreviousKeys;
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    MediaSettingsService.invalidateCache();
    process.env.MEDIA_MASTER_KEY = KEY_V1;
    delete process.env.MEDIA_MASTER_KEY_PREVIOUS;

    storedRow = {
      id: 'default',
      storageMode: 'disk',
      servingMode: 'disk',
      canaryPercent: 0,
      teamOnlyServing: false,
      autoThresholdsEnabled: false,
      diskWarnPercent: 80,
      diskOffloadNewPercent: 90,
      diskResumePercent: 70,
      diskEmergencyMigratePercent: 95,
      localDeleteGraceDays: 7,
      cloudName: null,
      encryptedApiKey: null,
      encryptedApiSecret: null,
      credentialKeyVersion: null,
      credentialsConfigured: false,
      lastConnectionTestAt: null,
      lastConnectionTestOk: null,
      optimizationFormat: 'auto',
      optimizationQuality: 80,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    vi.spyOn(redisConfig, 'getCoreState').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'getCache').mockResolvedValue(null);
    vi.spyOn(redisConfig, 'setCache').mockResolvedValue(undefined);

    vi.spyOn(prisma.user, 'findUnique').mockImplementation((async (args: any) => {
      if (args?.where?.id === 'usr_super_admin') {
        return {
          id: 'usr_super_admin',
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          phoneNumber: '+919999999999',
          email: 'admin@olx.local',
          capabilities: [],
          profile: null,
        } as any;
      }
      if (args?.where?.id === 'usr_mod') {
        return {
          id: 'usr_mod',
          role: 'MODERATOR',
          status: 'ACTIVE',
          phoneNumber: '+918888888888',
          email: 'mod@olx.local',
          capabilities: [],
          profile: null,
        } as any;
      }
      return null;
    }) as any);

    vi.spyOn(prisma.mediaSettings, 'findUnique').mockImplementation((async () => storedRow) as any);
    vi.spyOn(prisma.mediaSettings, 'upsert').mockImplementation((async (args: any) => {
      storedRow = { ...storedRow, ...(args?.update || args?.create), updatedAt: new Date() };
      return storedRow;
    }) as any);
    vi.spyOn(prisma.mediaSettings, 'update').mockImplementation((async (args: any) => {
      storedRow = { ...storedRow, ...(args?.data || {}), updatedAt: new Date() };
      return storedRow;
    }) as any);
  });

  it('rejects unauthenticated or non-admin requests to credentials endpoints', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/admin/media/credentials' });
    expect(unauth.statusCode).toBe(401);

    const mod = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${moderatorToken}` },
      payload: {
        cloudName: 'bharat-cloud',
        apiKey: '9988776655443322',
        apiSecret: 'secret_token_abcd1234',
      },
    });
    expect(mod.statusCode).toBe(403);
  });

  it('encrypts credentials on save, masks GET/PUT responses, rotates v1 -> v2, and never leaks secrets', async () => {
    const auditLogs: any[] = [];
    vi.spyOn(prisma.mediaAuditLog, 'create').mockImplementation((async (args: any) => {
      auditLogs.push(args.data);
      return args.data;
    }) as any);

    const apiKeyPlain = '9988776655443322';
    const apiSecretPlain = 'secret_token_abcd1234';

    // 1. Save credentials via PUT
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        cloudName: 'bharat-cloud',
        apiKey: apiKeyPlain,
        apiSecret: apiSecretPlain,
      },
    });

    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body).not.toContain(apiKeyPlain);
    expect(saveRes.body).not.toContain(apiSecretPlain);
    expect(saveRes.body).not.toContain('v1:');

    const savedJson = saveRes.json();
    expect(savedJson.data).toMatchObject({
      credentialsConfigured: true,
      cloudName: 'bharat-cloud',
      apiKeyMasked: '••••3322',
      apiSecretMasked: '••••1234',
      keyVersion: 'v1',
      needsKeyRotation: false,
    });
    expect(storedRow.encryptedApiKey).toMatch(/^v1:/);
    expect(storedRow.encryptedApiSecret).toMatch(/^v1:/);

    // 2. Fetch masked GET
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).not.toContain(apiKeyPlain);
    expect(getRes.body).not.toContain(apiSecretPlain);
    expect(getRes.json().data.apiSecretMasked).toBe('••••1234');

    // 3. Rotate master key from v1 -> v2 without losing credentials
    process.env.MEDIA_MASTER_KEY = KEY_V2;
    process.env.MEDIA_MASTER_KEY_PREVIOUS = KEY_V1;

    const beforeRotateCheck = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/media/credentials',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(beforeRotateCheck.json().data.needsKeyRotation).toBe(true);

    const rotateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/credentials/rotate',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });

    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.body).not.toContain(apiSecretPlain);
    expect(rotateRes.json().data).toMatchObject({
      credentialsConfigured: true,
      apiKeyMasked: '••••3322',
      apiSecretMasked: '••••1234',
      keyVersion: 'v2',
      needsKeyRotation: false,
    });
    expect(storedRow.encryptedApiSecret).toMatch(/^v2:/);

    // 4. Test connection (with mocked Cloudinary /ping response) & check zero secrets in audit logs
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '{"status":"ok"}',
    });
    const testResult = await MediaCredentialsService.testConnection(
      {},
      'usr_super_admin',
      '127.0.0.1',
      new EncryptionService(),
      mockFetch
    );
    expect(testResult.ok).toBe(true);
    expect(testResult.cloudName).toBe('bharat-cloud');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.cloudinary.com/v1_1/bharat-cloud/ping',
      expect.objectContaining({ method: 'GET' })
    );

    const auditSerialized = JSON.stringify(auditLogs);
    expect(auditSerialized).not.toContain(apiKeyPlain);
    expect(auditSerialized).not.toContain(apiSecretPlain);
    expect(auditLogs.map((l) => l.action)).toEqual([
      'MEDIA_CREDENTIALS_SAVED',
      'MEDIA_CREDENTIALS_ROTATED',
      'MEDIA_CREDENTIALS_TESTED',
    ]);
  });
});

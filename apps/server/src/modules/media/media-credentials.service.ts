import {
  EncryptionKeyError,
  EncryptionService,
  redactStringSecrets,
} from '@olx/shared';
import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { MediaSettingsService } from './media-settings.service';

const AAD_API_KEY = 'media_settings:default:api_key';
const AAD_API_SECRET = 'media_settings:default:api_secret';
const CONNECTION_TIMEOUT_MS = 8000;

export interface MaskedCloudinaryCredentials {
  credentialsConfigured: boolean;
  cloudName: string | null;
  apiKeyMasked: string | null;
  apiSecretMasked: string | null;
  keyVersion: string | null;
  activeMasterKeyVersion: string | null;
  needsKeyRotation: boolean;
  lastConnectionTestAt: string | null;
  lastConnectionTestOk: boolean | null;
}

export interface SaveCloudinaryCredentialsInput {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export interface RotateCloudinaryCredentialsInput {
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
}

export interface TestConnectionInput {
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  cloudName: string;
  testedAt: string;
  latencyMs: number;
  message: string;
}

export interface DecryptedCloudinaryCredentials {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

function getDefaultEncryptionService(): EncryptionService {
  return new EncryptionService();
}

function mapCryptoError(err: unknown): AppError {
  if (err instanceof EncryptionKeyError) {
    const statusCode = err.code === 'MEDIA_MASTER_KEY_MISSING' ? 503 : 400;
    return new AppError(statusCode, err.code, err.message);
  }
  const rawMessage = err instanceof Error ? err.message : 'Credential encryption failed';
  return new AppError(500, 'CREDENTIAL_CRYPTO_ERROR', redactStringSecrets(rawMessage));
}

export class MediaCredentialsService {
  static async getMaskedCredentials(
    encryptionService = getDefaultEncryptionService()
  ): Promise<MaskedCloudinaryCredentials> {
    const row = await prisma.mediaSettings.findUnique({
      where: { id: 'default' },
    });

    let activeMasterKeyVersion: string | null = null;
    try {
      activeMasterKeyVersion = encryptionService.getActiveKeyVersion();
    } catch {
      activeMasterKeyVersion = null;
    }

    if (
      !row ||
      !row.credentialsConfigured ||
      !row.cloudName ||
      !row.encryptedApiKey ||
      !row.encryptedApiSecret
    ) {
      return {
        credentialsConfigured: false,
        cloudName: row?.cloudName ?? null,
        apiKeyMasked: null,
        apiSecretMasked: null,
        keyVersion: null,
        activeMasterKeyVersion,
        needsKeyRotation: false,
        lastConnectionTestAt: row?.lastConnectionTestAt ? row.lastConnectionTestAt.toISOString() : null,
        lastConnectionTestOk: row?.lastConnectionTestOk ?? null,
      };
    }

    let apiKeyMasked = '••••';
    let apiSecretMasked = '••••';
    try {
      const apiKey = encryptionService.decrypt(row.encryptedApiKey, AAD_API_KEY);
      const apiSecret = encryptionService.decrypt(row.encryptedApiSecret, AAD_API_SECRET);
      apiKeyMasked = EncryptionService.maskSecret(apiKey);
      apiSecretMasked = EncryptionService.maskSecret(apiSecret);
    } catch {
      // Mask safely even when active MEDIA_MASTER_KEY cannot currently decrypt stored blob
      apiKeyMasked = '••••';
      apiSecretMasked = '••••';
    }

    const storedVersion =
      row.credentialKeyVersion || EncryptionService.parseKeyVersion(row.encryptedApiSecret);
    const needsKeyRotation = Boolean(
      activeMasterKeyVersion && storedVersion && storedVersion !== activeMasterKeyVersion
    );

    return {
      credentialsConfigured: true,
      cloudName: row.cloudName,
      apiKeyMasked,
      apiSecretMasked,
      keyVersion: storedVersion,
      activeMasterKeyVersion,
      needsKeyRotation,
      lastConnectionTestAt: row.lastConnectionTestAt ? row.lastConnectionTestAt.toISOString() : null,
      lastConnectionTestOk: row.lastConnectionTestOk ?? null,
    };
  }

  static async saveCredentials(
    input: SaveCloudinaryCredentialsInput,
    actorUserId?: string,
    ipAddress?: string,
    encryptionService = getDefaultEncryptionService()
  ): Promise<MaskedCloudinaryCredentials> {
    const cloudName = input.cloudName.trim();
    const apiKey = input.apiKey.trim();
    const apiSecret = input.apiSecret.trim();

    let encryptedKey: { ciphertext: string; keyVersion: string };
    let encryptedSecret: { ciphertext: string; keyVersion: string };

    try {
      encryptedKey = encryptionService.encrypt(apiKey, AAD_API_KEY);
      encryptedSecret = encryptionService.encrypt(apiSecret, AAD_API_SECRET);
    } catch (err) {
      throw mapCryptoError(err);
    }

    await prisma.mediaSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        cloudName,
        encryptedApiKey: encryptedKey.ciphertext,
        encryptedApiSecret: encryptedSecret.ciphertext,
        credentialKeyVersion: encryptedSecret.keyVersion,
        credentialsConfigured: true,
        lastConnectionTestAt: null,
        lastConnectionTestOk: null,
        updatedBy: actorUserId ?? null,
      },
      update: {
        cloudName,
        encryptedApiKey: encryptedKey.ciphertext,
        encryptedApiSecret: encryptedSecret.ciphertext,
        credentialKeyVersion: encryptedSecret.keyVersion,
        credentialsConfigured: true,
        lastConnectionTestAt: null,
        lastConnectionTestOk: null,
        updatedBy: actorUserId ?? null,
      },
    });

    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: 'MEDIA_CREDENTIALS_SAVED',
      targetType: 'MEDIA_CREDENTIALS',
      targetId: 'default',
      details: {
        cloudName,
        apiKeyMasked: EncryptionService.maskSecret(apiKey),
        keyVersion: encryptedSecret.keyVersion,
      },
      ipAddress,
    });

    MediaSettingsService.invalidateCache();
    return this.getMaskedCredentials(encryptionService);
  }

  static async rotateCredentials(
    input: RotateCloudinaryCredentialsInput,
    actorUserId?: string,
    ipAddress?: string,
    encryptionService = getDefaultEncryptionService()
  ): Promise<MaskedCloudinaryCredentials> {
    const row = await prisma.mediaSettings.findUnique({ where: { id: 'default' } });
    if (!row || !row.credentialsConfigured || !row.encryptedApiKey || !row.encryptedApiSecret || !row.cloudName) {
      throw new AppError(
        400,
        'CREDENTIALS_NOT_CONFIGURED',
        'Save Cloudinary credentials before rotating keys or secrets.'
      );
    }

    const previousVersion =
      row.credentialKeyVersion || EncryptionService.parseKeyVersion(row.encryptedApiSecret);

    let nextCloudName = row.cloudName;
    let plainKey: string;
    let plainSecret: string;

    try {
      if (input.apiKey && input.apiSecret) {
        nextCloudName = (input.cloudName || row.cloudName).trim();
        plainKey = input.apiKey.trim();
        plainSecret = input.apiSecret.trim();
      } else {
        // Re-encrypt existing credentials from previous key version using the new active master key
        plainKey = encryptionService.decrypt(row.encryptedApiKey, AAD_API_KEY);
        plainSecret = encryptionService.decrypt(row.encryptedApiSecret, AAD_API_SECRET);
        if (input.cloudName) {
          nextCloudName = input.cloudName.trim();
        }
      }

      const encryptedKey = encryptionService.encrypt(plainKey, AAD_API_KEY);
      const encryptedSecret = encryptionService.encrypt(plainSecret, AAD_API_SECRET);

      await prisma.mediaSettings.update({
        where: { id: 'default' },
        data: {
          cloudName: nextCloudName,
          encryptedApiKey: encryptedKey.ciphertext,
          encryptedApiSecret: encryptedSecret.ciphertext,
          credentialKeyVersion: encryptedSecret.keyVersion,
          updatedBy: actorUserId ?? null,
        },
      });

      await MediaSettingsService.recordAuditLog({
        actorUserId,
        action: 'MEDIA_CREDENTIALS_ROTATED',
        targetType: 'MEDIA_CREDENTIALS',
        targetId: 'default',
        details: {
          mode: input.apiKey && input.apiSecret ? 'new_api_credentials' : 'master_key_reencrypt',
          cloudName: nextCloudName,
          previousKeyVersion: previousVersion,
          newKeyVersion: encryptedSecret.keyVersion,
          apiKeyMasked: EncryptionService.maskSecret(plainKey),
        },
        ipAddress,
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw mapCryptoError(err);
    }

    MediaSettingsService.invalidateCache();
    return this.getMaskedCredentials(encryptionService);
  }

  static async testConnection(
    input: TestConnectionInput = {},
    actorUserId?: string,
    ipAddress?: string,
    encryptionService = getDefaultEncryptionService(),
    fetchImpl: FetchLike = fetch as unknown as FetchLike
  ): Promise<TestConnectionResult> {
    let cloudName: string;
    let apiKey: string;
    let apiSecret: string;
    let usingStoredCredentials = false;

    if (input.cloudName && input.apiKey && input.apiSecret) {
      cloudName = input.cloudName.trim();
      apiKey = input.apiKey.trim();
      apiSecret = input.apiSecret.trim();
    } else {
      usingStoredCredentials = true;
      const decrypted = await this.getDecryptedCredentialsForDriver(encryptionService);
      cloudName = input.cloudName?.trim() || decrypted.cloudName;
      apiKey = decrypted.apiKey;
      apiSecret = decrypted.apiSecret;
    }

    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/ping`;
    const authHeader = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`;
    const startedMs = Date.now();

    let ok = false;
    let status = 0;
    let message = '';

    try {
      const res = await fetchImpl(endpoint, {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      });
      status = res.status;
      ok = res.ok;
      message = ok
        ? `Connected to Cloudinary cloud "${cloudName}".`
        : status === 401 || status === 403
          ? 'Cloudinary authentication failed: invalid API key or secret.'
          : `Cloudinary responded with HTTP ${status}.`;
    } catch (err: any) {
      ok = false;
      message = redactStringSecrets(err?.message || 'Unable to reach Cloudinary API');
    }

    const latencyMs = Date.now() - startedMs;
    const testedAt = new Date();

    if (usingStoredCredentials) {
      await prisma.mediaSettings
        .update({
          where: { id: 'default' },
          data: {
            lastConnectionTestAt: testedAt,
            lastConnectionTestOk: ok,
          },
        })
        .catch(() => {});
      MediaSettingsService.invalidateCache();
    }

    await MediaSettingsService.recordAuditLog({
      actorUserId,
      action: 'MEDIA_CREDENTIALS_TESTED',
      targetType: 'MEDIA_CREDENTIALS',
      targetId: 'default',
      details: {
        cloudName,
        usingStoredCredentials,
        ok,
        status,
        latencyMs,
      },
      ipAddress,
    });

    return {
      ok,
      cloudName,
      testedAt: testedAt.toISOString(),
      latencyMs,
      message,
    };
  }

  /**
   * Internal-only lazy decryption for Step 4 CloudinaryDriver; never return its output over HTTP.
   */
  static async getDecryptedCredentialsForDriver(
    encryptionService = getDefaultEncryptionService()
  ): Promise<DecryptedCloudinaryCredentials> {
    const row = await prisma.mediaSettings.findUnique({ where: { id: 'default' } });
    if (!row || !row.credentialsConfigured || !row.cloudName || !row.encryptedApiKey || !row.encryptedApiSecret) {
      throw new AppError(
        400,
        'CLOUDINARY_NOT_CONFIGURED',
        'Cloudinary credentials are not configured.'
      );
    }

    try {
      const apiKey = encryptionService.decrypt(row.encryptedApiKey, AAD_API_KEY);
      const apiSecret = encryptionService.decrypt(row.encryptedApiSecret, AAD_API_SECRET);
      return {
        cloudName: row.cloudName,
        apiKey,
        apiSecret,
      };
    } catch (err) {
      throw mapCryptoError(err);
    }
  }
}

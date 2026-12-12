import {
  CloudinaryDriver,
  CloudinaryDeliveryType,
  DiskDriver,
  MediaPreset,
  MediaServingMode,
  MediaStorageMode,
  StorageDriver,
  StorageObjectStat,
  StoragePutOptions,
  StoragePutResult,
} from '@olx/shared';
import { AppError } from '../../../shared/errors/app-error';
import { MediaCredentialsService } from '../media-credentials.service';
import { MediaSettingsService, MediaSettingsSnapshot } from '../media-settings.service';

export type StorageBackendKey = 'disk' | 'cloudinary';

export interface StorageManagerOptions {
  diskDriver?: DiskDriver;
  cloudDriver?: StorageDriver | null;
  enableLazyCloudDriver?: boolean;
}

export class StorageManager {
  private readonly diskDriver: DiskDriver;
  private cloudDriver: StorageDriver | null;

  constructor(options: StorageManagerOptions = {}) {
    this.diskDriver = options.diskDriver ?? new DiskDriver();
    if (options.cloudDriver !== undefined) {
      this.cloudDriver = options.cloudDriver;
    } else if (options.enableLazyCloudDriver) {
      this.cloudDriver = new CloudinaryDriver({
        getConfig: () => MediaCredentialsService.getDecryptedCredentialsForDriver(),
      });
    } else {
      this.cloudDriver = null;
    }
  }

  setCloudDriver(driver: StorageDriver | null): void {
    this.cloudDriver = driver;
  }

  getDiskDriver(): DiskDriver {
    return this.diskDriver;
  }

  getDriver(target: StorageBackendKey): StorageDriver {
    if (target === 'disk') {
      return this.diskDriver;
    }
    if (!this.cloudDriver) {
      throw new AppError(
        503,
        'CLOUD_DRIVER_UNAVAILABLE',
        'Cloudinary storage driver is not initialized or credentials are not configured.'
      );
    }
    return this.cloudDriver;
  }

  async getOrCreateCloudDriver(): Promise<StorageDriver> {
    if (!this.cloudDriver) {
      const settings = await MediaSettingsService.getSettings();
      if (!settings.credentialsConfigured) {
        throw new AppError(
          503,
          'CLOUD_DRIVER_UNAVAILABLE',
          'Cloudinary storage driver is not initialized or credentials are not configured.'
        );
      }
      this.cloudDriver = new CloudinaryDriver({
        getConfig: () => MediaCredentialsService.getDecryptedCredentialsForDriver(),
        getSyncCloudName: () => settings.cloudName,
      });
    }
    return this.cloudDriver;
  }

  async getSettings(): Promise<MediaSettingsSnapshot> {
    return MediaSettingsService.getSettings();
  }

  async getStorageMode(): Promise<MediaStorageMode> {
    const settings = await MediaSettingsService.getSettings();
    if (settings.autoThresholdsEnabled && settings.hysteresisCloudActive && settings.cloudinaryHealthy) {
      return 'cloudinary';
    }
    return settings.storageMode;
  }

  async getServingMode(): Promise<MediaServingMode> {
    const settings = await MediaSettingsService.getSettings();
    if (!settings.cloudinaryHealthy) return 'disk';
    return settings.servingMode;
  }

  /**
   * Writes an asset to configured storage driver(s): disk only, cloudinary only, or both (mirrored).
   */
  async put(
    relativePath: string,
    data: Buffer | NodeJS.ReadableStream,
    options?: StoragePutOptions & {
      targetMode?: MediaStorageMode;
      overwrite?: boolean;
      invalidate?: boolean;
      deliveryType?: CloudinaryDeliveryType;
    }
  ): Promise<{ primary: StoragePutResult; mirror?: StoragePutResult; storedIn: MediaStorageMode }> {
    const mode = options?.targetMode ?? (await this.getStorageMode());

    if (mode === 'disk') {
      const primary = await this.diskDriver.put(relativePath, data, options);
      return { primary, storedIn: 'disk' };
    }

    if (mode === 'cloudinary') {
      const cloud = options?.targetMode === 'cloudinary' ? this.getDriver('cloudinary') : await this.getOrCreateCloudDriver();
      const primary = await (cloud as CloudinaryDriver).put(relativePath, data, options);
      return { primary, storedIn: 'cloudinary' };
    }

    // Both mode mirrors the exact same payload buffer to disk and Cloudinary
    const buffer = Buffer.isBuffer(data) ? data : await streamToBuffer(data);
    const primary = await this.diskDriver.put(relativePath, buffer, options);
    const cloud = await this.getOrCreateCloudDriver();
    const mirror = await (cloud as CloudinaryDriver).put(relativePath, buffer, options);
    return { primary, mirror, storedIn: 'both' };
  }

  async get(
    relativePath: string,
    preferredBackend: StorageBackendKey = 'disk'
  ): Promise<NodeJS.ReadableStream> {
    if (preferredBackend === 'cloudinary') {
      const cloud = await this.getOrCreateCloudDriver();
      return cloud.get(relativePath);
    }
    return this.diskDriver.get(relativePath);
  }

  async delete(
    relativePath: string,
    targetMode: MediaStorageMode = 'disk'
  ): Promise<void> {
    if (targetMode === 'disk' || targetMode === 'both') {
      await this.diskDriver.delete(relativePath);
    }
    if (targetMode === 'cloudinary' || targetMode === 'both') {
      if (this.cloudDriver) {
        await this.cloudDriver.delete(relativePath);
      } else {
        const settings = await MediaSettingsService.getSettings();
        if (settings.credentialsConfigured) {
          const cloud = await this.getOrCreateCloudDriver();
          await cloud.delete(relativePath);
        }
      }
    }
  }

  async move(
    fromPath: string,
    toPath: string,
    targetMode: MediaStorageMode = 'disk'
  ): Promise<void> {
    if (targetMode === 'disk' || targetMode === 'both') {
      await this.diskDriver.move(fromPath, toPath);
    }
    if (targetMode === 'cloudinary' || targetMode === 'both') {
      const cloud = this.cloudDriver || ((await MediaSettingsService.getSettings()).credentialsConfigured ? await this.getOrCreateCloudDriver() : null);
      if (cloud) {
        await cloud.move(fromPath, toPath);
      }
    }
  }

  async exists(
    relativePath: string,
    preferredBackend: StorageBackendKey = 'disk'
  ): Promise<boolean> {
    if (preferredBackend === 'cloudinary') {
      const cloud = await this.getOrCreateCloudDriver();
      return cloud.exists(relativePath);
    }
    return this.diskDriver.exists(relativePath);
  }

  async stat(
    relativePath: string,
    preferredBackend: StorageBackendKey = 'disk'
  ): Promise<StorageObjectStat | null> {
    if (preferredBackend === 'cloudinary') {
      const cloud = await this.getOrCreateCloudDriver();
      return cloud.stat(relativePath);
    }
    return this.diskDriver.stat(relativePath);
  }

  url(
    relativePath: string,
    options?: { preset?: MediaPreset; servingBackend?: StorageBackendKey }
  ): string {
    const backend = options?.servingBackend ?? 'disk';
    if (backend === 'cloudinary' && this.cloudDriver) {
      return this.cloudDriver.url(relativePath, options?.preset);
    }
    return this.diskDriver.url(relativePath, options?.preset);
  }
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

let singletonManager: StorageManager | null = null;

export function getStorageManager(): StorageManager {
  if (!singletonManager) {
    singletonManager = new StorageManager({ enableLazyCloudDriver: true });
  }
  return singletonManager;
}

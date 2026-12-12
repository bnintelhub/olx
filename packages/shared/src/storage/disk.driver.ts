import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { resolveMediaRoot } from './resolve-media-root';
import {
  MediaPreset,
  StorageDriver,
  StorageObjectStat,
  StoragePutOptions,
  StoragePutResult,
  normalizeRelativeMediaPath,
} from './storage.driver';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
};

function guessMimeType(filePath: string): string | undefined {
  return MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()];
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(
    fs.createReadStream(filePath),
    new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        callback();
      },
    })
  );
  return hash.digest('hex');
}

function isInsideDirectory(candidatePath: string, rootPath: string): boolean {
  const normalizedCandidate = path.resolve(candidatePath);
  const normalizedRoot = path.resolve(rootPath);
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(normalizedRoot + path.sep)
  );
}

export class DiskDriver implements StorageDriver {
  readonly name = 'disk' as const;
  private readonly rootDir: string;

  constructor(customRoot?: string) {
    this.rootDir = path.resolve(resolveMediaRoot(customRoot));
    if (!fs.existsSync(this.rootDir)) {
      fs.mkdirSync(this.rootDir, { recursive: true });
    }
  }

  getRootDir(): string {
    return this.rootDir;
  }

  /**
   * Resolves a relative path inside rootDir and guards against both lexical and symlink escapes.
   */
  private async resolveSafePath(relativePath: string): Promise<{ cleanPath: string; fullPath: string }> {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    const fullPath = path.resolve(this.rootDir, cleanPath);

    if (!isInsideDirectory(fullPath, this.rootDir)) {
      throw new Error(`Security Exception: Path escapes media root: "${relativePath}"`);
    }

    const realRoot = await fs.promises.realpath(this.rootDir).catch(() => this.rootDir);

    // If the target exists, verify its realpath does not resolve via symlink outside rootDir
    try {
      const realTarget = await fs.promises.realpath(fullPath);
      if (!isInsideDirectory(realTarget, realRoot)) {
        throw new Error(`Security Exception: Symlink escape blocked for "${relativePath}"`);
      }
      return { cleanPath, fullPath };
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }

    // For non-existent destination paths, validate the nearest existing ancestor directory
    let probe = path.dirname(fullPath);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realAncestor = await fs.promises.realpath(probe);
      if (!isInsideDirectory(realAncestor, realRoot)) {
        throw new Error(`Security Exception: Symlink ancestor escape blocked for "${relativePath}"`);
      }
    }

    return { cleanPath, fullPath };
  }

  async put(
    relativePath: string,
    data: Buffer | NodeJS.ReadableStream,
    options?: StoragePutOptions
  ): Promise<StoragePutResult> {
    const { cleanPath, fullPath } = await this.resolveSafePath(relativePath);
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });

    const tempPath = `${fullPath}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const hash = crypto.createHash('sha256');
    let size = 0;

    try {
      if (Buffer.isBuffer(data)) {
        hash.update(data);
        size = data.length;
        await fs.promises.writeFile(tempPath, data);
      } else {
        const hashingTap = new Transform({
          transform(chunk, _encoding, callback) {
            size += chunk.length;
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        await pipeline(data, hashingTap, fs.createWriteStream(tempPath));
      }

      try {
        await fs.promises.rename(tempPath, fullPath);
      } catch (err: any) {
        if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
          await fs.promises.copyFile(tempPath, fullPath);
        } else {
          throw err;
        }
      }
    } finally {
      await fs.promises.unlink(tempPath).catch(() => {});
    }

    return {
      path: cleanPath,
      size,
      checksum: hash.digest('hex'),
      contentType: options?.contentType || guessMimeType(fullPath),
    };
  }

  async get(relativePath: string): Promise<NodeJS.ReadableStream> {
    const { fullPath } = await this.resolveSafePath(relativePath);
    const info = await fs.promises.stat(fullPath).catch(() => null);
    if (!info || !info.isFile()) {
      throw new Error(`DiskDriver: File not found at "${relativePath}"`);
    }
    return fs.createReadStream(fullPath);
  }

  async delete(relativePath: string): Promise<void> {
    const { fullPath } = await this.resolveSafePath(relativePath);
    await fs.promises.unlink(fullPath).catch((err: any) => {
      if (err?.code !== 'ENOENT') throw err;
    });
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    const src = await this.resolveSafePath(fromPath);
    const dest = await this.resolveSafePath(toPath);
    await fs.promises.mkdir(path.dirname(dest.fullPath), { recursive: true });
    try {
      await fs.promises.rename(src.fullPath, dest.fullPath);
    } catch (err: any) {
      if (err?.code === 'EXDEV') {
        await fs.promises.copyFile(src.fullPath, dest.fullPath);
        await fs.promises.unlink(src.fullPath);
      } else {
        throw err;
      }
    }
  }

  async exists(relativePath: string): Promise<boolean> {
    const { fullPath } = await this.resolveSafePath(relativePath);
    const info = await fs.promises.stat(fullPath).catch(() => null);
    return Boolean(info?.isFile());
  }

  async stat(relativePath: string): Promise<StorageObjectStat | null> {
    const { cleanPath, fullPath } = await this.resolveSafePath(relativePath);
    const info = await fs.promises.stat(fullPath).catch((err: any) => {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
      throw err;
    });
    if (!info || !info.isFile()) return null;

    const checksum = await computeFileSha256(fullPath);
    return {
      path: cleanPath,
      size: info.size,
      mtime: info.mtime,
      checksum,
      contentType: guessMimeType(fullPath),
    };
  }

  url(relativePath: string, preset?: MediaPreset): string {
    const cleanPath = normalizeRelativeMediaPath(relativePath);
    if (!preset) {
      return `/media/${cleanPath}`;
    }

    const dir = path.posix.dirname(cleanPath);
    const presetFile = `${preset}.webp`;
    if (!dir || dir === '.') {
      return `/media/presets/${presetFile}`;
    }
    return `/media/${dir}/presets/${presetFile}`;
  }
}

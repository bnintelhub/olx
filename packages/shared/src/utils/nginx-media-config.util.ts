import fs from 'fs';
import path from 'path';
import { normalizeRelativeMediaPath, MediaServingMode } from '../storage/storage.driver';
import { isPrivateChatMediaPath } from '../storage/cloudinary.driver';

export interface OffloadedMapEntry {
  path: string;
  cloudVersion?: string | null;
}

export interface CanaryConfigParams {
  servingMode: MediaServingMode;
  canaryPercent: number;
  teamOnlyServing: boolean;
  proxyThroughWebsite?: boolean;
  cloudName?: string | null;
  cloudinaryHealthy?: boolean;
  teamIpAllowlist?: string[];
}

const VALID_CIDR_OR_IP = /^[0-9a-fA-F.:/]{3,45}$/;
const VALID_CLOUD_NAME = /^[a-zA-Z0-9_-]{2,120}$/;

/**
 * Formats /etc/nginx/media/offloaded.map entries mapping `/media/<path>` -> `/[v<ver>/]<path>`.
 * Never writes API keys or secrets.
 */
export function renderOffloadedMap(entries: OffloadedMapEntry[]): string {
  const lines = [
    '# Auto-generated verified-in-cloud paths map. Do not edit manually.',
    '# Key: request URI (/media/<relative-path>) -> Delivery suffix',
  ];

  const seen = new Set<string>();
  for (const item of entries) {
    let cleanPath: string;
    try {
      cleanPath = normalizeRelativeMediaPath(item.path);
    } catch {
      continue;
    }
    if (isPrivateChatMediaPath(cleanPath)) {
      continue;
    }
    const uri = `/media/${cleanPath}`;
    if (seen.has(uri)) continue;
    seen.add(uri);

    const ver = item.cloudVersion ? String(item.cloudVersion).replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const targetSuffix = ver ? `/v${ver.replace(/^v/, '')}/${cleanPath}` : `/${cleanPath}`;
    lines.push(`${uri} ${targetSuffix};`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Formats /etc/nginx/media/team-ips.conf using geo $remote_addr $media_is_team.
 */
export function renderTeamIpsConfig(allowlist: string[] = []): string {
  const validIps = allowlist
    .map((ip) => ip.trim())
    .filter((ip) => VALID_CIDR_OR_IP.test(ip));

  const lines = [
    '# Auto-generated internal/team IP allowlist for pre-canary Cloudinary verification.',
    'geo $remote_addr $media_is_team {',
    '    default 0;',
    ...validIps.map((cidr) => `    ${cidr} 1;`),
    '}',
  ];

  return `${lines.join('\n')}\n`;
}

/**
 * Formats /etc/nginx/media/canary.conf with sticky split_clients + safe public cloud base URL.
 * Kill switch or unhealthy Cloudinary rewrites bucket unconditionally to `* "disk";`.
 */
export function renderCanaryConfig(params: CanaryConfigParams): string {
  const healthy = params.cloudinaryHealthy !== false;
  const safeCloudName =
    params.cloudName && VALID_CLOUD_NAME.test(params.cloudName.trim()) ? params.cloudName.trim() : null;

  const cloudBase =
    healthy && safeCloudName && params.proxyThroughWebsite === false
      ? `https://res.cloudinary.com/${encodeURIComponent(safeCloudName)}/image/upload`
      : '';

  const pct = Math.max(0, Math.min(100, Math.round(params.canaryPercent || 0)));
  const allowCloudTraffic =
    params.proxyThroughWebsite === false &&
    Boolean(cloudBase) &&
    healthy &&
    (params.servingMode === 'cloudinary' || params.servingMode === 'auto');

  const lines: string[] = [
    '# Auto-generated canary config. Rewrite to `* "disk";` and signal reload for instant kill switch.',
    'split_clients "${remote_addr}${http_user_agent}" $media_bucket {',
  ];

  if (!allowCloudTraffic) {
    lines.push('    * "disk";');
  } else if (params.servingMode === 'cloudinary' && !params.teamOnlyServing && pct === 100) {
    lines.push('    * "cloud";');
  } else if (params.teamOnlyServing && pct === 0) {
    lines.push('    * "team";');
  } else if (pct >= 100) {
    lines.push('    * "cloud";');
  } else if (pct > 0) {
    lines.push(`    ${pct}% "cloud";`);
    lines.push(params.teamOnlyServing ? '    * "team";' : '    * "disk";');
  } else {
    lines.push(params.teamOnlyServing ? '    * "team";' : '    * "disk";');
  }

  lines.push('}');
  lines.push('');
  lines.push('map $host $media_cloud_base {');
  lines.push(`    default "${cloudBase}";`);
  lines.push('}');

  return `${lines.join('\n')}\n`;
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, content, 'utf8');
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch {
    await fs.promises.writeFile(filePath, content, 'utf8');
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

export async function writeNginxMediaConfigsAndSignal(params: {
  targetDir: string;
  canary: CanaryConfigParams;
  offloadedEntries?: OffloadedMapEntry[];
  writeOffloadedMap?: boolean;
}): Promise<{ filesWritten: string[]; signalPath: string }> {
  const filesWritten: string[] = [];
  const canaryPath = path.join(params.targetDir, 'canary.conf');
  const teamPath = path.join(params.targetDir, 'team-ips.conf');
  const mapPath = path.join(params.targetDir, 'offloaded.map');
  const signalPath = path.join(params.targetDir, 'reload.signal');

  await atomicWriteFile(canaryPath, renderCanaryConfig(params.canary));
  filesWritten.push(canaryPath);

  await atomicWriteFile(teamPath, renderTeamIpsConfig(params.canary.teamIpAllowlist || []));
  filesWritten.push(teamPath);

  if (params.writeOffloadedMap && params.offloadedEntries) {
    await atomicWriteFile(mapPath, renderOffloadedMap(params.offloadedEntries));
    filesWritten.push(mapPath);
  }

  // Signal the root-owned host watcher cleanly (app never runs nginx commands directly)
  await atomicWriteFile(signalPath, `${new Date().toISOString()}\n`);

  return { filesWritten, signalPath };
}

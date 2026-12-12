/**
 * External Cloudinary Delivery Health Probe & Auto-Rollback Script.
 *
 * WHY THIS EXISTS:
 * Once Nginx issues a 302 redirect for /media/<path> -> https://res.cloudinary.com/...,
 * browser connections bypass our server and talk directly to Cloudinary CDN edges.
 * Nginx access logs therefore CANNOT see downstream Cloudinary 4xx/5xx errors or high latency.
 * This probe checks sample offloaded URLs externally and trips the kill switch (`* "disk";`)
 * automatically if error rates or latency breach configured thresholds.
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

/**
 * @typedef {Object} ProbeSampleResult
 * @property {string} url
 * @property {boolean} ok
 * @property {number} status
 * @property {number} latencyMs
 * @property {string} [error]
 */

export async function probeCloudinarySamples(
  urls,
  options = {}
) {
  const fetchFn = options.fetchImpl ?? fetch;
  const maxLatencyMs = options.maxLatencyMs ?? 3000;
  const timeoutMs = options.timeoutMs ?? 5000;
  const results = [];

  for (const url of urls) {
    const start = Date.now();
    try {
      const res = await fetchFn(url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Date.now() - start;
      const ok = res.ok && latencyMs <= maxLatencyMs;
      results.push({
        url,
        ok,
        status: res.status,
        latencyMs,
        ...(ok ? {} : { error: !res.ok ? `HTTP ${res.status}` : `Latency ${latencyMs}ms > ${maxLatencyMs}ms` }),
      });
    } catch (err) {
      results.push({
        url,
        ok: false,
        status: 0,
        latencyMs: Date.now() - start,
        error: err?.message || 'Network timeout',
      });
    }
  }

  const failed = results.filter((r) => !r.ok);
  const failureRate = results.length > 0 ? failed.length / results.length : 0;
  const shouldRollback = results.length > 0 && (failureRate >= (options.maxFailureRate ?? 0.4) || failed.length >= (options.maxFailures ?? 2));

  return {
    checked: results.length,
    failedCount: failed.length,
    failureRate: Number((failureRate * 100).toFixed(1)),
    shouldRollback,
    results,
  };
}

export function writeKillSwitchCanaryFile(stageDir) {
  fs.mkdirSync(stageDir, { recursive: true });
  const canaryContent = [
    '# Auto-rollback kill switch triggered by external health probe.',
    'split_clients "${remote_addr}${http_user_agent}" $media_bucket {',
    '    * "disk";',
    '}',
    '',
    'map $host $media_cloud_base {',
    '    default "";',
    '}',
    '',
  ].join('\n');

  fs.writeFileSync(path.join(stageDir, 'canary.conf'), canaryContent, 'utf8');
  fs.writeFileSync(path.join(stageDir, 'reload.signal'), `${new Date().toISOString()}\n`, 'utf8');
}

const isCli =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const urlsArg = process.argv.find((a) => a.startsWith('--urls='));
  const stageDirArg = process.argv.find((a) => a.startsWith('--stage-dir='));
  const maxLatencyArg = process.argv.find((a) => a.startsWith('--max-latency-ms='));

  const urls = urlsArg ? urlsArg.slice('--urls='.length).split(',').map((u) => u.trim()).filter(Boolean) : [];
  const stageDir = stageDirArg ? stageDirArg.slice('--stage-dir='.length) : (process.env.MEDIA_NGINX_STAGE_DIR || '/etc/nginx/media');
  const maxLatencyMs = maxLatencyArg ? Number(maxLatencyArg.slice('--max-latency-ms='.length)) : 3000;

  if (urls.length === 0) {
    console.log('[cloudinary-health-check] No sample URLs provided (--urls=...). Skipping.');
    process.exit(0);
  }

  probeCloudinarySamples(urls, { maxLatencyMs })
    .then(async (report) => {
      console.log(JSON.stringify(report, null, 2));
      if (report.shouldRollback) {
        writeKillSwitchCanaryFile(stageDir);
        const rollbackWebhookUrl = process.env.MEDIA_ROLLBACK_API_URL;
        const internalToken = process.env.MEDIA_INTERNAL_HEALTH_TOKEN;
        if (rollbackWebhookUrl) {
          await fetch(rollbackWebhookUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(internalToken ? { 'x-internal-health-token': internalToken } : {}),
            },
            body: JSON.stringify({
              reason: `HEALTH_PROBE_FAILED (${report.failedCount}/${report.checked} samples failed)`,
            }),
          }).catch(() => {});
        }
        console.error('[cloudinary-health-check] BREACH: Triggered instant rollback to disk.');
        process.exit(2);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error('[cloudinary-health-check] Fatal error:', err.message);
      process.exit(1);
    });
}

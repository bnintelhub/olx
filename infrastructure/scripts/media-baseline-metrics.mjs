import fs from 'fs';
import readline from 'readline';
import { pathToFileURL } from 'url';

const MEDIA_LOG_PATTERN =
  /"(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+(\/media(?:\/[^\s"?]*)?(?:\?[^\s"]*)?)\s+HTTP\/[0-9.]+"\s+(\d{3})\s+(\d+)/;

/**
 * Computes the nearest-rank percentile (e.g. 95 for p95) on sorted or unsorted numeric samples.
 */
export function computePercentile(samples, percentile) {
  if (!Array.isArray(samples) || samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx];
}

/**
 * Parses a single Nginx access log line if it corresponds to a /media request.
 */
export function parseNginxMediaLogLine(line) {
  if (!line || !line.includes('/media')) return null;
  const match = line.match(MEDIA_LOG_PATTERN);
  if (!match) return null;

  const uri = match[1];
  const status = Number(match[2]);
  const bodyBytes = Number(match[3]);

  const rtMatch = line.match(/\brt=([0-9]+(?:\.[0-9]+)?)/);
  const bytesMatch = line.match(/\bbytes=(\d+)/);
  const ustMatch = line.match(/\bust="([^"]*)"/);

  const latencyMs = rtMatch ? Number(rtMatch[1]) * 1000 : null;
  const bytesSent = bytesMatch ? Number(bytesMatch[1]) : bodyBytes;
  const upstreamStatus = ustMatch?.[1] || '-';
  const servedFromFallback = upstreamStatus !== '-' && upstreamStatus !== '';

  return {
    uri,
    status,
    bytesSent: Number.isFinite(bytesSent) ? bytesSent : 0,
    latencyMs: latencyMs !== null && Number.isFinite(latencyMs) ? latencyMs : null,
    servedFromFallback,
  };
}

/**
 * Aggregates 4xx/5xx error rates, p95 latency, and total/average bandwidth from parsed /media log entries.
 */
export function summarizeMediaBaselineMetrics(entries) {
  let totalRequests = 0;
  let status2xx = 0;
  let status3xx = 0;
  let status4xx = 0;
  let status5xx = 0;
  let diskHits = 0;
  let fallbackHits = 0;
  let totalBytes = 0;
  const latenciesMs = [];
  const errorPaths = new Map();

  for (const entry of entries) {
    if (!entry) continue;
    totalRequests++;
    totalBytes += entry.bytesSent || 0;

    if (entry.servedFromFallback) {
      fallbackHits++;
    } else {
      diskHits++;
    }

    if (entry.status >= 500) {
      status5xx++;
      errorPaths.set(entry.uri, (errorPaths.get(entry.uri) || 0) + 1);
    } else if (entry.status >= 400) {
      status4xx++;
      errorPaths.set(entry.uri, (errorPaths.get(entry.uri) || 0) + 1);
    } else if (entry.status >= 300) {
      status3xx++;
    } else if (entry.status >= 200) {
      status2xx++;
    }

    if (typeof entry.latencyMs === 'number') {
      latenciesMs.push(entry.latencyMs);
    }
  }

  const rate = (count) => (totalRequests > 0 ? Number(((count / totalRequests) * 100).toFixed(2)) : 0);
  const roundMs = (val) => Number(val.toFixed(2));

  const topErrorPaths = Array.from(errorPaths.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([uri, count]) => ({ uri, count }));

  return {
    totalRequests,
    diskHits,
    fallbackHits,
    status2xx,
    status3xx,
    status4xx,
    status5xx,
    error4xxRatePct: rate(status4xx),
    error5xxRatePct: rate(status5xx),
    latencyMs: {
      samples: latenciesMs.length,
      p50: roundMs(computePercentile(latenciesMs, 50)),
      p95: roundMs(computePercentile(latenciesMs, 95)),
      p99: roundMs(computePercentile(latenciesMs, 99)),
      max: latenciesMs.length > 0 ? roundMs(Math.max(...latenciesMs)) : 0,
    },
    bandwidth: {
      totalBytes,
      totalMB: Number((totalBytes / (1024 * 1024)).toFixed(3)),
      avgBytesPerRequest: totalRequests > 0 ? Math.round(totalBytes / totalRequests) : 0,
    },
    topErrorPaths,
  };
}

export async function analyzeMediaLogStream(inputStream) {
  const rl = readline.createInterface({ input: inputStream, crlfDelay: Infinity });
  const parsed = [];
  for await (const line of rl) {
    const item = parseNginxMediaLogLine(line);
    if (item) parsed.push(item);
  }
  return summarizeMediaBaselineMetrics(parsed);
}

const isCli =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const jsonOutput = process.argv.includes('--json');
  const logPath = fileArg ? fileArg.slice('--file='.length) : null;

  const stream = logPath ? fs.createReadStream(logPath, 'utf8') : process.stdin;
  analyzeMediaLogStream(stream)
    .then((summary) => {
      if (jsonOutput) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log('=== Nginx /media Baseline Metrics ===');
        console.log(`Requests   : ${summary.totalRequests} (disk=${summary.diskHits}, fallback=${summary.fallbackHits})`);
        console.log(`Status     : 2xx=${summary.status2xx}, 3xx=${summary.status3xx}, 4xx=${summary.status4xx} (${summary.error4xxRatePct}%), 5xx=${summary.status5xx} (${summary.error5xxRatePct}%)`);
        console.log(`Latency ms : p50=${summary.latencyMs.p50}ms, p95=${summary.latencyMs.p95}ms, p99=${summary.latencyMs.p99}ms, max=${summary.latencyMs.max}ms`);
        console.log(`Bandwidth  : ${summary.bandwidth.totalMB} MB (${summary.bandwidth.totalBytes} bytes, avg=${summary.bandwidth.avgBytesPerRequest} B/req)`);
        if (summary.topErrorPaths.length > 0) {
          console.log('Top 4xx/5xx:', summary.topErrorPaths.map((p) => `${p.uri} (${p.count})`).join(', '));
        }
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error('[media-baseline-metrics] Failed:', err.message);
      process.exit(1);
    });
}

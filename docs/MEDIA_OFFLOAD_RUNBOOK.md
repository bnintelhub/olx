# Media Storage, Proxy Security & Canary Offload Runbook

This guide explains **what every storage term means in plain English**, how traffic flows through Nginx, Fastify, Local Disk, and Cloudinary, and how to run safe zero-downtime rollouts in production.

> For core API endpoints, directory sharding, and upload validation internals, see [media.md](./media.md).

---

## 1. Quick Developer Glossary (Simple Explanation & Role)

Engineers often confuse **where files are stored** with **where files are served from**. This system separates them cleanly so migrations never change a single public URL (`/media/<relative-path>`).

| Setting / Concept | Simple Meaning | Role in Production |
| :--- | :--- | :--- |
| **Storage Mode (Write Path)** | Decides **where new uploads are written** (`disk`, `both`, or `cloudinary`). | Controls ingestion and storage cost. Changing Storage Mode never breaks old URLs. |
| **Serving Mode (Read Path)** | Decides **where viewers read images from** (`disk`, `auto`, or `cloudinary`). | Controls delivery routing independently from where files were first saved. |
| **First-Party Proxy (`proxyThroughWebsite`)** | Keeps **all image URLs on your website** (`/media/...`). Server fetches Cloudinary privately and Nginx caches it on SSD. | Prevents `res.cloudinary.com` leaks, stops hotlinking, and keeps URLs unchanged when shifting storage. |
| **Authenticated Access (`cloudinaryAccessType`)** | Uploads cloud assets as `authenticated` instead of public `upload`. | Blocks anonymous direct Cloudinary access; only backend HMAC-signed requests succeed. |
| **Canary Rollout (`canaryPercent`)** | Routes only a small sticky percentage (`1% -> 10% -> 50% -> 100%`) of visitors to direct CDN redirects *(when Website Proxy is OFF)*. | Like sending a canary into a mine: catches broken images, quota spikes, or ISP issues on 1% of users before touching 100%. |
| **Team-Only IP Mode (`teamOnlyServing`)** | Enables cloud serving **only for whitelisted developer/office IPs**. | Lets engineering verify Cloudinary delivery in production with zero impact on public visitors. |
| **Kill Switch (`* "disk"`)** | Emergency panic button (UI click or automatic probe failure trigger). | Forces `100%` of image reads back onto Local Disk and disables Cloud routing in under 1 second. |
| **Local Media Cap & 35% Reserve** | Soft quota tracking **media files only** (`localDiskCapBytes`), separate from VPS OS/code disk. Reserves 35% of remaining free cap. | Prevents media growth from crashing the server OS, while leaving spike headroom so admins cannot set an unsafe low cap. |
| **Hysteresis (`80% / 90% / 70% / 95%`)** | Different "turn ON" (`90%`) and "turn OFF" (`70%`) thresholds for auto cloud switching. | Stops rapid back-and-forth flipping if disk usage hovers around 89%–91%. |
| **Decoupled Transformation Config** | 6 Admin ON/OFF modules (`resizing`, `formatConversion`, `effects`, `overlay`, `optimization`, `responsive`). | Applies identical image rules to both **Local Sharp** workers and **Cloudinary SDK** without tight coupling. |
| **Background Migration Engine** | Low-priority BullMQ worker executing batched `BACKFILL`, `COPY_TO_CLOUD`, `RESTORE_TO_DISK`, `SECURE_CLOUD_ACCESS`, `PURGE_LOCAL`, `EXPORT_ALL`. | Moves 100K+ files off-peak with MD5/size verification, pause/resume cursors, and Dry-Run simulation. |

---

## 2. How Write Path (Storage Mode) & Read Path (Serving + Canary) Work

```mermaid
flowchart LR
    subgraph WriteFlow["WRITE PATH: Storage Mode (New Uploads)"]
        Upload["Admin / User Upload"] --> ResolveWrite{"Storage Mode?"}
        ResolveWrite -- "disk (Default)" --> DiskW["Write to Local Disk (/data/olx-media)"]
        ResolveWrite -- "both (Safe Mirror)" --> DiskW
        ResolveWrite -- "both (Safe Mirror)" --> CloudW["Upload to Cloudinary (overwrite: true, authenticated)"]
        ResolveWrite -- "cloudinary (Cloud Primary)" --> CloudW
        CloudW -. "Fallback if Cloud Error" .-> DiskW
    end

    subgraph ReadFlow["READ PATH: Serving Mode & Delivery Security"]
        Viewer["Buyer / Seller Browser (/media/path)"] --> ProxyGate{"proxyThroughWebsite = true?"}
        ProxyGate -- "YES (Default Protected)" --> OriginProxy["First-Party Delivery: Disk -> Fastify Signed Proxy + Nginx SSD Cache"]
        ProxyGate -- "NO (Direct CDN Canary)" --> Bucket{"Team IP or Sticky Canary % Match?"}
        Bucket -- "Hit (cloud / team)" --> Redirect302["HTTP 302 Redirect -> Cloudinary CDN"]
        Bucket -- "Miss / Kill Switch (* disk)" --> DiskR["Serve Direct Static File from Local Disk"]
    end
```

### Understanding Each Mode Choice

1. **Storage Mode (`disk` vs `both` vs `cloudinary`)**:
   - **`disk`**: Simplest and fastest when local disk headroom is healthy (`< 80%`). Zero external API dependency.
   - **`both`**: Safety bridge during migration. Every new upload writes to Disk AND mirrors to Cloudinary (`overwrite: true`). Safe to flip Serving Mode back and forth with zero data loss.
   - **`cloudinary`**: Cloud-primary writes to save local VPS disk when capacity approaches thresholds (`>= 90%`). Automatically falls back to local Disk if Cloudinary fails during live user traffic.

2. **Serving Mode (`disk` vs `auto` vs `cloudinary`) + Canary Rollout**:
   - **`disk`**: Always serves from local volume `/data/olx-media`. Required state during kill switch or before backfill/copy finishes.
   - **`auto`**: Serves local files directly when present on disk; seamlessly falls back to Cloudinary (via Signed Proxy or 302 depending on `proxyThroughWebsite`) for cold/purged files, and respects Canary %.
   - **`cloudinary`**: Serves all verified offloaded files via Cloudinary (through Website Proxy by default, or CDN Canary when direct mode is enabled).

3. **How Sticky Canary Rollout Works (`0% -> 1% -> 10% -> 50% -> 100%`)**:
   - When testing direct CDN redirects (`proxyThroughWebsite = false`), Nginx hashes `${remote_addr}${http_user_agent}` inside `split_clients`.
   - Sticky per user means User A does not jump between Disk and Cloud on page reloads.
   - If browser beacons (`POST /api/v1/media/client-error`) or health probes detect errors, Canary automatically collapses back to `* "disk";`.

---

## 3. End-to-End Request Traffic & Edge Caching Architecture

Notice how `/media/*` preserves `0` Postgres queries on hot reads while supporting `?preset=thumb|card|hero|avatar` and hiding `res.cloudinary.com` behind your own domain:

```mermaid
flowchart TD
    Req["Browser Request (/media/ads/.../image.webp or ?preset=thumb)"] --> Nginx["Nginx Edge (:80 / :443)"]

    Nginx --> BlockInternal{"Internal folder? (temp, quarantine, trash, failed)"}
    BlockInternal -- Yes --> Http403["403 Forbidden"]
    BlockInternal -- No --> HasPreset{"Has ?preset= query?"}

    HasPreset -- No --> CanaryRule{"Direct Canary Mode ($media_to_cloud = 1)?"}
    CanaryRule -- Yes --> Edge302["302 Redirect -> res.cloudinary.com"]
    CanaryRule -- No --> TryDisk{"File exists on Local Disk?"}

    TryDisk -- Yes --> Static200["200 Direct Kernel sendfile (immutable cache)"]
    HasPreset -- Yes --> FastifyProxy["Proxy @media_backend (Nginx olx_media_cache SSD)"]
    TryDisk -- "No (Cloud-Only or Purged)" --> FastifyProxy

    FastifyProxy --> PresetCheck{"Preset requested & local preset/file exists?"}
    PresetCheck -- Yes --> SharpDisk["Serve cached /presets/*.webp or transform once via Sharp"]
    PresetCheck -- No --> RedisSet{"In Memory / Redis Offloaded Set? (0 DB Queries)"}

    RedisSet -- No --> LegacyDisk{"Legacy prefix folder exists on disk?"}
    LegacyDisk -- Yes --> StaticFallback["200 Legacy Static Stream"]
    LegacyDisk -- No --> NotFound["404 Not Found"]

    RedisSet -- Yes --> ProxyMode{"proxyThroughWebsite = true?"}
    ProxyMode -- Yes --> SignedCloud["Server fetches Signed Cloudinary SDK URL (authenticated)"]
    SignedCloud --> Stream200["200 First-Party Stream + Nginx Cache HIT on next load"]
    ProxyMode -- No --> App302["302 Redirect -> Cloudinary CDN"]
```

---

## 4. Local Media Cap & Auto-Threshold Hysteresis

Why separate **Media Storage Cap** from full VPS Disk %? On a VPS, codebases, Docker layers, logs, and packages often consume 5–20 GB, distorting disk percentages. `localDiskCapBytes` isolates **only media bytes** under admin control and enforces a **35% live-traffic safety reserve** so Super Admin cannot accidentally set a cap smaller than active upload bursts require.

```mermaid
stateDiagram-v2
    [*] --> DiskNormal: mediaUsed below 80% of localDiskCapBytes
    DiskNormal --> WarnAlert: Usage >= 80% -> Warning Banner + SuperAdmin Notification
    WarnAlert --> AutoCloudNew: Usage >= 90% and autoThresholdsEnabled -> New uploads write to Cloud
    AutoCloudNew --> EmergencyOffload: Usage >= 95% -> Trigger COPY_TO_CLOUD cold worker
    EmergencyOffload --> AutoCloudNew: Cold files verified in Cloudinary
    AutoCloudNew --> DiskNormal: Usage drops below 70% -> Hysteresis Release back to Disk
```

---

## 5. Phased Production Rollout Progression

```mermaid
flowchart LR
    S0["0. Deploy Flags OFF (storage=disk, serving=disk)"] --> S1["1. BACKFILL (Index existing disk files, read-only)"]
    S1 --> S2["2. Save Encrypted Vault & Test Connection"]
    S2 --> S3["3. COPY_TO_CLOUD (Verify MD5 + Size, local intact)"]
    S3 --> S4["4. Keep Website Proxy ON or Test Team-IP Allowlist"]
    S4 --> S5["5. Optional Canary: 1% -> 10% -> 50% -> 100% (24h/stage)"]
    S5 --> S6["6. SECURE_CLOUD_ACCESS (Lock cloud objects to authenticated)"]
    S6 --> S7["7. PURGE_LOCAL (Delete cold disk copies after grace days)"]
    S7 --> S8["8. Enable Auto-Thresholds (80/90/70/95 hysteresis)"]
```

### Detailed Stage Checklist

0. **Deploy with Flags OFF**: Apply Prisma migrations (`prisma migrate deploy` + `create-media-indexes-concurrently`), reload Nginx, confirm baseline metrics (`infrastructure/scripts/media-baseline-metrics.sh`). Zero impact on existing users.
1. **Backfill DB Rows (`BACKFILL`)**: Run via **Storage & Offload -> Background Migration Engine** (try `Dry-Run` first). Computes SHA-256 checksums, byte size, and image dimensions without altering files.
2. **Save & Test Cloudinary Vault**: Enter Cloud Name, API Key, and API Secret (`AES-256-GCM` write-only encrypted with `MEDIA_MASTER_KEY`), then click **Test Connection**.
3. **Copy to Cloudinary (`COPY_TO_CLOUD`)**: Copies local assets with `overwrite: true`, `invalidate: true`, size verification, and MD5 verification. Sets `storage = 'both'` and updates Redis `media:offloaded:paths` and `/etc/nginx/media/offloaded.map`.
4. **Verify Delivery**:
   - **Recommended Protected Mode (`proxyThroughWebsite: true`)**: Public URLs stay on `/media/...`, Fastify streams signed assets, and Nginx caches them in `olx_media_cache`.
   - **Optional Direct Canary (`proxyThroughWebsite: false`)**: Add office IPs to `teamIpAllowlist`, turn on `teamOnlyServing`, then graduate `canaryPercent`: `1% -> 10% -> 50% -> 100%`.
5. **Lock Cloud Origin (`SECURE_CLOUD_ACCESS`)**: Converts legacy public `upload` assets in Cloudinary to `authenticated` so direct CDN scraping returns 401/403 while website `/media/...` keeps working.
6. **Reclaim Local Disk (`PURGE_LOCAL`)**: Once cold assets exceed `localDeleteGraceDays` (7–30 days), purge verified local copies (`storage` transitions `both -> cloudinary`) while Redis/Nginx continue serving seamlessly.
7. **Enable Auto-Thresholds Last**: Let scheduled hysteresis manage `80% / 90% / 70% / 95%` automatically.

---

## 6. Encryption Keys, Daemons & Emergency Rollback

### Encryption Environment Variables
1. Generate a 32-byte key (`v1`):
   ```bash
   node -e "console.log('v1:' + require('crypto').randomBytes(32).toString('base64'))"
   ```
2. Add to `.env`:
   ```env
   MEDIA_MASTER_KEY=v1:<base64-32-byte-key>
   # Set during key rotation only:
   # MEDIA_MASTER_KEY_PREVIOUS=v1:<previous-key>
   MEDIA_INTERNAL_HEALTH_TOKEN=<random-64-char-hex-secret>
   MEDIA_NGINX_STAGE_DIR=/etc/nginx/media
   ```
3. To rotate keys: put the previous key in `MEDIA_MASTER_KEY_PREVIOUS`, put the new `v2:...` key in `MEDIA_MASTER_KEY`, restart `server` and `workers`, and click **Rotate Credentials** in Admin UI.

### Root Watcher & Health Probe
- **Nginx Reload Watcher**: `bash infrastructure/scripts/nginx-media-watcher.sh --stage-dir /etc/nginx/media` — runs `nginx -t` on `reload.signal` before reloading; keeps the old config on validation failure.
- **External Cloudinary Probe** *(needed only when direct 302 redirects bypass Nginx logs)*: `infrastructure/scripts/cloudinary-health-check.mjs` probes sample URLs every 60s and flips `canary.conf` to `* "disk";` on error/latency breach.

### Emergency Rollback
- **Instant Kill Switch**: Click **Kill Switch (* Disk)** in Admin **Storage & Offload** (`POST /api/v1/admin/media/offload/canary/kill-switch`). Forces `servingMode = 'disk'`, `canaryPercent = 0`, `proxyThroughWebsite = true`, and rewrites `canary.conf` to `* "disk";`.
- **Restore Local Files**: Run **Restore Cloud to Disk** (`RESTORE_TO_DISK`) in Background Migration Engine or bulk-restore selected items in **Assets**.

---

## 7. Known Boundaries

- **Images First**: Cloudinary offload and transformation parity currently cover image formats (`webp`, `avif`, `jpeg`, `png`, `gif`, `heic`, sanitized `svg`). Video/document uploads remain on local disk.
- **Map Size Limit**: If simultaneously tracked direct-canary entries exceed ~2M paths, raise `map_hash_max_size` in `infrastructure/nginx/nginx.conf`.
- **CDN Propagation on Overwrite**: Driver puts use `overwrite: true` and `invalidate: true`, plus `cloudVersion` cache-busting on URL signatures.

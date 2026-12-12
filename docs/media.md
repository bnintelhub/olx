# Universal Media Storage, Transformation & Delivery Architecture

Technical architecture, database models, directory structure, decoupled image pipeline, and API specification for media handling across `apps/server`, `apps/workers`, `apps/client`, and `apps/admin`.

> For hybrid Disk + Cloudinary offload operations, Canary rollouts, Hysteresis thresholds, and Plain-English storage definitions, read the **[Media Storage & Canary Offload Runbook](./MEDIA_OFFLOAD_RUNBOOK.md)**.

---

## 1. End-to-End Architecture

```mermaid
flowchart TD
    Client["Buyer / Seller Client (Web & Mobile)"]
    Admin["Admin Studio (/admin/media)"]
    Nginx["Nginx Gateway (:80 / :443 + SSD Proxy Cache)"]
    Server["Fastify API Server (:5000)"]
    Redis[("Redis 7 (BullMQ Queues & Offloaded Set Cache)")]
    Worker["Media & Offload Workers (Sharp + Cloudinary SDK v2)"]
    Postgres[("PostgreSQL 16 (media_assets, media_settings, media_migration_jobs)")]
    LocalDisk[("Local Persistent Disk (/data/olx-media)")]
    CloudCDN[("Cloudinary Storage (authenticated + overwrite: true)")]

    Client -->|"1. Multipart Upload"| Server
    Server -->|"2. Magic-Byte Sniff + Sanitize SVG/Filename"| LocalDisk
    Server -->|"3. Create media_assets Row (PROCESSING / READY)"| Postgres
    Server -->|"4. Enqueue Async Job (media-processing)"| Redis
    Server -->|"5. Instant Response (<200ms) -> /media/..."| Client

    Redis --> Worker
    Worker -->|"6. Read Shared MediaTransformationConfig"| Postgres
    Worker -->|"7. Process Image via Unified Sharp Pipeline"| LocalDisk
    Worker -->|"8. Mirror/Offload via Cloudinary SDK (overwrite: true)"| CloudCDN
    Worker -->|"9. Sync Offloaded Set + Cloud Version"| Redis
    Worker -->|"10. Mark READY + Checksums"| Postgres

    Admin -->|"Configure 6 Transform Switches, Proxy Security & Jobs"| Server

    Client -->|"11. GET /media/<path> (?preset=thumb|card|hero|avatar)"| Nginx
    Nginx -->|"12. Static Disk Hit (Zero Node CPU)"| LocalDisk
    Nginx -.->|"13. Preset or Cloud Fallback (@media_backend)"| Server
    Server -.->|"14. On-Demand Preset or Signed Authenticated Proxy Stream"| CloudCDN
```

---

## 2. Core Architectural Design

### 1. Stable First-Party URL Contract (`/media/<relative-path>`)
- **Database Layer**: Stores clean relative file paths only (e.g., `images/2026/12/11/med_123/image.webp` or `banners/banner-uuid.webp`) — never hardcoded hostnames or protocol prefixes.
- **Backend Delivery**: All API serializers emit first-party `/media/<relative-path>` links (`proxyThroughWebsite: true` default). Direct `res.cloudinary.com` URLs are masked (`cloudOriginMasked`) and never exposed to browsers unless `proxyThroughWebsite` is explicitly disabled.
- **Nginx & Fastify Origin Proxy**: Local files serve directly from `/data/olx-media` via Nginx `alias`/`try_files`. Requests with `?preset=...` or cloud-only assets route through `@media_backend` (`@media_app` in prod), where Fastify streams authenticated Cloudinary bytes and Nginx caches responses on SSD (`olx_media_cache`, `30d`, `immutable`).

### 2. Decoupled Unified Transformation Studio (6 Switchable Modules)
Both local Sharp workers (`packages/shared/src/utils/sharp-transform.util.ts`) and Cloudinary SDK delivery (`packages/shared/src/utils/media-transformation.util.ts`) read one vendor-agnostic JSON configuration (`MediaSettings.transformationConfig`). Each module toggles **ON/OFF** independently from **Admin -> Media -> Optimization**:

1. **Resizing & Cropping**: `width`, `height`, `crop` (`limit`, `fill`, `fit`, `scale`, `crop`, `thumb`), `gravity` (`auto`, `center`, cardinal directions).
2. **Format Conversion**: `auto`, `webp`, `avif`, `jpeg`, `png`.
3. **Effects & Filters**: `angle`, `grayscale`, `blur`, `sharpen`, `brightness`, `contrast`, and `outline` frame border (`width`, `color`).
4. **Text & Image Overlay (Watermark)**: `brand_svg`, custom `text`, or `imagePublicId`, with `gravity`, `opacity`, `fontSize`, and `color`.
5. **Image Optimization**: Perceptual `quality` (`10-100` or `auto` / `auto:best` / `auto:good` / `auto:eco` / `auto:low`), `stripMetadata` (EXIF/GPS removal), `progressive` encoding, and `smartCompression`.
6. **Responsive Settings**: `breakpoints`, `dprAuto`, and named disk cache presets (`thumb`, `card`, `hero`, `avatar`):
   - `thumb`: `480 x 480 px` (`inside`)
   - `card`: `640 x 480 px` (`inside`)
   - `hero`: `1600 x 900 px` (`inside`)
   - `avatar`: `320 x 320 px` (`cover`, `auto` gravity)

### 3. Single `StorageDriver` Abstraction
No application service touches raw filesystem or Cloudinary HTTP APIs outside the shared drivers (`packages/shared/src/storage/`):
- **`DiskDriver`**: Enforces root-jail path traversal checks and atomic writes under `MEDIA_ROOT`.
- **`CloudinaryDriver`**: Uses official `cloudinary` (`v2`) SDK with `public_id` mirroring relative path without extension, `unique_filename: false`, **`overwrite: true`**, `invalidate: true`, exponential backoff retries (`429`/5xx), MD5 + byte-size verification, and `authenticated` delivery URL signing.
- **`StorageManager`**: Coordinates `disk`, `cloudinary`, and `both` (mirror) writes plus fallback resilience.

### 4. Security Hardening
- **Upload Validation**: Magic-byte signature sniffing, size bounds, XSS/script stripping for SVG (`sanitizeSvgBuffer`), and strict filename sanitization (`packages/shared/src/utils/upload-security.util.ts`).
- **Blocked Internal Folders**: Requests matching `/media/(temp|quarantine|trash|failed)/*` are rejected with `403 Forbidden` at both Nginx and Fastify before disk lookups.
- **Write-Only Encrypted Vault**: Cloudinary API keys and secrets are encrypted with `AES-256-GCM` (`MEDIA_MASTER_KEY`) and never returned in HTTP responses or audit logs.

---

## 3. Core Database Models (`packages/database/prisma/schema.prisma`)

- **`MediaAsset` (`media_assets`)**: Stores asset metadata, relative `path` / `storageKey`, `storage` (`disk` | `both` | `cloudinary`), `cloudPublicId`, `cloudVersion`, `cloudDeliveryType` (`upload` | `authenticated`), SHA-256 `checksum`, `sizeBytes`, dimensions, `variants` JSON, `lastAccessedAt`, and `localDeletedAt`.
- **`MediaSettings` (`media_settings`)**: Global singleton (`id = "default"`) holding `storageMode`, `servingMode`, `canaryPercent`, `teamOnlyServing`, `proxyThroughWebsite`, `cloudinaryAccessType`, `localDiskCapBytes`, `autoThresholdsEnabled`, threshold percentages (`80 / 90 / 70 / 95`), encrypted credentials, `transformationConfig` JSON, and Cloudinary circuit state.
- **`MediaMigrationJob` (`media_migration_jobs`)**: Tracks resumable cursor-paginated worker runs (`BACKFILL`, `COPY_TO_CLOUD`, `RESTORE_TO_DISK`, `SECURE_CLOUD_ACCESS`, `PURGE_LOCAL`, `EXPORT_ALL`), dry-run mode, counters (`processed`, `succeeded`, `skipped`, `failed`), and diagnostic error payloads.
- **`MediaAuditLog` (`media_audit_log`)**: Secret-redacted ledger recording settings updates, credential rotations, canary syncs, kill-switch triggers, and bulk actions.

---

## 4. Storage Directory Layout

```text
{MEDIA_ROOT}/                               # e.g. /data/olx-media
├── images/{year}/{month}/{day}/{mediaId}/
│   ├── image.<ext>                         # Primary optimized image (webp/avif/jpeg/png)
│   ├── thumb.<ext>                         # Co-located thumbnail
│   └── presets/{thumb,card,hero,avatar}.<ext>
├── ads/drafts/images/{mediaId}/
│   ├── image.webp
│   └── thumb.webp
├── banners/
│   └── banner-{uuid}.webp
├── categories/{mediaId}/
│   └── icon.webp
├── chats/{conversationId}/attachments/
│   └── {mediaId}/image.webp
├── users/{userId}/avatar/
│   └── image.webp
└── [BLOCKED 403 AT EDGE] temp/, quarantine/, trash/, failed/, exports/
```

---

## 5. Key API Endpoints

### Public & Client Ingestion
- `POST /api/v1/media/images`: Authenticated multipart batch upload (magic-byte verified -> async BullMQ processing).
- `POST /api/v1/uploads?resource={resource}&resourceId={id}`: Unified upload endpoint (`ads`, `chats`, `categories`, `banners`, `users`).
- `GET /media/<relative-path>?preset=thumb|card|hero|avatar`: Static disk or first-party signed origin proxy stream (`0` DB queries on hot path).
- `POST /api/v1/media/client-error`: Browser error telemetry beacon for canary safety rollback.
- `POST /api/v1/webhooks/cloudinary`: Signature-verified (`X-Cld-Signature`) Cloudinary webhook handler.

### Admin Media & Offload Control (`/api/v1/admin/...`)
- `GET /admin/media/overview`: Storage usage breakdown, scope percentages (`local` vs `cloud`), and orphan counts.
- `GET /admin/media` & `GET /admin/media/:id`: Asset library search/filter & Deep Inspection (`cloudOriginMasked` instead of raw CDN leaks).
- `GET /admin/media/offload/explorer`: Hierarchical disk + cloud DAM folder browser (`ads -> drafts -> images`, `chats -> id -> attachments`, etc.).
- `GET|PATCH /admin/media/settings`: Update Storage/Serving modes, Website Proxy security, Super Admin Media Cap (with 35% headroom guard), Canary %, Auto-Thresholds, and 6-module `transformationConfig`.
- `POST /admin/media/offload/transform-preview`: Runs live Sharp transformation + compiles Cloudinary SDK transformation array without altering saved assets.
- `GET|PUT /admin/media/credentials`, `POST .../credentials/test`, `POST .../credentials/rotate`: Encrypted write-only vault APIs.
- `GET|POST /admin/media/offload/jobs`, `POST .../jobs/preview`, `POST .../jobs/:id/control`: Enqueue, preview scope, pause, cancel, or retry background migration jobs.
- `POST /admin/media/offload/canary/sync` & `POST /admin/media/offload/canary/kill-switch`: Sync Nginx config maps or immediately force `100%` disk serving.
- `POST /admin/media/cleanup-orphans` & `POST /admin/media/offload/assets/bulk`: Safe orphan cleanup and bulk cloud copy/restore/delete.

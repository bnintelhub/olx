-- Additive online migration for configurable local media storage cap (default 5 GB, separate from host OS disk)
ALTER TABLE "media_settings"
  ADD COLUMN IF NOT EXISTS "local_disk_cap_bytes" BIGINT NOT NULL DEFAULT 5368709120;

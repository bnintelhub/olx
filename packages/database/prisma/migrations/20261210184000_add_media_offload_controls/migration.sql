-- Additive control columns on 1-row `media_settings` table (all new flags/defaults safe for existing disk serving)

ALTER TABLE "media_settings"
  ADD COLUMN IF NOT EXISTS "smart_compression" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "max_resize_width" INTEGER NOT NULL DEFAULT 1920,
  ADD COLUMN IF NOT EXISTS "max_resize_height" INTEGER NOT NULL DEFAULT 1920,
  ADD COLUMN IF NOT EXISTS "team_ip_allowlist" JSONB,
  ADD COLUMN IF NOT EXISTS "hysteresis_cloud_active" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "cloudinary_healthy" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "last_health_check_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "last_health_error" VARCHAR(255);

-- Additive zero-downtime migration for decoupled transformation config, website-proxied delivery, and authenticated Cloudinary access
ALTER TABLE "media_assets"
  ADD COLUMN IF NOT EXISTS "cloud_delivery_type" VARCHAR(20) DEFAULT 'upload';

ALTER TABLE "media_settings"
  ADD COLUMN IF NOT EXISTS "transformation_config" JSONB,
  ADD COLUMN IF NOT EXISTS "proxy_through_website" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "cloudinary_access_type" VARCHAR(20) NOT NULL DEFAULT 'authenticated';

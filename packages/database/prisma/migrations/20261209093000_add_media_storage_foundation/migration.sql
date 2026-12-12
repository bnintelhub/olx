-- Additive online migration for hybrid disk + Cloudinary media foundation.
-- Zero drops or renames; concurrent indexes on large `media_assets` table run outside transactions via `db:indexes:media`.

ALTER TABLE "media_assets"
  ADD COLUMN IF NOT EXISTS "path" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "storage" VARCHAR(20) NOT NULL DEFAULT 'disk',
  ADD COLUMN IF NOT EXISTS "cloud_public_id" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "cloud_version" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "last_accessed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "local_deleted_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "media_settings" (
  "id" VARCHAR(36) NOT NULL DEFAULT 'default',
  "storage_mode" VARCHAR(20) NOT NULL DEFAULT 'disk',
  "serving_mode" VARCHAR(20) NOT NULL DEFAULT 'disk',
  "canary_percent" INTEGER NOT NULL DEFAULT 0,
  "team_only_serving" BOOLEAN NOT NULL DEFAULT false,
  "auto_thresholds_enabled" BOOLEAN NOT NULL DEFAULT false,
  "disk_warn_percent" INTEGER NOT NULL DEFAULT 80,
  "disk_offload_new_percent" INTEGER NOT NULL DEFAULT 90,
  "disk_resume_percent" INTEGER NOT NULL DEFAULT 70,
  "disk_emergency_migrate_percent" INTEGER NOT NULL DEFAULT 95,
  "local_delete_grace_days" INTEGER NOT NULL DEFAULT 7,
  "cloud_name" VARCHAR(120),
  "encrypted_api_key" TEXT,
  "encrypted_api_secret" TEXT,
  "credential_key_version" VARCHAR(20),
  "credentials_configured" BOOLEAN NOT NULL DEFAULT false,
  "last_connection_test_at" TIMESTAMP(3),
  "last_connection_test_ok" BOOLEAN,
  "optimization_format" VARCHAR(20) NOT NULL DEFAULT 'auto',
  "optimization_quality" INTEGER NOT NULL DEFAULT 80,
  "updated_by" VARCHAR(36),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "media_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "media_settings" ("id", "updated_at")
VALUES ('default', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "media_migration_jobs" (
  "id" VARCHAR(36) NOT NULL,
  "job_type" VARCHAR(30) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "dry_run" BOOLEAN NOT NULL DEFAULT false,
  "total_files" INTEGER NOT NULL DEFAULT 0,
  "total_bytes" BIGINT NOT NULL DEFAULT 0,
  "processed_files" INTEGER NOT NULL DEFAULT 0,
  "succeeded_files" INTEGER NOT NULL DEFAULT 0,
  "failed_files" INTEGER NOT NULL DEFAULT 0,
  "skipped_files" INTEGER NOT NULL DEFAULT 0,
  "last_cursor_id" VARCHAR(36),
  "batch_size" INTEGER NOT NULL DEFAULT 50,
  "delay_ms" INTEGER NOT NULL DEFAULT 50,
  "filters" JSONB,
  "error_summary" JSONB,
  "created_by" VARCHAR(36),
  "started_at" TIMESTAMP(3),
  "finished_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "media_migration_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "media_migration_jobs_status_created_at_idx" ON "media_migration_jobs"("status", "created_at");
CREATE INDEX IF NOT EXISTS "media_migration_jobs_job_type_status_idx" ON "media_migration_jobs"("job_type", "status");

CREATE TABLE IF NOT EXISTS "media_audit_log" (
  "id" VARCHAR(36) NOT NULL,
  "actor_user_id" VARCHAR(36),
  "action" VARCHAR(100) NOT NULL,
  "target_type" VARCHAR(40) NOT NULL,
  "target_id" VARCHAR(100),
  "details" JSONB,
  "ip_address" VARCHAR(45),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "media_audit_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "media_audit_log_action_created_at_idx" ON "media_audit_log"("action", "created_at");
CREATE INDEX IF NOT EXISTS "media_audit_log_actor_user_id_created_at_idx" ON "media_audit_log"("actor_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "media_audit_log_target_type_target_id_idx" ON "media_audit_log"("target_type", "target_id");

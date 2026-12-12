#!/usr/bin/env bash
set -euo pipefail

ENV="${1:-staging}"
echo "🗄️ Running Prisma migrations for ${ENV}..."

pnpm --filter @olx/database db:migrate:deploy
pnpm --filter @olx/database db:indexes:media

echo "✅ Database schema and online indexes are up to date."


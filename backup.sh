#!/usr/bin/env bash
# Copia de seguridad de Firestore a backups/*.json (se puede poner en cron).
set -euo pipefail
cd "$(dirname "$0")"
exec .venv/bin/python -m app.backup

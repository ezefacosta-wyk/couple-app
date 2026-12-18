#!/usr/bin/env bash
# Arranca Couple Memory en la PC (bot de Telegram + avisos). Crea el venv e instala dependencias si faltan.
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
fi
# Reinstala si el venv quedó a medias o cambiaron las dependencias
if ! .venv/bin/python -c "import telegram, dotenv, httpx, firebase_admin" 2>/dev/null; then
  echo "📦 Instalando dependencias…"
  .venv/bin/pip install -q --upgrade pip
  .venv/bin/pip install -q -r requirements.txt
fi
if [ ! -f .env ]; then
  cp .env.example .env
  echo "⚠️  Se creó .env a partir de .env.example: completalo (FIREBASE_CREDENTIALS, emails, TELEGRAM_TOKEN) y volvé a correr."
  exit 1
fi
exec .venv/bin/python -m app.main

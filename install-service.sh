#!/usr/bin/env bash
# Instala Couple Memory como servicio de usuario para que arranque solo al prender la PC.
#   ./install-service.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"
cd "$DIR"

# 1) dependencias y configuración
if ! .venv/bin/python -c "import telegram, dotenv, httpx, firebase_admin" 2>/dev/null; then
  echo "📦 Instalando dependencias…"
  [ -x .venv/bin/python ] || python3 -m venv .venv
  .venv/bin/pip install -q --upgrade pip && .venv/bin/pip install -q -r requirements.txt
fi
[ -f .env ] || { echo "❌ Falta .env (copiá .env.example y completalo)"; exit 1; }

# 2) cerrar instancias abiertas a mano (./run.sh) de ESTA carpeta: dos bots con el mismo token se pisan
for pid in $(pgrep -f -- "-m app.main" || true); do
  if [ "$(readlink -f /proc/$pid/cwd 2>/dev/null)" = "$DIR" ] && \
     ! systemctl --user show couple-memory -p MainPID --value 2>/dev/null | grep -qx "$pid"; then
    echo "⏹  Cerrando instancia manual (PID $pid)"
    kill "$pid" 2>/dev/null || true
  fi
done
sleep 2

# 3) unidad con la ruta real de esta carpeta
mkdir -p "$UNIT_DIR"
sed -e "s#^WorkingDirectory=.*#WorkingDirectory=$DIR#" \
    -e "s#^ExecStart=.*#ExecStart=$DIR/.venv/bin/python -m app.main#" \
    couple-memory.service > "$UNIT_DIR/couple-memory.service"
systemctl --user daemon-reload
systemctl --user enable couple-memory.service
systemctl --user restart couple-memory.service

# 4) que arranque al prender la PC aunque no inicies sesión
if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]; then
  echo "🔑 Activando arranque sin sesión (puede pedir tu contraseña)…"
  loginctl enable-linger "$USER" || sudo loginctl enable-linger "$USER"
fi

sleep 5
echo
systemctl --user --no-pager status couple-memory.service | head -12 || true
echo
journalctl --user -u couple-memory.service -n 15 --no-pager -o cat || true
echo
echo "✅ Listo. Logs en vivo:  journalctl --user -u couple-memory -f"
echo "   Si usás ProcMon:      systemctl --user restart procmon"

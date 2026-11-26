#!/usr/bin/env bash
# Lanza LearnHarness (versión web, modo desarrollo) con tus datos y credenciales.
#
#   ./lanzar.sh
#
# Datos y claves se leen de DATA_ROOT, que por defecto es la copia
#   ~/pruebas/learnharness-datos-copia   (con data/ y auth.json dentro).
# Para usar los datos REALES de la app instalada (ciérrala antes):
#   DATA_ROOT="$HOME/Library/Application Support/LearnHarness" ./lanzar.sh
# Otro puerto:  PORT=3001 ./lanzar.sh      Se detiene con Ctrl+C.
#
# Este script no contiene claves: solo rutas. Los datos viven fuera del repo.

set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_ROOT="${DATA_ROOT:-$HOME/pruebas/learnharness-datos-copia}"
PORT="${PORT:-3000}"

export LH_DATA_DIR="$DATA_ROOT/data"
export LH_AUTH_FILE="$DATA_ROOT/auth.json"

[ -d "$LH_DATA_DIR" ] || { echo "No encuentro la carpeta de datos: $LH_DATA_DIR"; echo "Define DATA_ROOT apuntando a una carpeta con data/ y auth.json."; exit 1; }
if lsof -i ":$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
	echo "El puerto $PORT ya está en uso (¿ya hay un LearnHarness corriendo?)."
	exit 1
fi
if [ "$DATA_ROOT" = "$HOME/Library/Application Support/LearnHarness" ] && pgrep -x LearnHarness >/dev/null 2>&1; then
	echo "La app instalada está abierta y usa esos mismos datos. Ciérrala primero."
	exit 1
fi

cd "$REPO" || exit 1
if [ ! -d node_modules ]; then
	echo "Primera vez: instalando dependencias..."
	npm ci && npm run plugins:setup || exit 1
fi

echo "Datos:  $LH_DATA_DIR"
echo "Claves: $LH_AUTH_FILE"
echo "Abre:   http://localhost:$PORT"
exec npm run dev -- -p "$PORT"

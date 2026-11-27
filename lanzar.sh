#!/usr/bin/env bash
# Lanza LearnHarness (versión web) con tus datos y credenciales, como una aplicación.
#
#   ./lanzar.sh              # producción: compila solo si el código cambió, luego arranca al instante
#   ./lanzar.sh --rebuild    # fuerza volver a compilar
#   ./lanzar.sh --dev        # modo desarrollo (compila cada pantalla al abrirla; para programar)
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
MODE=prod
REBUILD=0
for arg in "$@"; do
	case "$arg" in
		--dev) MODE=dev ;;
		--rebuild) REBUILD=1 ;;
		-h|--help) sed -n '2,15p' "${BASH_SOURCE[0]}"; exit 0 ;;
		*) echo "Opción desconocida: $arg (usa --dev, --rebuild o --help)"; exit 1 ;;
	esac
done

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

if [ "$MODE" = dev ]; then
	exec npm run dev -- -p "$PORT"
fi

# Huella del código: commit + cambios sin commitear + archivos nuevos. Si no cambió
# desde el último build, no hace falta volver a compilar. next-env.d.ts se excluye:
# Next lo reescribe en cada build/dev, así que contarlo haría recompilar siempre.
stamp() {
	{
		git rev-parse HEAD 2>/dev/null
		git diff HEAD -- . ':(exclude)next-env.d.ts' 2>/dev/null
		git ls-files --others --exclude-standard 2>/dev/null | sort | while IFS= read -r f; do shasum "$f" 2>/dev/null; done
	} | shasum | cut -d' ' -f1
}
CURRENT="$(stamp)"
if [ "$REBUILD" -eq 1 ] || [ ! -f .next/BUILD_ID ] || [ "$(cat .next/.lanzar-stamp 2>/dev/null)" != "$CURRENT" ]; then
	echo "Compilando (solo hace falta cuando cambia el código; puede tardar un par de minutos)..."
	# Sin las variables de datos: compilar no debe tocar tus datos.
	env -u LH_DATA_DIR -u LH_AUTH_FILE npm run build || { echo "Falló la compilación."; exit 1; }
	echo "$CURRENT" > .next/.lanzar-stamp
else
	echo "Compilación al día."
fi
exec npm start -- -p "$PORT"

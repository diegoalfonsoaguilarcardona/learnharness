#!/usr/bin/env bash
# Lanza LearnHarness (versión web) con tus datos y credenciales, como una aplicación.
#
#   ./lanzar.sh              # producción: compila solo si el código cambió, luego arranca al instante
#   ./lanzar.sh --rebuild    # fuerza volver a compilar
#   ./lanzar.sh --dev        # modo desarrollo (compila cada pantalla al abrirla; para programar)
#   ./lanzar.sh --simular    # no ejecuta nada: solo dice qué haría
#
# Datos y claves se leen de DATA_ROOT, que por defecto es la copia
#   ~/pruebas/learnharness-datos-copia   (con data/ y auth.json dentro).
# Para usar los datos REALES de la app instalada (ciérrala antes):
#   DATA_ROOT="$HOME/Library/Application Support/LearnHarness" ./lanzar.sh
# Otro puerto:  PORT=3001 ./lanzar.sh      Se detiene con Ctrl+C (si el servidor se cuelga, lo fuerza a los ~3 s).
#
# Espacio en disco: en producción, lo que SOLO sirve para compilar se genera cuando
# hace falta y se borra antes de lanzar (cachés de compilación, copia "standalone",
# caché del modo desarrollo y dependencias de los plugins). Si no hay que compilar,
# esas carpetas quedan vacías/ausentes. Este script no contiene claves: solo rutas.

set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_ROOT="${DATA_ROOT:-$HOME/pruebas/learnharness-datos-copia}"
PORT="${PORT:-3000}"
MODE=prod
REBUILD=0
SIMULAR=0
for arg in "$@"; do
	case "$arg" in
		--dev) MODE=dev ;;
		--rebuild) REBUILD=1 ;;
		--simular) SIMULAR=1 ;;
		-h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}"; exit 0 ;;
		*) echo "Opción desconocida: $arg (usa --dev, --rebuild, --simular o --help)"; exit 1 ;;
	esac
done

# Ejecuta, o solo cuenta lo que haría con --simular.
run() {
	if [ "$SIMULAR" -eq 1 ]; then echo "  [simulado] $*"; return 0; fi
	"$@"
}

export LH_DATA_DIR="$DATA_ROOT/data"
export LH_AUTH_FILE="$DATA_ROOT/auth.json"

[ -d "$LH_DATA_DIR" ] || { echo "No encuentro la carpeta de datos: $LH_DATA_DIR"; echo "Define DATA_ROOT apuntando a una carpeta con data/ y auth.json."; exit 1; }
if [ "$SIMULAR" -eq 0 ] && lsof -i ":$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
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
	run npm ci && run npm run plugins:setup || exit 1
fi

# ¿Faltan las dependencias de algún plugin? Solo hacen falta para compilar.
plugins_sin_dependencias() {
	local d
	for d in plugins/*/; do
		[ -f "${d}package.json" ] && [ ! -d "${d}node_modules" ] && return 0
	done
	return 1
}

# Borra lo que solo sirve para compilar. Rutas fijas dentro del repo, nunca datos.
limpiar() {
	local quitar=(".next/cache" ".next/standalone")
	[ "$MODE" = prod ] && quitar+=(".next/dev")
	local d
	[ "$MODE" = prod ] && for d in plugins/*/node_modules; do [ -d "$d" ] && quitar+=("$d"); done
	local existentes=() p
	for p in "${quitar[@]}"; do [ -e "$p" ] && existentes+=("$p"); done
	[ "${#existentes[@]}" -eq 0 ] && return 0
	echo "Liberando espacio (solo se usa para compilar): $(du -shc "${existentes[@]}" 2>/dev/null | tail -1 | cut -f1)"
	run rm -rf "${existentes[@]}"
}

echo "Datos:  $LH_DATA_DIR"
echo "Claves: $LH_AUTH_FILE"
echo "Abre:   http://localhost:$PORT"

if [ "$MODE" = dev ]; then
	if plugins_sin_dependencias; then
		echo "Instalando dependencias de los plugins (el modo desarrollo las necesita)..."
		run npm run plugins:setup || exit 1
	fi
	run exec npm run dev -- -p "$PORT"
	exit 0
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
	echo "Compilando (solo hace falta cuando cambia el código; puede tardar unos minutos)..."
	if plugins_sin_dependencias; then
		echo "Instalando dependencias de los plugins (solo para compilar; se borran después)..."
		run npm run plugins:setup || { echo "Falló la instalación de las dependencias de los plugins (¿sin internet?)."; exit 1; }
	fi
	# Sin las variables de datos: compilar no debe tocar tus datos.
	run env -u LH_DATA_DIR -u LH_AUTH_FILE npm run build || { echo "Falló la compilación."; exit 1; }
	[ "$SIMULAR" -eq 1 ] || echo "$CURRENT" > .next/.lanzar-stamp
else
	echo "Compilación al día."
fi

limpiar
# Al terminar (Ctrl+C), borra también lo que el servidor haya podido escribir en la caché.
trap 'limpiar' EXIT

# Next espera a que se cierren TODAS las conexiones antes de salir, y la app mantiene
# una abierta en el navegador (los avisos en vivo): con Ctrl+C a secas puede quedarse
# colgado. Aquí se le pide salir y, si en ~3 s no lo hace, se fuerza.
servir() {
	npm start -- -p "$PORT" &
	local pid=$!
	parar() {
		trap '' INT TERM
		kill -TERM "$pid" 2>/dev/null
		local i
		for i in 1 2 3 4 5 6; do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done
		pkill -KILL -P "$pid" 2>/dev/null   # el servidor es hijo de npm
		kill -KILL "$pid" 2>/dev/null
	}
	trap parar INT TERM
	wait "$pid"
}

if [ "$SIMULAR" -eq 1 ]; then
	echo "  [simulado] npm start -- -p $PORT"
else
	servir
fi

# Plan: Oratio como proveedor de dictado + Agente Amigable con voz

## Contexto

learnharness solo dicta con Deepgram (código acoplado en `components/dictation.tsx`, sin abstracción) y no tiene TTS. Oratio es un servicio propio de transcripción: servidor en Vercel (`POST /api/whisper`, Bearer token, OpenAI whisper-1) o whisper.cpp local (`POST /inference`, por defecto `http://127.0.0.1:2022`).

Objetivos:

1. Dictar dentro de la app con Oratio (nube o local).
2. Un **Agente Amigable**: al cerrar cada ronda toma lo que generó el tutor (texto, preguntas, artefactos/apps) y produce un texto corto, semánticamente denso, pensado para TTS. Se reproduce solo, para tener una conversación tipo walkie-talkie.

## Decisiones tomadas

- Todo en el **núcleo** del repo (no como plugin).
- Oratio es **un proveedor con 2 modos**: Servidor (URL + token) o Local (URL de whisper.cpp). La llamada la hace el servidor de learnharness: no hay CORS y el token nunca llega al navegador.
- Audio para Oratio: **MediaRecorder webm/opus ~32 kbps, troceado cada ~8 min** (límite de 4.5 MB de Vercel). Los trozos se transcriben en orden y se unen.
- Agente amigable: **automático + autoplay** con "modo tutor" activable. Si empiezas a dictar, el audio se corta.
- Modelo: **slot cheap** por defecto, con un rol nuevo `friendlyAgent` en `BACKGROUND_MODEL_ROLES` para cambiarlo.
- Resumen: **idioma de la lección, ~40–80 palabras**, sin markdown ni código, y sin revelar respuestas correctas.
- TTS por oleadas. Oleada 1: **voces de macOS (Web Speech), Kokoro local, Gemini TTS**. Oleada 2 (fuera de este plan): ElevenLabs, Google Cloud, Azure.

## Hitos

Son 3, y cada uno se puede comprobar a mano. El avance se marca en `tareas.md`.

### Hito 1 — Dicto con Oratio (servidor y local)

**Cómo lo compruebo:**
- En Settings → Proveedores → Dictado elijo Oratio / Servidor, pego URL y token, dicto con Mod+D y el texto aparece en el composer.
- Cambio a Local con `whisper-server` corriendo y funciona igual.
- Un dictado de más de 10 minutos también funciona.

**Piezas:**
- Tipo `DictationProvider = "deepgram" | "oratio"` y ajustes `provider` y `oratio: { mode, serverUrl, localUrl }` (`src/core/dictation.ts`, `src/core/settings.ts`, `src/server/settings-body.ts`).
- Clave `ORATIO_API_TOKEN` en `src/core/auth-keys.ts`.
- Ruta `app/api/stt/oratio/route.ts`: recibe un trozo de audio, reenvía a `/api/whisper` (Bearer) o `/inference`, devuelve `{ text }`. Errores claros: sin token, local inalcanzable, pista de `--convert`.
- Refactor de `components/dictation.tsx` con una interfaz `DictationTransport`. El código actual pasa a un transport Deepgram sin cambiar su comportamiento y se añade el transport Oratio. La firma pública de `useDictation` no cambia.
- UI de proveedor, modo, URLs y token en `components/settings/keys-section.tsx`.
- Tests y docs (`docs/getting-started.md`, `docs/development.md`).

### Hito 2 — El tutor me habla (voces de macOS)

**Cómo lo compruebo:**
- Activo "Modo tutor" en la sesión.
- Al terminar cada ronda aparece una tarjeta "Tutor" con un resumen corto y suena con una voz del sistema.
- La tarjeta tiene play, pausa y repetir.
- Si pulso Mod+D mientras habla, se calla.
- El resumen no revela la respuesta de los quiz.

**Piezas:**
- `src/core/friendly-summary.ts`: arma la entrada de la ronda (texto, preguntas sin `correctAnswer` ni `explanation`, artefactos por título y notas, problemas de práctica).
- `src/agent/friendly-agent.ts` y prompt `src/agent/prompts/friendly/01-*.md`, calcados de `streamSideAnswer` (`src/agent/side-chat.ts`).
- Rol `friendlyAgent` en `BACKGROUND_MODEL_ROLES` y su resolución en `src/core/settings-resolution.ts`.
- Servicio `src/server/friendly-agent.ts`, disparado en el cierre de la ronda en `src/server/chat-handler.ts`, junto a `triggerExtraction`. Guarda un marcador `friendly-summary` y emite un evento al stream. Ese marcador no debe entrar al contexto del tutor.
- Sección de ajustes `voice` (modo tutor, proveedor TTS, velocidad) y toggle "Modo tutor" en la barra de la sesión.
- Cliente: `components/tts/` con `TtsPlayer { speak, stop }` sobre `speechSynthesis`, tarjeta `components/friendly-summary-card.tsx`, autoplay y corte al dictar (`useDictationActive`).
- Tests.

### Hito 3 — Voces mejores: Kokoro local y Gemini

**Cómo lo compruebo:**
- En Settings → Voz elijo Kokoro (con su servidor local corriendo) o Gemini (con API key) y pulso "Probar voz": suena.
- El siguiente resumen de ronda usa esa voz.
- Si el proveedor falla, cae a la voz del sistema con un aviso.

**Piezas:**
- Ruta `app/api/tts/route.ts` con adaptadores Kokoro (endpoint compatible con OpenAI `/v1/audio/speech`, por defecto `http://127.0.0.1:8880`) y Gemini (modelo TTS vigente: verificar nombre y precio al implementar).
- `TtsPlayer` remoto, selector de voz, botón "Probar voz" y fallback a la voz del sistema.
- Tests y docs (cómo levantar Kokoro).

## Verificación general

En cada hito: `npm test`, `npm run typecheck`, `npm run lint` y `npm run build`, más la comprobación manual del hito en la app. Una rama por hito; commits solo cuando se pidan.

Antes de tocar código de Next.js hay que leer la guía correspondiente en `node_modules/next/dist/docs/` (ver `AGENTS.md`).

# Tareas: Agente Amigable + Oratio

Se marca cada tarea al terminarla. Detalle de cada hito en [plan.md](./plan.md).

## Hito 1 — Dicto con Oratio (servidor y local)

**Comprobación:** elijo Oratio (servidor y luego local), dicto con Mod+D y el texto aparece en el composer; un dictado de más de 10 min también funciona.

- [x] Leer la guía de route handlers en `node_modules/next/dist/docs/`
- [x] `DictationProvider` y ajustes `provider` y `oratio` en `src/core/dictation.ts` y `src/core/settings.ts` (defaults y sanitizado; URL por defecto del servidor: https://oratio-xi.vercel.app)
- [x] Parser `parseDictationProviderSettingsBody` y sección nueva `dictationProvider` (decisión: sección propia, porque el PUT reemplaza la sección completa y el idioma la borraría) en `src/server/settings-body.ts`
- [x] Clave `ORATIO_API_TOKEN` en `src/core/auth-keys.ts`
- [x] Ruta `app/api/stt/oratio/route.ts` (modo servidor: `/api/whisper` con Bearer)
- [x] Ruta Oratio, modo local: `/inference` (verbose_json, language, temperature=0)
- [x] Errores claros: sin token, local inalcanzable, pista de `--convert`
- [x] Interfaz `DictationTransport` en `components/dictation.tsx`
- [x] Mover el código actual a un transport Deepgram sin cambiar su comportamiento
- [x] Transport Oratio: MediaRecorder opus, rotación cada ~8 min, subida en orden, unión con `joinDictation`, nivel de audio
- [x] UI en `components/settings/keys-section.tsx`: proveedor, modo, URLs, token
- [x] Tests de la ruta (servidor, local, errores)
- [x] Test del transport Oratio (rotación y unión) y regresión de Deepgram
- [x] Docs: `docs/getting-started.md` y `docs/development.md`
- [x] `npm test`, `typecheck`, `lint` y `build` en verde (suite: 5346/5351; los 3 fallos —`passive-tooltip`, `plugin-document-proxy`, `subscription-auth`— ocurren también sin estos cambios; los tests de SDK/plugins necesitan `--test-concurrency=1` o fallan por tiempo)
- [ ] Comprobación manual del hito

## Hito 2 — El tutor me habla (voces de macOS)

**Comprobación:** con "Modo tutor" activo, al terminar cada ronda aparece la tarjeta "Tutor", suena con una voz del sistema, se corta al dictar y no revela respuestas de los quiz.

- [x] `src/core/tutor-voice.ts` (antes `friendly-summary.ts`): entrada de la ronda sin `correctAnswer` ni `explanation`
- [x] Prompt `src/agent/prompts/friendly/00-base.md` (idioma de la lección, 40–80 palabras, sin markdown)
- [x] `src/agent/friendly-agent.ts` (una llamada sin herramientas, calcada de `streamSideAnswer`)
- [x] Rol `friendlyAgent` en `BACKGROUND_MODEL_ROLES` y resolución en `src/core/settings-resolution.ts`
- [x] Servicio `src/server/tutor-voice.ts` disparado en `src/server/chat-handler.ts` (no bloquea la ronda)
- [x] Decisión: resúmenes en archivo aparte por chat (`data/tutor-voice/<chat>.json`), NO como marcador del chat; evento `tutor-voice-changed` y ruta GET `/api/chats/:id/tutor-voice`. Respeta el permiso de uso en segundo plano de las suscripciones
- [x] Sección de ajustes `voice` con solo `tutorMode` (el proveedor TTS llega en el Hito 3; velocidad y selector de voz quedan fuera: sin UI, se elige la mejor voz instalada para el idioma)
- [x] Toggle "Modo tutor" en la franja sobre el cuadro de texto (decisión: franja fija, no tarjeta en la conversación)
- [x] `components/tts/`: `TtsPlayer { speak, stop }` con `speechSynthesis` y voces filtradas por idioma
- [x] `components/tutor-voice.tsx` (franja `TutorStrip`) con play, pausa, repetir y stop; montada en el dock de `components/chat.tsx`
- [x] Autoplay del último resumen y corte al activarse el dictado
- [x] Tests: builder (sin fugas de respuestas), servicio con engine falso, tarjeta/autoplay/corte
- [x] `npm test`, `typecheck`, `lint` y `build` en verde (suite: 5613/5620; los 3 fallos —`passive-tooltip`, forced-clone y main loader— son preexistentes; la referencia de la API de plugins se regeneró por el evento nuevo)
- [x] Decisión (Diego): el modelo del resumen usa el slot Cheap, sin selector propio. El proyecto original no muestra modelos por rol en Settings ("slots only"); para otro modelo, `agent.models.friendlyAgent` en `settings.json`
- [x] Comprobación manual del hito (Diego, 2026-11-27: funciona; la voz de macOS no es la más agradable, de ahí el Hito 3)

## Hito 3 — Voces mejores: Kokoro local y Gemini

**Comprobación:** en Settings → Voz elijo Kokoro o Gemini, pulso "Probar voz" y suena; el siguiente resumen usa esa voz; si falla, cae a la voz del sistema con aviso.

- [x] Verificar modelo TTS vigente de Gemini y su precio (docs oficiales, 2026-11-27: `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`; el precio sube el 2027-01-01)
- [x] Ruta `app/api/tts/route.ts` con adaptador Kokoro (`/v1/audio/speech`)
- [x] Adaptador Gemini (PCM a WAV) y clave de API (reusar la de Google si ya existe)
- [x] `TtsPlayer` remoto (fetch + `Audio`)
- [x] Settings → Providers → Tutor voice: proveedor, URL/voz de Kokoro, modelo/voz de Gemini (defecto Sulafat, decisión de Diego) y botón "Test voice"
- [x] Fallback a la voz del sistema con aviso
- [x] Tests de la ruta con fetch falso
- [x] Docs: cómo levantar Kokoro local
- [x] `npm test`, `typecheck`, `lint` y `build` en verde (suite: 5651 tests; los 3 fallos preexistentes de siempre; los tests de SDK/plugins pasan con `--test-concurrency=1`)
- [ ] Comprobación manual del hito. Pendiente de Diego: probar Kokoro con un servidor real y Gemini con una clave real (la petición a Gemini solo se probó con respuestas simuladas; si la API rechaza `voiceConfig.voice`, el código reintenta con el formato antiguo)

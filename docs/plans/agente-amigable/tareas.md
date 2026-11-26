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

- [ ] `src/core/friendly-summary.ts`: entrada de la ronda sin `correctAnswer` ni `explanation`
- [ ] Prompt `src/agent/prompts/friendly/01-*.md` (idioma de la lección, 40–80 palabras, sin markdown)
- [ ] `src/agent/friendly-agent.ts` (una llamada sin herramientas, calcada de `streamSideAnswer`)
- [ ] Rol `friendlyAgent` en `BACKGROUND_MODEL_ROLES` y resolución en `src/core/settings-resolution.ts`
- [ ] Servicio `src/server/friendly-agent.ts` disparado en `src/server/chat-handler.ts` (no bloquea la ronda)
- [ ] Marcador `friendly-summary` y evento al stream; confirmar que no entra al contexto del tutor
- [ ] Sección de ajustes `voice` (modo tutor, proveedor TTS, velocidad)
- [ ] Toggle "Modo tutor" en la barra de la sesión
- [ ] `components/tts/`: `TtsPlayer { speak, stop }` con `speechSynthesis` y voces filtradas por idioma
- [ ] `components/friendly-summary-card.tsx` con play, pausa y repetir; render desde `src/core/view.ts`
- [ ] Autoplay del último resumen y corte al activarse el dictado
- [ ] Tests: builder (sin fugas de respuestas), servicio con engine falso, tarjeta/autoplay/corte
- [ ] `npm test`, `typecheck`, `lint` y `build` en verde
- [ ] Comprobación manual del hito

## Hito 3 — Voces mejores: Kokoro local y Gemini

**Comprobación:** en Settings → Voz elijo Kokoro o Gemini, pulso "Probar voz" y suena; el siguiente resumen usa esa voz; si falla, cae a la voz del sistema con aviso.

- [ ] Verificar modelo TTS vigente de Gemini y su precio
- [ ] Ruta `app/api/tts/route.ts` con adaptador Kokoro (`/v1/audio/speech`)
- [ ] Adaptador Gemini (PCM a WAV) y clave de API (reusar la de Google si ya existe)
- [ ] `TtsPlayer` remoto (fetch + `Audio`)
- [ ] Selector de voz y botón "Probar voz" en Settings
- [ ] Fallback a la voz del sistema con aviso
- [ ] Tests de la ruta con fetch falso
- [ ] Docs: cómo levantar Kokoro local
- [ ] `npm test`, `typecheck`, `lint` y `build` en verde
- [ ] Comprobación manual del hito

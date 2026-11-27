/**
 * Text-to-speech providers for the tutor voice (Hito 3) — the pure core.
 *
 *   system  the OS voices (Web Speech) — zero setup, the default
 *   kokoro  a local Kokoro-FastAPI server (OpenAI-style /v1/audio/speech)
 *   gemini  Google's Gemini TTS (cloud, needs the Google key)
 *
 * Remote providers are called through OUR server (/api/tts), so keys never reach
 * the browser and there is no CORS. Everything here is I/O-free.
 */

export const TTS_PROVIDERS = ["system", "kokoro", "gemini"] as const;
export type TtsProvider = (typeof TTS_PROVIDERS)[number];

export function isTtsProvider(value: unknown): value is TtsProvider {
	return TTS_PROVIDERS.includes(value as TtsProvider);
}

/** Kokoro-FastAPI's documented default port. */
export const DEFAULT_KOKORO_URL = "http://127.0.0.1:8880";

/** Current Gemini TTS model per Google's docs (Nov 2026); the older 3.1/2.5
 *  previews are superseded. Editable in Settings because model ids churn. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash-tts";
export const DEFAULT_GEMINI_VOICE = "Sulafat"; // "Warm"
/** The Google (Gemini) key's id — the same provider key the model picker uses. */
export const GEMINI_KEY_ID = "GEMINI_API_KEY";

/** Gemini's 30 curated prebuilt voices (language-agnostic). */
export const GEMINI_VOICES = [
	"Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Aoede", "Sulafat", "Orus", "Callirrhoe",
	"Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia",
	"Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager",
] as const;

/**
 * The language the tutor speaks: the learner's DICTATION language (the one they
 * work in), never the browser's UI language, which is often English. "multi" and
 * unknown fall back to `fallback` (the browser's, as a last resort).
 */
export function lessonLanguage(dictationLanguage: string | undefined, fallback?: string): string | undefined {
	return dictationLanguage && dictationLanguage !== "multi" ? dictationLanguage : fallback;
}

/** A tutor summary is ~40-80 words; this caps what /api/tts will synthesize. */
export const TTS_MAX_CHARS = 2000;

/** Kokoro voice ids start with a language letter and a gender letter (af_heart). */
const KOKORO_LANG_PREFIX: Readonly<Record<string, string>> = {
	en: "a", es: "e", fr: "f", hi: "h", it: "i", ja: "j", pt: "p", zh: "z",
};

/**
 * Pick a Kokoro voice for a language from the server's own voice list: the
 * language letter decides, a female voice is preferred, and for English the
 * well-known "af_heart" wins when present. undefined = Kokoro has no voice for
 * that language (the caller falls back to the system voice).
 */
export function kokoroVoiceFor(voices: readonly string[], lang?: string): string | undefined {
	const base = (lang ?? "en").toLowerCase().replace("_", "-").split("-")[0]!;
	const prefix = KOKORO_LANG_PREFIX[base];
	if (!prefix) return undefined;
	const candidates = voices.filter((v) => v.startsWith(prefix));
	if (candidates.length === 0) return undefined;
	if (base === "en" && candidates.includes("af_heart")) return "af_heart";
	return candidates.find((v) => v[1] === "f") ?? candidates[0];
}

/** Wrap raw 16-bit little-endian PCM in a WAV header (Gemini's streaming/L16 audio). */
export function pcmToWav(pcm: Uint8Array, sampleRate = 24_000, channels = 1): Uint8Array {
	const bytesPerSample = 2;
	const header = new ArrayBuffer(44);
	const v = new DataView(header);
	const text = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i)); };
	text(0, "RIFF");
	v.setUint32(4, 36 + pcm.byteLength, true);
	text(8, "WAVE");
	text(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true); // PCM
	v.setUint16(22, channels, true);
	v.setUint32(24, sampleRate, true);
	v.setUint32(28, sampleRate * channels * bytesPerSample, true);
	v.setUint16(32, channels * bytesPerSample, true);
	v.setUint16(34, bytesPerSample * 8, true);
	text(36, "data");
	v.setUint32(40, pcm.byteLength, true);
	const out = new Uint8Array(44 + pcm.byteLength);
	out.set(new Uint8Array(header), 0);
	out.set(pcm, 44);
	return out;
}

export const KOKORO_VOICE_PATTERN = /^[A-Za-z0-9_+-]{1,64}$/;
export const GEMINI_VOICE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const GEMINI_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** A system voice is named by the OS ("Paulina", "Diego (Enhanced)"): any printable text. */
export const SYSTEM_VOICE_PATTERN = /^[^\u0000-\u001f]{1,120}$/;

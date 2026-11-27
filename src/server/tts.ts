/**
 * Remote text-to-speech for the tutor voice: a local Kokoro-FastAPI server or
 * Google's Gemini TTS. The browser asks OUR route (/api/tts), which calls the
 * provider — the Google key never reaches the page and there is no CORS. Pure of
 * Next/env: callers inject fetch, the resolved settings and the key, so it is
 * testable without a network.
 */
import type { EffectiveSettings } from "../core/settings-resolution.ts";
import { TTS_MAX_CHARS, kokoroVoiceFor, pcmToWav } from "../core/tts.ts";

export type TtsConfig = EffectiveSettings["tts"];

export type TtsResult =
	| { ok: true; audio: Uint8Array; contentType: string }
	| { ok: false; status: number; message: string };

export const GEMINI_NEEDS_KEY = "Gemini voice needs a Google (Gemini) API key — add it in Settings → Providers";

const KOKORO_TIMEOUT_MS = 120_000;
const GEMINI_TIMEOUT_MS = 60_000;
/** Used only when Kokoro's voice list can't be read; a wrong guess fails with Kokoro's own error. */
const KOKORO_FALLBACK_VOICES = ["af_heart", "ef_dora", "ff_siwis", "if_sara", "pf_dora", "hf_alpha", "jf_alpha", "zf_xiaobei"];

function kokoroUnreachable(url: string): string {
	return `Kokoro server unreachable at ${url} — start it (docker run -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu)`;
}

/** The ids of the voices a Kokoro-FastAPI server offers, or null when unreadable. */
export async function listKokoroVoices(url: string, fetchImpl: typeof fetch = fetch): Promise<string[] | null> {
	try {
		const res = await fetchImpl(`${url}/v1/audio/voices`, { signal: AbortSignal.timeout(5_000) });
		if (!res.ok) return null;
		const body = (await res.json()) as unknown;
		const list = Array.isArray(body) ? body : (body as { voices?: unknown })?.voices;
		return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : null;
	} catch {
		return null;
	}
}

async function errorDetail(res: Response): Promise<string> {
	const text = await res.text().catch(() => "");
	try {
		const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; detail?: unknown; message?: unknown };
		const inner = typeof parsed.error === "string" ? parsed.error : parsed.error?.message ?? parsed.detail ?? parsed.message;
		if (typeof inner === "string") return inner.slice(0, 200);
	} catch { /* not JSON */ }
	return text.slice(0, 200);
}

async function synthesizeKokoro(text: string, lang: string | undefined, config: TtsConfig, fetchImpl: typeof fetch): Promise<TtsResult> {
	const { url } = config.kokoro;
	let voice = config.kokoro.voice;
	if (!voice) {
		const voices = (await listKokoroVoices(url, fetchImpl)) ?? KOKORO_FALLBACK_VOICES;
		const picked = kokoroVoiceFor(voices, lang);
		if (!picked) return { ok: false, status: 422, message: `Kokoro has no voice for "${lang ?? "this language"}"` };
		voice = picked;
	}
	let res: Response;
	try {
		res = await fetchImpl(`${url}/v1/audio/speech`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: "kokoro", input: text, voice, response_format: "mp3" }),
			signal: AbortSignal.timeout(KOKORO_TIMEOUT_MS),
		});
	} catch {
		return { ok: false, status: 502, message: kokoroUnreachable(url) };
	}
	if (!res.ok) return { ok: false, status: 502, message: `Kokoro failed (${res.status}): ${await errorDetail(res)}` };
	const audio = new Uint8Array(await res.arrayBuffer());
	if (audio.byteLength === 0) return { ok: false, status: 502, message: "Kokoro returned no audio" };
	return { ok: true, audio, contentType: res.headers.get("content-type") ?? "audio/mpeg" };
}

function decodeBase64(data: string): Uint8Array {
	return new Uint8Array(Buffer.from(data, "base64"));
}

/** Gemini's inline audio: WAV passes through; raw L16/PCM is wrapped in a WAV header. */
function geminiAudio(inline: { data?: unknown; mimeType?: unknown } | undefined): TtsResult {
	if (!inline || typeof inline.data !== "string" || !inline.data) return { ok: false, status: 502, message: "Gemini returned no audio" };
	const bytes = decodeBase64(inline.data);
	const mime = typeof inline.mimeType === "string" ? inline.mimeType.toLowerCase() : "";
	const isWav = mime.includes("wav") || (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF");
	if (isWav) return { ok: true, audio: bytes, contentType: "audio/wav" };
	const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24_000);
	return { ok: true, audio: pcmToWav(bytes, Number.isFinite(rate) && rate > 0 ? rate : 24_000), contentType: "audio/wav" };
}

async function synthesizeGemini(text: string, config: TtsConfig, key: string, fetchImpl: typeof fetch): Promise<TtsResult> {
	const { model, voice } = config.gemini;
	const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
	// Google's current docs name the single-speaker voice `voiceConfig.voice`; the
	// older shape was `voiceConfig.prebuiltVoiceConfig.voiceName`. Try the documented
	// one first and retry once with the other if the API rejects the field.
	const bodies = [{ voice }, { prebuiltVoiceConfig: { voiceName: voice } }].map((voiceConfig) => JSON.stringify({
		contents: [{ role: "user", parts: [{ text }] }],
		generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig } },
	}));
	for (let attempt = 0; attempt < bodies.length; attempt++) {
		let res: Response;
		try {
			res = await fetchImpl(url, {
				method: "POST",
				headers: { "Content-Type": "application/json", "x-goog-api-key": key },
				body: bodies[attempt],
				signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
			});
		} catch (error) {
			const timedOut = error instanceof DOMException && error.name === "TimeoutError";
			return { ok: false, status: 502, message: timedOut ? "Gemini timed out" : "Gemini unreachable" };
		}
		if (res.ok) {
			let data: { candidates?: { content?: { parts?: { inlineData?: { data?: unknown; mimeType?: unknown } }[] } }[] };
			try {
				data = (await res.json()) as typeof data;
			} catch {
				return { ok: false, status: 502, message: "Gemini returned an unreadable response" };
			}
			return geminiAudio(data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData);
		}
		const detail = await errorDetail(res);
		if (res.status === 400 && attempt === 0 && /voice|prebuilt|unknown name|invalid json/i.test(detail)) continue;
		if (res.status === 401 || res.status === 403) return { ok: false, status: 502, message: `Gemini rejected the key (${res.status}): ${detail}` };
		if (res.status === 429) return { ok: false, status: 502, message: `Gemini rate limit or quota reached: ${detail}` };
		return { ok: false, status: 502, message: `Gemini failed (${res.status}): ${detail}` };
	}
	return { ok: false, status: 502, message: "Gemini failed" };
}

/** Static readiness for the chosen provider (no network). */
export function ttsConfigError(config: TtsConfig, geminiKey: string | undefined): string | null {
	if (config.provider === "system") return "System voices play in the browser, not through the server";
	if (config.provider === "gemini" && !geminiKey) return GEMINI_NEEDS_KEY;
	return null;
}

/** Synthesize `text` with the configured remote provider. Never throws. */
export async function synthesizeSpeech(args: {
	text: string;
	/** Language of the text (BCP-47 base, "es"); used by Kokoro to pick a voice. */
	lang?: string;
	config: TtsConfig;
	geminiKey: string | undefined;
	fetchImpl?: typeof fetch;
}): Promise<TtsResult> {
	const { text, lang, config, geminiKey, fetchImpl = fetch } = args;
	const trimmed = text.trim();
	if (!trimmed) return { ok: false, status: 400, message: "No text to speak" };
	if (trimmed.length > TTS_MAX_CHARS) return { ok: false, status: 413, message: `Text is longer than ${TTS_MAX_CHARS} characters` };
	const configError = ttsConfigError(config, geminiKey);
	if (configError) return { ok: false, status: config.provider === "system" ? 400 : 503, message: configError };
	return config.provider === "kokoro"
		? synthesizeKokoro(trimmed, lang, config, fetchImpl)
		: synthesizeGemini(trimmed, config, geminiKey!, fetchImpl);
}


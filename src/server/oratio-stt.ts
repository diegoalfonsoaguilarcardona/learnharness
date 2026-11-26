/**
 * Oratio speech-to-text forwarding (dictation provider "oratio").
 *
 * The renderer records opus/webm and posts each chunk to OUR route; this module
 * forwards it to either the hosted Oratio server (`POST <serverUrl>/api/whisper`,
 * Bearer token, OpenAI whisper-1 behind it) or a local whisper.cpp server
 * (`POST <localUrl>/inference`). Going through our server keeps the token out of
 * the browser and sidesteps CORS. Pure of Next/env: callers inject fetch, the
 * resolved settings and the token, so it tests without a network.
 */
import { ORATIO_KEYLESS, whisperLanguage } from "../core/dictation.ts";
import type { EffectiveSettings } from "../core/settings-resolution.ts";

export type OratioConfig = EffectiveSettings["dictationProvider"]["oratio"];

const SERVER_TIMEOUT_MS = 180_000;
const LOCAL_TIMEOUT_MS = 300_000;
const PING_TIMEOUT_MS = 2_000;

export type OratioResult =
	| { ok: true; text: string }
	| { ok: false; status: number; message: string };

/** Static readiness: is there enough configuration to try? (No network.) */
export function oratioConfigError(config: OratioConfig, token: string | undefined): string | null {
	if (config.mode === "server" && (!config.serverUrl || !token)) return ORATIO_KEYLESS;
	if (config.mode === "local" && !config.localUrl) return ORATIO_KEYLESS;
	return null;
}

/** Local mode only: is anything listening? Any HTTP answer counts as reachable. */
export async function pingLocalOratio(localUrl: string, fetchImpl: typeof fetch = fetch): Promise<OratioResult> {
	try {
		await fetchImpl(localUrl, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
		return { ok: true, text: "" };
	} catch {
		return { ok: false, status: 502, message: localUnreachable(localUrl) };
	}
}

function localUnreachable(localUrl: string): string {
	return `Local whisper server unreachable at ${localUrl} — start whisper-server (with --convert)`;
}

/** whisper.cpp breaks lines between segments; dictation wants one flowing line. */
function flatten(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** Transcribe one recorded chunk. Never throws: failures come back as results. */
export async function transcribeWithOratio(args: {
	audio: Blob;
	filename: string;
	/** The dictation language code (Deepgram style); mapped for whisper.cpp only. */
	language: string;
	config: OratioConfig;
	token: string | undefined;
	fetchImpl?: typeof fetch;
}): Promise<OratioResult> {
	const { audio, filename, language, config, token, fetchImpl = fetch } = args;
	const configError = oratioConfigError(config, token);
	if (configError) return { ok: false, status: 503, message: configError };

	const form = new FormData();
	form.append("file", audio, filename);
	let url: string;
	let init: RequestInit;
	if (config.mode === "server") {
		url = `${config.serverUrl}/api/whisper`;
		// The server picks its own model and ignores language; it only takes `file`.
		init = { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(SERVER_TIMEOUT_MS) };
	} else {
		url = `${config.localUrl}/inference`;
		form.append("response_format", "verbose_json");
		form.append("language", whisperLanguage(language));
		form.append("temperature", "0.0");
		init = { method: "POST", body: form, signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) };
	}

	let res: Response;
	try {
		res = await fetchImpl(url, init);
	} catch (error) {
		if (config.mode === "local") return { ok: false, status: 502, message: localUnreachable(config.localUrl) };
		const timedOut = error instanceof DOMException && error.name === "TimeoutError";
		return { ok: false, status: 502, message: timedOut ? "Oratio server timed out" : "Oratio server unreachable" };
	}
	if (!res.ok) {
		const detail = (await res.text().catch(() => "")).slice(0, 200);
		if (res.status === 401) return { ok: false, status: 502, message: "Oratio rejected the token (401)" };
		const hint = config.mode === "local" && /convert|ffmpeg|format/i.test(detail) ? " — start whisper-server with --convert" : "";
		return { ok: false, status: 502, message: `Oratio transcription failed (${res.status}): ${detail}${hint}` };
	}
	let data: { text?: unknown; segments?: unknown };
	try {
		data = (await res.json()) as typeof data;
	} catch {
		return { ok: false, status: 502, message: "Oratio returned an unreadable response" };
	}
	const segments = Array.isArray(data.segments)
		? data.segments.map((s) => (s && typeof (s as { text?: unknown }).text === "string" ? (s as { text: string }).text : ""))
		: [];
	const text = flatten(typeof data.text === "string" ? data.text : segments.join(" "));
	return { ok: true, text };
}

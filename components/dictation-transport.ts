import type { DictationLanguage } from "@/src/core";

/**
 * The seam between the dictation hook (phase, target, deferred transcript,
 * finish/cancel semantics — engine-agnostic) and a speech-to-text engine
 * (mic capture + the wire). A transport instance lives for ONE run: the hook
 * creates it, awaits start(), may call stop() (graceful: let the engine finish
 * the last words) and ALWAYS ends with dispose() (immediate teardown, no more
 * callbacks). Implementations: Deepgram (streaming WebSocket) and Oratio
 * (opus/webm chunks transcribed in batch).
 */
export interface DictationTransportCallbacks {
	/** Capture is live and the engine accepts audio → phase "recording". */
	onReady(): void;
	/** One final piece of transcript (the hook buffers; delivery is deferred). */
	onFinal(text: string): void;
	/** Latest RMS (0..1) for the meter. */
	onLevel(rms: number): void;
	/** The run is over — normally (after stop) or with a user-facing failure. */
	onEnded(error?: string): void;
}

export interface DictationTransport {
	/** Acquire mic + connect. Rejects with a user-facing Error on setup failure.
	 *  Resolves silently when disposed mid-way. */
	start(): Promise<void>;
	/** Graceful stop: mic off, flush remaining finals, then onEnded(). */
	stop(): void;
	/** Immediate teardown. Idempotent; no callbacks fire after it. */
	dispose(): void;
}

export type DictationTransportFactory = (
	callbacks: DictationTransportCallbacks,
	options: { language: DictationLanguage },
) => DictationTransport;

/** The Deepgram key's id in the keys store (the env-var name — the Keys
 *  section's openRow state and the PUT /api/keys/:id seam). */
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";

/** The client-authored KEYLESS line (zero-keys wave, owner 2026-09-25):
 * the token route's raw 503 message is dev-speak ("add it to auth.json
 * (desktop) or .env.local (dev)") — the surface says the short truth
 * instead. Exported for pins; the errored idle button's click recognizes
 * it and deep-links Settings → Keys → the Deepgram row. */
export const DICTATION_KEYLESS = "Dictation needs a Deepgram key";

/** Mic constraints shared by every engine. */
export function acquireMic(): Promise<MediaStream> {
	return navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
	});
}

export function micErrorMessage(e: unknown): string {
	return e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError")
		? "Microphone permission denied"
		: e instanceof Error
			? e.message
			: "mic unavailable";
}

/* Persistent capture graph (mitigation C, owner 2026-09-27): one
 * app-lifetime AudioContext + a module-load memo. Created under the
 * click gesture (autoplay policy) and NEVER closed — per-run nodes
 * (source, worklet) disconnect at teardown instead. */
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;

export function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: 16000 });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((e: unknown) => {
			workletModule = null; // failed load: retry next run
			throw e;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

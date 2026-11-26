import { deepgramListenUrl, type DictationLanguage } from "@/src/core";
import {
	DICTATION_KEYLESS, acquireMic, ensureAudioGraph, micErrorMessage,
	type DictationTransport, type DictationTransportCallbacks,
} from "@/components/dictation-transport";

/**
 * The Deepgram engine: AudioWorklet → linear16 16kHz frames → streaming
 * WebSocket opened DIRECTLY to Deepgram with a short-lived token minted by
 * /api/stt/token (the real key stays server-side). Extracted unchanged from
 * the original useDictation (see its header for the tuning history):
 *   - QUEUE-DON'T-DROP: frames before the socket is OPEN buffer (capped at 256,
 *     oldest dropped) and flush in order on open.
 *   - PARALLEL HANDSHAKE (mic-gated): the socket opens the moment the capture
 *     graph is live, not before.
 *   - WARM TOKEN: pre-minted; a stale-token failure self-heals via the
 *     reconnect-once path, which always mints FRESH.
 *   - stop: mic dies FIRST, then CloseStream, then a 3s safety net.
 */

/** Mint a fresh short-lived token (the route holds the real key
 *  server-side). The keyless 503 (no DEEPGRAM_API_KEY) is the route's ONLY
 *  503 — the raw message is dev-speak, so the error becomes the short
 *  client-authored line (zero-keys wave, owner 2026-09-25). */
async function mintFreshToken(): Promise<string> {
	const res = await fetch("/api/stt/token");
	const data = (await res.json()) as { token?: string; message?: string };
	if (!res.ok || !data.token) {
		if (res.status === 503) throw new Error(DICTATION_KEYLESS);
		throw new Error(data.message ?? `token route ${res.status}`);
	}
	return data.token;
}

/** Warm-token cache (mitigation D, owner 2026-09-27): the click path takes
 *  the cached promise instead of a remote mint. TTL keeps a cached token
 *  from going stale (self-heal anyway: a rejected handshake rides the
 *  reconnect-once path with a FRESH mint); a failed mint resets the cache
 *  so the next call re-mints — the honest error path stays honest.
 *  refresh() re-mints in the background (page mount, run end); its
 *  failures are silently tolerated (a keyless pre-mint just doesn't warm). */
export const WARM_TOKEN_TTL_MS = 3 * 60_000;

export type WarmMinter = { mint: () => Promise<string>; refresh: () => void };

export function createWarmMinter(
	mint: () => Promise<string>,
	now: () => number = Date.now,
	ttlMs: number = WARM_TOKEN_TTL_MS,
): WarmMinter {
	let warm: { p: Promise<string>; at: number } | null = null;
	const m: WarmMinter = {
		mint: () => {
			if (!warm || now() - warm.at > ttlMs) {
				const p = mint().catch((e: unknown) => {
					warm = null; // failed mint: next call re-mints
					throw e;
				});
				warm = { p, at: now() };
			}
			return warm.p;
		},
		refresh: () => {
			warm = null;
			m.mint().catch(() => {}); // background best-effort
		},
	};
	return m;
}

const warmTokens = createWarmMinter(mintFreshToken);

/** Pre-mint the next token (page mount, run end). Only meaningful for Deepgram. */
export function warmDeepgramToken(): void {
	warmTokens.refresh();
}

export function createDeepgramTransport(
	cb: DictationTransportCallbacks,
	{ language }: { language: DictationLanguage },
): DictationTransport {
	let disposed = false;
	let ws: WebSocket | null = null;
	let stream: MediaStream | null = null;
	let source: MediaStreamAudioSourceNode | null = null;
	let worklet: AudioWorkletNode | null = null;
	/** Frames captured before the socket is OPEN (mitigation A). */
	let pending: ArrayBuffer[] = [];
	let safety: ReturnType<typeof setTimeout> | null = null;
	let reconnects = 0;

	function stopCapture() {
		// Mic dies FIRST — no more audio enqueues. The AudioContext stays.
		for (const track of stream?.getTracks() ?? []) track.stop();
		stream = null;
		source?.disconnect();
		source = null;
		worklet?.disconnect();
		worklet = null;
	}

	/** Open the Deepgram socket and wire its messages. */
	function openSocket(token: string) {
		// Minted JWTs authenticate via the "bearer" subprotocol — ["token",
		// jwt] is rejected at the handshake (verified live; "token" is for
		// raw API keys only, as in the owner's pi dictate extension).
		const socket = new WebSocket(deepgramListenUrl(language), ["bearer", token]);
		ws = socket;
		socket.addEventListener("open", () => {
			if (disposed) return;
			// Everything captured during the handshake (or a reconnect gap)
			// goes out now, in order — Deepgram accepts faster-than-realtime sends.
			for (const frame of pending) socket.send(frame);
			pending = [];
			cb.onReady();
		});
		socket.addEventListener("message", (ev) => {
			if (disposed) return;
			let msg: any;
			try {
				msg = JSON.parse(ev.data as string);
			} catch {
				return;
			}
			if (msg.type === "Results") {
				const text: string | undefined = msg.channel?.alternatives?.[0]?.transcript;
				// Only finals stream (interim_results=false).
				if (msg.is_final && text) cb.onFinal(text);
			}
		});
		socket.addEventListener("close", (ev) => {
			if (disposed) return;
			if (ev.code === 1000) {
				// Our own CloseStream landing: finalize now — the stop path's
				// safety net stays as the no-close backstop only.
				cb.onEnded();
				return;
			}
			// Abnormal close mid-run: ONE reconnect with a fresh token.
			if (reconnects < 1) {
				reconnects++;
				mintFreshToken() // always FRESH — a stale warm token is the likely culprit
					.then((t) => {
						if (!disposed) openSocket(t);
					})
					.catch(() => {
						if (!disposed) cb.onEnded("Deepgram reconnect failed");
					});
			} else {
				cb.onEnded(`Deepgram connection lost (${ev.code})`);
			}
		});
	}

	return {
		async start() {
			// The warm token resolves ~instantly; a cold/keyless mint surfaces
			// below. The mic is the long pole and gates everything — the token
			// runs concurrently with it.
			const tokenPromise = warmTokens.mint();
			tokenPromise.catch(() => {}); // surfaced below; no unhandled rejection
			const micPromise = acquireMic();
			try {
				const mic = await micPromise;
				if (disposed) {
					for (const track of mic.getTracks()) track.stop();
					return;
				}
				stream = mic;

				const { ctx, module } = ensureAudioGraph();
				await module;
				if (ctx.state === "suspended") await ctx.resume();
				if (disposed) return;

				const node = new AudioWorkletNode(ctx, "pcm-capture");
				worklet = node;
				node.port.onmessage = (e) => {
					if (disposed) return;
					const msg = e.data as { type: string; rms?: number; buffer?: ArrayBuffer };
					if (msg.type === "level") {
						cb.onLevel(msg.rms ?? 0);
					} else if (msg.type === "audio") {
						if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg.buffer!);
						// Not OPEN yet (handshake or reconnect gap) — queue, capped.
						else {
							pending.push(msg.buffer!);
							if (pending.length > 256) pending.shift();
						}
					}
				};
				const src = ctx.createMediaStreamSource(mic);
				source = src;
				src.connect(node);
				// Pull the graph with silence out (the worklet writes no output) —
				// an unconnected worklet node is never clocked.
				node.connect(ctx.destination);
			} catch (e) {
				if (disposed) return;
				throw new Error(micErrorMessage(e));
			}
			if (disposed) return;
			let token: string;
			try {
				token = await tokenPromise;
			} catch (e) {
				if (disposed) return;
				throw new Error(e instanceof Error ? e.message : "token unavailable");
			}
			if (disposed) return;
			// The handshake fires the moment the graph is live.
			openSocket(token);
		},

		stop() {
			stopCapture();
			if (ws && ws.readyState === WebSocket.OPEN) {
				try {
					ws.send(JSON.stringify({ type: "CloseStream" }));
				} catch {
					cb.onEnded();
					return;
				}
				// Deepgram flushes remaining finals then closes; if it never
				// does, the safety net ends the run anyway (dictate pattern).
				safety = setTimeout(() => {
					if (!disposed) cb.onEnded();
				}, 3000);
			} else {
				cb.onEnded();
			}
		},

		dispose() {
			disposed = true;
			if (safety) {
				clearTimeout(safety);
				safety = null;
			}
			pending = [];
			stopCapture();
			const socket = ws;
			ws = null;
			if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
				try {
					socket.close();
				} catch {}
			}
		},
	};
}

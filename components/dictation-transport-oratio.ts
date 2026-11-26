import { ORATIO_CHUNK_MS, type DictationLanguage } from "@/src/core";
import {
	acquireMic, ensureAudioGraph, micErrorMessage,
	type DictationTransport, type DictationTransportCallbacks,
} from "@/components/dictation-transport";

/**
 * The Oratio engine (batch, not streaming): the mic stream is recorded with
 * MediaRecorder as opus/webm (~32 kbps, the format Oratio's own web app sends)
 * and each chunk is transcribed through POST /api/stt/oratio, which forwards to
 * the hosted server or a local whisper.cpp (the token never reaches the
 * browser). Because Vercel caps request bodies at 4.5 MB, the recorder rotates
 * every ORATIO_CHUNK_MS: each chunk is a standalone playable file, uploaded
 * strictly in order, and the texts reach the hook as consecutive finals — so a
 * dictation has no length limit. Text appears when the run ends (the hook's
 * deferred transcript), same as Deepgram.
 *
 * The level meter reuses the shared AudioWorklet graph (its audio frames are
 * ignored); only the "level" messages matter here.
 */

const BITS_PER_SECOND = 32_000;
/** A chunk's upload must not hang the "stopping" spinner forever. */
const UPLOAD_TIMEOUT_MS = 6 * 60_000;

function pickMime(): string | undefined {
	const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
	return typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported
		? undefined
		: candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

/** whisper picks the decoder from the extension: name the file after its real container. */
export function chunkFilename(type: string): string {
	if (type.includes("mp4")) return "audio.m4a";
	if (type.includes("ogg")) return "audio.ogg";
	return "audio.webm";
}

async function failureMessage(res: Response): Promise<string> {
	const data = (await res.json().catch(() => null)) as { message?: string } | null;
	return data?.message ?? `Oratio route ${res.status}`;
}

export function createOratioTransport(
	cb: DictationTransportCallbacks,
	{ language }: { language: DictationLanguage },
): DictationTransport {
	let disposed = false;
	let ended = false;
	let stopping = false;
	let stream: MediaStream | null = null;
	let source: MediaStreamAudioSourceNode | null = null;
	let worklet: AudioWorkletNode | null = null;
	let recorder: MediaRecorder | null = null;
	let rotation: ReturnType<typeof setTimeout> | null = null;
	/** Uploads run strictly one after another so the texts join in speaking order. */
	let queue: Promise<void> = Promise.resolve();
	let failure: string | null = null;
	const mimeType = pickMime();

	function end() {
		if (disposed || ended) return;
		ended = true;
		cb.onEnded(failure ?? undefined);
	}

	function upload(blob: Blob) {
		if (blob.size === 0) return;
		queue = queue.then(async () => {
			if (disposed || failure) return;
			try {
				const form = new FormData();
				form.append("audio", blob, chunkFilename(blob.type));
				form.append("language", language);
				const res = await fetch("/api/stt/oratio", { method: "POST", body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
				if (!res.ok) throw new Error(await failureMessage(res));
				const data = (await res.json()) as { text?: string };
				if (!disposed && data.text) cb.onFinal(data.text);
			} catch (e) {
				failure ??= e instanceof Error ? e.message : "Oratio transcription failed";
			}
			// A failed chunk mid-run ends it now: more audio can't be transcribed in order.
			if (failure && !stopping) end();
		});
	}

	function startRecorder() {
		if (!stream) return;
		const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: BITS_PER_SECOND });
		const parts: Blob[] = [];
		rec.ondataavailable = (e) => {
			if (e.data.size > 0) parts.push(e.data);
		};
		rec.onstop = () => {
			upload(new Blob(parts, { type: rec.mimeType || mimeType || "audio/webm" }));
			// The final chunk of a graceful stop: the mic dies only now (its tail
			// is already in `parts`), and the run ends after the upload settles.
			if (stopping) {
				stopCapture();
				queue = queue.then(end);
			}
		};
		rec.start(); // one blob per recorder, delivered at stop()
		recorder = rec;
		rotation = setTimeout(rotate, ORATIO_CHUNK_MS);
	}

	function rotate() {
		rotation = null;
		if (disposed || stopping || !recorder) return;
		const finished = recorder;
		recorder = null;
		finished.stop(); // its onstop uploads this chunk
		startRecorder();
	}

	function stopCapture() {
		for (const track of stream?.getTracks() ?? []) track.stop();
		stream = null;
		source?.disconnect();
		source = null;
		worklet?.disconnect();
		worklet = null;
	}

	return {
		async start() {
			// Preflight (token/URL present; local server reachable) runs WITH the
			// mic prompt, so a misconfiguration fails at the click — not after minutes.
			const preflight = fetch("/api/stt/oratio").then(async (res) => {
				if (!res.ok) throw new Error(await failureMessage(res));
			});
			preflight.catch(() => {}); // surfaced below
			let mic: MediaStream;
			try {
				mic = await acquireMic();
			} catch (e) {
				if (disposed) return;
				throw new Error(micErrorMessage(e));
			}
			if (disposed) {
				for (const track of mic.getTracks()) track.stop();
				return;
			}
			stream = mic;
			try {
				await preflight;
			} catch (e) {
				if (disposed) return;
				throw new Error(e instanceof Error ? e.message : "Oratio unavailable");
			}
			if (disposed) return;
			try {
				const { ctx, module } = ensureAudioGraph();
				await module;
				if (ctx.state === "suspended") await ctx.resume();
				if (disposed) return;
				const node = new AudioWorkletNode(ctx, "pcm-capture");
				worklet = node;
				node.port.onmessage = (e) => {
					const msg = e.data as { type: string; rms?: number };
					if (!disposed && msg.type === "level") cb.onLevel(msg.rms ?? 0);
				};
				const src = ctx.createMediaStreamSource(mic);
				source = src;
				src.connect(node);
				node.connect(ctx.destination);
				startRecorder();
			} catch (e) {
				if (disposed) return;
				throw new Error(e instanceof Error ? e.message : "Recording unavailable");
			}
			if (!disposed) cb.onReady();
		},

		stop() {
			if (stopping) return;
			stopping = true;
			if (rotation) {
				clearTimeout(rotation);
				rotation = null;
			}
			const last = recorder;
			recorder = null;
			if (last && last.state !== "inactive") {
				last.stop(); // flushes the final chunk → onstop → mic off → upload → end
			} else {
				stopCapture();
				queue = queue.then(end);
			}
		},

		dispose() {
			disposed = true;
			if (rotation) {
				clearTimeout(rotation);
				rotation = null;
			}
			const last = recorder;
			recorder = null;
			if (last) {
				last.ondataavailable = null;
				last.onstop = null;
				if (last.state !== "inactive") {
					try {
						last.stop();
					} catch {}
				}
			}
			stopCapture();
		},
	};
}

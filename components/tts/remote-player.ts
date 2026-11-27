/**
 * The REMOTE tutor voice (Kokoro / Gemini through POST /api/tts), behind the same
 * TtsPlayer interface as the system voice. If anything goes wrong — the server is
 * down, the key is missing, the language has no voice, the browser refuses to
 * play — it falls back to the system voice for that summary and reports why, so
 * the learner always hears something and knows what to fix.
 */
import type { SpeakOptions, TtsPlayer, TtsStatus } from "@/components/tts/tts-player";

interface AudioLike {
	play(): Promise<void>;
	pause(): void;
	onended: (() => void) | null;
	onerror: (() => void) | null;
	src: string;
	currentTime: number;
}

export function createRemoteTtsPlayer(opts: {
	/** The system voice: the fallback, and the answer when nothing remote is possible. */
	fallback: TtsPlayer;
	/** Called with the failure reason when falling back, and null after a remote success. */
	onFallback?: (message: string | null) => void;
	request?: typeof fetch;
	createAudio?: (url: string) => AudioLike;
	objectUrls?: { create: (blob: Blob) => string; revoke: (url: string) => void };
}): TtsPlayer {
	const { fallback, onFallback } = opts;
	const request = opts.request ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
	const createAudio = opts.createAudio ?? ((url: string) => new Audio(url) as unknown as AudioLike);
	const objectUrls = opts.objectUrls ?? { create: (b: Blob) => URL.createObjectURL(b), revoke: (u: string) => URL.revokeObjectURL(u) };

	let status: TtsStatus = "idle";
	let active: "remote" | "fallback" = "remote";
	let audio: AudioLike | null = null;
	let objectUrl: string | null = null;
	let controller: AbortController | null = null;
	/** Bumped on every speak/stop: a late response from a superseded request is dropped. */
	let ticket = 0;
	const listeners = new Set<(status: TtsStatus) => void>();
	const current = (): TtsStatus => (active === "fallback" ? fallback.getStatus() : status);
	const emit = () => { const s = current(); for (const l of [...listeners]) l(s); };
	const setRemote = (next: TtsStatus) => { if (status !== next) { status = next; if (active === "remote") emit(); } };
	fallback.subscribe(() => { if (active === "fallback") emit(); });

	function release() {
		controller?.abort();
		controller = null;
		if (audio) {
			audio.onended = null;
			audio.onerror = null;
			try { audio.pause(); } catch { /* already gone */ }
			audio = null;
		}
		if (objectUrl) { objectUrls.revoke(objectUrl); objectUrl = null; }
	}

	function useFallback(text: string, options: SpeakOptions | undefined, message: string) {
		release();
		active = "fallback";
		status = "idle";
		onFallback?.(message);
		fallback.speak(text, options);
		emit();
	}

	async function messageOf(res: Response): Promise<string> {
		const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
		return typeof body?.message === "string" ? body.message : `Voice server error (${res.status})`;
	}

	return {
		isSupported: () => true, // the system voice is the floor; remote adds to it
		getStatus: current,
		subscribe(listener) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
		speak(text, options) {
			if (!text.trim()) return;
			release();
			fallback.stop();
			active = "remote";
			const mine = ++ticket;
			const ctl = new AbortController();
			controller = ctl;
			setRemote("speaking"); // fetching counts as speaking: the strip shows pause/stop right away
			void (async () => {
				try {
					const res = await request("/api/tts", {
						method: "POST", headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ text, ...(options?.lang ? { lang: options.lang } : {}) }),
						signal: ctl.signal,
					});
					if (mine !== ticket) return;
					if (!res.ok) { useFallback(text, options, await messageOf(res)); return; }
					const blob = await res.blob();
					if (mine !== ticket) return;
					objectUrl = objectUrls.create(blob);
					const element = createAudio(objectUrl);
					audio = element;
					element.onended = () => { if (mine === ticket) { release(); setRemote("idle"); } };
					element.onerror = () => { if (mine === ticket) useFallback(text, options, "The audio could not be played"); };
					await element.play();
					if (mine === ticket) onFallback?.(null);
				} catch (error) {
					if (mine !== ticket || (error instanceof DOMException && error.name === "AbortError")) return;
					useFallback(text, options, error instanceof DOMException && error.name === "NotAllowedError"
						? "The browser blocked autoplay — click Play once"
						: "Could not reach the voice server");
				}
			})();
		},
		pause() {
			if (active === "fallback") { fallback.pause(); return; }
			if (status !== "speaking" || !audio) return;
			audio.pause();
			setRemote("paused");
		},
		resume() {
			if (active === "fallback") { fallback.resume(); return; }
			if (status !== "paused" || !audio) return;
			void audio.play().catch(() => useFallback("", undefined, "The audio could not be resumed"));
			setRemote("speaking");
		},
		stop() {
			ticket++;
			release();
			fallback.stop();
			active = "remote";
			setRemote("idle");
			emit();
		},
	};
}

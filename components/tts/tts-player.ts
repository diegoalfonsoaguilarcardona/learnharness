/**
 * Text-to-speech players (tutor voice). One interface; wave 1 ships the
 * system voices (Web Speech `speechSynthesis` — on macOS the system/Siri
 * voices, zero configuration, offline). Hito 3 adds remote players behind the
 * same interface (Kokoro, Gemini).
 */

export type TtsStatus = "idle" | "speaking" | "paused";

export interface SpeakOptions {
	/** BCP-47 language (or just the base, "es"). Picks a matching voice. */
	lang?: string;
	/** A voice the learner chose, by name. Honored only when it speaks `lang`. */
	voiceName?: string;
}

export interface TtsPlayer {
	/** Whether this environment can speak at all. */
	isSupported(): boolean;
	/** Replace whatever is playing with `text`. */
	speak(text: string, options?: SpeakOptions): void;
	pause(): void;
	resume(): void;
	stop(): void;
	getStatus(): TtsStatus;
	/** Status changes; returns the unsubscribe. */
	subscribe(listener: (status: TtsStatus) => void): () => void;
}

/** Minimal slice of SpeechSynthesisVoice we rely on (testable without a browser). */
export interface VoiceLike {
	name: string;
	lang: string;
	default?: boolean;
	localService?: boolean;
}

/**
 * Apple's novelty "Eloquence" voices (Eddy, Flo, Grandma, Reed, Rocko…): Chrome
 * names them with a parenthetical that itself contains parentheses —
 * "Eddy (Spanish (Spain))" — and they sound like an 8-bit robot. Never the
 * automatic choice.
 */
export function isNoveltyVoice(name: string): boolean {
	return /\([^()]*\([^()]*\)[^()]*\)/.test(name);
}

function voiceScore(voice: VoiceLike): number {
	let score = 0;
	// macOS ships higher-quality neural/"Premium" voices next to the compact ones.
	if (/premium|enhanced|neural|siri/i.test(voice.name)) score += 4;
	if (voice.localService) score += 1;
	if (voice.default) score += 0.5;
	if (isNoveltyVoice(voice.name)) score -= 2;
	// Chrome's online "Google …" voices stop mid-sentence after ~15 s: last resort.
	if (voice.localService === false) score -= 4;
	return score;
}

/**
 * Pick the best installed voice for a language: matching base language first
 * (exact locale wins over base-only), then the highest quality hint. Undefined
 * when nothing matches — the engine then uses its own default for `lang`.
 */
export function pickVoice<T extends VoiceLike>(voices: readonly T[], lang?: string, voiceName?: string): T | undefined {
	const baseOf = (l: string) => l.toLowerCase().replace("_", "-").split("-")[0]!;
	// The learner's own choice wins — unless this summary is in another language.
	if (voiceName) {
		const chosen = voices.find((v) => v.name === voiceName);
		if (chosen && (!lang || baseOf(chosen.lang) === baseOf(lang))) return chosen;
	}
	if (!lang) return undefined;
	const wanted = lang.toLowerCase().replace("_", "-");
	const base = wanted.split("-")[0]!;
	const matching = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").split("-")[0] === base);
	if (matching.length === 0) return undefined;
	const exact = matching.filter((v) => v.lang.toLowerCase().replace("_", "-") === wanted);
	const pool = exact.length > 0 ? exact : matching;
	return [...pool].sort((a, b) => voiceScore(b) - voiceScore(a))[0];
}

/** The browser/Electron `speechSynthesis`, behind the TtsPlayer interface. */
export function createSystemTtsPlayer(
	synth: SpeechSynthesis | undefined = typeof speechSynthesis === "undefined" ? undefined : speechSynthesis,
	Utterance: typeof SpeechSynthesisUtterance | undefined = typeof SpeechSynthesisUtterance === "undefined" ? undefined : SpeechSynthesisUtterance,
): TtsPlayer {
	let status: TtsStatus = "idle";
	/** The utterance whose events count. cancel() fires a late error on the one it kills. */
	let current: SpeechSynthesisUtterance | null = null;
	const listeners = new Set<(status: TtsStatus) => void>();
	const set = (next: TtsStatus) => {
		if (next === status) return;
		status = next;
		for (const listener of [...listeners]) listener(status);
	};

	return {
		isSupported: () => !!synth && !!Utterance,
		getStatus: () => status,
		subscribe(listener) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
		speak(text, options) {
			if (!synth || !Utterance || !text.trim()) return;
			current = null;
			synth.cancel();
			const utterance = new Utterance(text);
			if (options?.lang) utterance.lang = options.lang;
			const voice = pickVoice(synth.getVoices() as VoiceLike[], options?.lang, options?.voiceName);
			if (voice) utterance.voice = voice as SpeechSynthesisVoice;
			utterance.onstart = () => { if (current === utterance) set("speaking"); };
			utterance.onend = () => { if (current === utterance) { current = null; set("idle"); } };
			utterance.onerror = () => { if (current === utterance) { current = null; set("idle"); } };
			current = utterance;
			set("speaking");
			synth.speak(utterance);
		},
		pause() {
			if (!synth || status !== "speaking") return;
			synth.pause();
			set("paused");
		},
		resume() {
			if (!synth || status !== "paused") return;
			synth.resume();
			set("speaking");
		},
		stop() {
			if (!synth) return;
			current = null;
			synth.cancel();
			set("idle");
		},
	};
}

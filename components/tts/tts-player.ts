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

/** macOS's English "Novelty" voices: they sing, bleat or buzz. */
const NOVELTY_NAMES = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/;

/**
 * Apple's novelty voices. The "Eloquence" ones (Eddy, Flo, Grandma, Reed, Rocko…)
 * reach Chrome named with a parenthetical that itself contains parentheses —
 * "Eddy (Spanish (Spain))" — and sound like an 8-bit robot; the English ones
 * (Bells, Zarvox, Good News…) sing and buzz. Never the automatic choice.
 */
export function isNoveltyVoice(name: string): boolean {
	return /\([^()]*\([^()]*\)[^()]*\)/.test(name) || NOVELTY_NAMES.test(name);
}

function voiceScore(voice: VoiceLike): number {
	let score = 0;
	// macOS ships higher-quality neural/"Premium" voices next to the compact ones.
	if (/premium|enhanced|neural|siri/i.test(voice.name)) score += 4;
	if (voice.localService) score += 1;
	// Chrome's online "Google …" voices sound much better than the compact local
	// ones. They are read in short pieces (Chrome cuts long utterances off), and a
	// failure falls back to a local voice.
	if (voice.localService === false) score += 2;
	if (voice.default) score += 0.5;
	if (isNoveltyVoice(voice.name)) score -= 2;
	// Latin-American Spanish is the larger audience: prefer it to Spain's when the
	// summary names no region.
	if (/^es[-_](?!es\b)/i.test(voice.lang)) score += 0.25;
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

/** Pack pieces into chunks of at most `max` characters, never splitting a piece. */
function pack(pieces: string[], max: number): string[] {
	const chunks: string[] = [];
	let current = "";
	for (const piece of pieces) {
		if (current && `${current} ${piece}`.length > max) { chunks.push(current); current = ""; }
		current = current ? `${current} ${piece}` : piece;
	}
	if (current) chunks.push(current);
	return chunks;
}

/**
 * Split text into short pieces to speak one after another. Chrome stops a long
 * utterance after ~15 s, which cuts online voices mid-sentence; short pieces
 * avoid it. Splits at sentence ends, then commas, then words.
 */
export function splitForSpeech(text: string, max = 160): string[] {
	const sentences = text.trim().split(/(?<=[.!?…])\s+/).filter(Boolean);
	const pieces = sentences.flatMap((sentence) => {
		if (sentence.length <= max) return [sentence];
		const clauses = sentence.split(/(?<=[,;:])\s+/).filter(Boolean);
		return pack(clauses.flatMap((c) => (c.length <= max ? [c] : pack(c.split(/\s+/), max))), max);
	});
	return pack(pieces, max);
}

/** The browser/Electron `speechSynthesis`, behind the TtsPlayer interface. */
export function createSystemTtsPlayer(
	synth: SpeechSynthesis | undefined = typeof speechSynthesis === "undefined" ? undefined : speechSynthesis,
	Utterance: typeof SpeechSynthesisUtterance | undefined = typeof SpeechSynthesisUtterance === "undefined" ? undefined : SpeechSynthesisUtterance,
): TtsPlayer {
	let status: TtsStatus = "idle";
	/** The run whose events count. cancel() fires late errors on the pieces it kills. */
	let current: object | null = null;
	const listeners = new Set<(status: TtsStatus) => void>();
	const set = (next: TtsStatus) => {
		if (next === status) return;
		status = next;
		for (const listener of [...listeners]) listener(status);
	};

	/** Speak `chunks` in order with one voice. An online voice that fails (offline,
	 *  blocked) is retried once with a local voice. */
	function run(chunks: string[], lang: string | undefined, voice: VoiceLike | undefined, canRetryLocal: boolean) {
		if (!synth || !Utterance) return;
		const mine = {};
		current = mine;
		chunks.forEach((chunk, i) => {
			const utterance = new Utterance(chunk);
			if (lang) utterance.lang = lang;
			if (voice) utterance.voice = voice as SpeechSynthesisVoice;
			const last = i === chunks.length - 1;
			utterance.onstart = () => { if (current === mine) set("speaking"); };
			utterance.onend = () => { if (current === mine && last) { current = null; set("idle"); } };
			utterance.onerror = (event) => {
				if (current !== mine) return;
				const reason = (event as { error?: string } | undefined)?.error;
				if (reason === "canceled" || reason === "interrupted") return; // that was us
				if (voice && voice.localService === false && canRetryLocal) {
					const local = pickVoice((synth.getVoices() as VoiceLike[]).filter((v) => v.localService !== false), lang);
					synth.cancel();
					run(chunks, lang, local, false);
					return;
				}
				current = null;
				set("idle");
			};
			synth.speak(utterance);
		});
	}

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
			const voice = pickVoice(synth.getVoices() as VoiceLike[], options?.lang, options?.voiceName);
			set("speaking");
			run(splitForSpeech(text), options?.lang, voice, true);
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

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { lessonLanguage, type TutorSummary } from "@/src/core";
import { Toggle } from "@/components/settings/controls";
import { Hint } from "@/components/ui/hint";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { useDictationActive } from "@/components/dictation-state";
import { useTutorMode } from "@/components/voice-preference";
import { useDictationLanguage } from "@/components/dictation-preference";
import { createSystemTtsPlayer, type TtsPlayer, type TtsStatus } from "@/components/tts/tts-player";
import { createRemoteTtsPlayer } from "@/components/tts/remote-player";
import { useTtsSettings } from "@/components/tts-preference";

/**
 * Tutor voice, client side. With tutor mode on, the server stores a short
 * spoken summary after each round and announces it ("tutor-voice-changed");
 * this hook fetches it and reads it aloud. Rules:
 *   - Only summaries that ARRIVE while the page is open autoplay. Whatever was
 *     already stored when the chat opened is shown, never spoken.
 *   - Dictating cuts the voice immediately (walkie-talkie: you talk, it stops).
 *   - Tutor mode off, a chat switch, or unmount silences it.
 * All requests are fail-soft: the strip is optional UI, never an error source.
 */
export function useTutorVoice(chatId: string, tutorMode: boolean | undefined, player: TtsPlayer, voiceName?: string, fallbackLang?: string) {
	const [summaries, setSummaries] = useState<TutorSummary[]>([]);
	const [status, setStatus] = useState<TtsStatus>(player.getStatus());
	const dictating = useDictationActive();
	/** Ids already seen; null until the first load of this chat (those never autoplay). */
	const seen = useRef<Set<string> | null>(null);
	const modeRef = useRef(tutorMode);
	modeRef.current = tutorMode;
	const voiceRef = useRef(voiceName);
	voiceRef.current = voiceName;
	/** A summary without a detected language is read in the LESSON language, never the browser's. */
	const langRef = useRef(fallbackLang);
	langRef.current = fallbackLang;
	const dictatingRef = useRef(dictating);
	dictatingRef.current = dictating;
	const request = useRef(0);

	useEffect(() => player.subscribe(setStatus), [player]);

	const refetch = useCallback(async () => {
		const ticket = ++request.current;
		try {
			const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/tutor-voice`);
			if (!res.ok) return;
			const body = await res.json() as { summaries?: unknown };
			if (ticket !== request.current || !Array.isArray(body.summaries)) return;
			const list = body.summaries as TutorSummary[];
			setSummaries(list);
			if (seen.current === null) {
				seen.current = new Set(list.map((s) => s.id));
				return;
			}
			const fresh = list.filter((s) => !seen.current!.has(s.id));
			for (const s of fresh) seen.current.add(s.id);
			const newest = fresh.at(-1);
			if (newest && modeRef.current === true && !dictatingRef.current) {
				player.speak(newest.text, { lang: newest.lang ?? langRef.current, voiceName: voiceRef.current });
			}
		} catch {
			/* optional UI: stay quiet */
		}
	}, [chatId, player]);

	// A new chat starts from scratch: nothing seen, nothing playing.
	useEffect(() => {
		seen.current = null;
		setSummaries([]);
		player.stop();
		void refetch();
		return () => { request.current++; player.stop(); };
	}, [chatId, player, refetch]);

	useServerEvent("tutor-voice-changed", (payload) => { if (payload.chatId === chatId) void refetch(); });
	useServerResync(() => { void refetch(); });
	useEffect(() => { if (dictating) player.stop(); }, [dictating, player]);
	useEffect(() => { if (tutorMode === false) player.stop(); }, [tutorMode, player]);

	const latest = summaries.at(-1);
	return {
		latest,
		status,
		supported: player.isSupported(),
		/** Replay the latest summary from the start. */
		play: () => { if (latest) player.speak(latest.text, { lang: latest.lang ?? langRef.current, voiceName: voiceRef.current }); },
		pause: () => player.pause(),
		resume: () => player.resume(),
		stop: () => player.stop(),
	};
}

/** The tutor strip above the composer: the mode switch and, when on, the latest
 *  spoken summary with play / pause / replay / stop. */
export function TutorStrip({ chatId, player }: { chatId: string; player?: TtsPlayer }) {
	const system = useMemo(() => createSystemTtsPlayer(), []);
	const { settings: tts } = useTtsSettings();
	const provider = tts?.provider ?? "system";
	/** Why the last summary used the system voice instead of the chosen provider. */
	const [fallbackNote, setFallbackNote] = useState<string | null>(null);
	useEffect(() => { setFallbackNote(null); }, [provider]);
	// A remote provider wraps the system voice, which is its fallback and its floor.
	const chosen = useMemo(
		() => player ?? (provider === "system" ? system : createRemoteTtsPlayer({ fallback: system, onFallback: setFallbackNote })),
		[player, provider, system],
	);
	const { tutorMode: savedMode, pending, saving, error, setTutorMode } = useTutorMode();
	const tutorMode = saving && pending !== undefined ? pending : savedMode;
	const { language: dictationLanguage } = useDictationLanguage();
	const voice = useTutorVoice(chatId, tutorMode, chosen, tts?.system.voice || undefined, lessonLanguage(dictationLanguage, typeof navigator === "undefined" ? undefined : navigator.language));
	if (tutorMode === undefined) return null; // settings not known yet: no flash of a wrong state

	const on = tutorMode === true;
	const speaking = voice.status === "speaking";
	const paused = voice.status === "paused";
	const button = "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40";

	return (
		<div data-testid="tutor-strip" className="mb-2 flex items-start gap-2 rounded-2xl border bg-card px-3 py-2 text-xs shadow-lg">
			<Volume2Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
			<div className="min-w-0 flex-1">
				{on && voice.latest
					? <p data-testid="tutor-summary" className="line-clamp-3 leading-relaxed text-foreground/90">{voice.latest.text}</p>
					: <p className="text-muted-foreground">{on ? "Tutor mode is on — a spoken summary will appear after the next round." : "Tutor mode: hear a short spoken summary of each round."}</p>}
				{error && <p role="alert" data-testid="tutor-error" className="mt-1 text-destructive">{error}</p>}
				{on && !voice.supported && <p className="mt-1 text-muted-foreground">This environment has no speech voices; summaries stay text-only.</p>}
				{on && fallbackNote && <p data-testid="tutor-fallback" className="mt-1 text-muted-foreground">Using the system voice instead: {fallbackNote}</p>}
			</div>
			{on && voice.latest && voice.supported && <div className="flex shrink-0 items-center gap-0.5">
				{speaking || paused
					? <Hint label={paused ? "Resume" : "Pause"} side="top">
						<button type="button" className={button} data-testid="tutor-pause" aria-label={paused ? "Resume" : "Pause"} onClick={paused ? voice.resume : voice.pause}>
							{paused ? <PlayIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
						</button>
					</Hint>
					: <Hint label="Play" side="top">
						<button type="button" className={button} data-testid="tutor-play" aria-label="Play" onClick={voice.play}><PlayIcon className="size-3.5" /></button>
					</Hint>}
				<Hint label="Replay" side="top">
					<button type="button" className={button} data-testid="tutor-replay" aria-label="Replay" onClick={voice.play}><RotateCcwIcon className="size-3.5" /></button>
				</Hint>
				<Hint label="Stop" side="top">
					<button type="button" className={button} data-testid="tutor-stop" aria-label="Stop" disabled={!speaking && !paused} onClick={voice.stop}><SquareIcon className="size-3" /></button>
				</Hint>
			</div>}
			<Toggle checked={on} disabled={saving} label="Tutor mode" title={saving ? "Saving…" : undefined} onChange={(next) => { void setTutorMode(next); }} />
		</div>
	);
}

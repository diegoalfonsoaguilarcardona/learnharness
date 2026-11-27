"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FACTORY_SETTINGS, GEMINI_VOICES, TTS_PROVIDERS, isTtsProvider, lessonLanguage, type TtsProvider } from "@/src/core";
import { CommitInput, SettingsRow, ThinSelect } from "@/components/settings/controls";
import { Button } from "@/components/ui/button";
import { useTtsSettings, ttsSection, type EffectiveTts } from "@/components/tts-preference";
import { useDictationLanguage } from "@/components/dictation-preference";
import { createSystemTtsPlayer, isNoveltyVoice, type VoiceLike } from "@/components/tts/tts-player";
import { createRemoteTtsPlayer } from "@/components/tts/remote-player";

const PROVIDER_LABELS: Record<TtsProvider, string> = {
	system: "System voice",
	kokoro: "Kokoro (local)",
	gemini: "Gemini (cloud)",
};

/** A short phrase in the lesson language, to hear the chosen voice. */
export function sampleLine(language: string | undefined): { text: string; lang: string } {
	const base = (language ?? "en").toLowerCase().split("-")[0]!;
	const lines: Record<string, string> = {
		es: "Hola, soy tu tutor. Así sueno cuando te resumo cada ronda de la lección.",
		pt: "Olá, sou o seu tutor. É assim que eu soo quando resumo cada rodada da lição.",
		fr: "Bonjour, je suis votre tuteur. Voilà comment je sonne quand je résume chaque tour de la leçon.",
		it: "Ciao, sono il tuo tutor. Ecco come suono quando riassumo ogni turno della lezione.",
		de: "Hallo, ich bin dein Tutor. So klinge ich, wenn ich jede Runde der Lektion zusammenfasse.",
	};
	return lines[base] ? { text: lines[base]!, lang: base } : { text: "Hi, I'm your tutor. This is how I sound when I summarize each round of the lesson.", lang: "en" };
}

/** The voices this browser can speak with, kept fresh (Chrome loads them late). */
function useSystemVoices(): VoiceLike[] {
	const read = () => (typeof speechSynthesis === "undefined" ? [] : (speechSynthesis.getVoices() as VoiceLike[]));
	const [voices, setVoices] = useState<VoiceLike[]>(read);
	useEffect(() => {
		if (typeof speechSynthesis === "undefined") return;
		const update = () => setVoices(read());
		update();
		speechSynthesis.addEventListener?.("voiceschanged", update);
		return () => speechSynthesis.removeEventListener?.("voiceschanged", update);
	}, []);
	return voices;
}

/** Only the learner's language (the tutor speaks it), the OS novelty voices last. */
export function voicesForLanguage(voices: readonly VoiceLike[], language: string | undefined): VoiceLike[] {
	const base = (language ?? "en").toLowerCase().split("-")[0]!;
	const same = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").split("-")[0] === base);
	return [...(same.length ? same : voices)].sort((a, b) => Number(isNoveltyVoice(a.name)) - Number(isNoveltyVoice(b.name)) || a.name.localeCompare(b.name));
}

/** Rows for Settings → Providers → Tutor voice. */
export function TtsSettingRows() {
	const { settings, saving, error, load, save } = useTtsSettings();
	useEffect(() => { void load(); }, [load]);
	const system = useMemo(() => createSystemTtsPlayer(), []);
	const installed = useSystemVoices();
	/** The language the tutor speaks is the one the learner works in: their dictation
	 *  language, not the browser's UI language (which may be English). */
	const { language: dictationLanguage } = useDictationLanguage();
	const lessonLang = lessonLanguage(dictationLanguage, typeof navigator === "undefined" ? undefined : navigator.language);
	/** The outcome of the last "Test voice": which voice actually spoke, or why not. */
	const [testNote, setTestNote] = useState<string | null>(null);
	const player = useMemo(
		() => createRemoteTtsPlayer({ fallback: system, onFallback: (message) => setTestNote(message ? `Could not use it (${message}); played with the system voice.` : null) }),
		[system],
	);
	const playerRef = useRef(player);
	playerRef.current = player;
	useEffect(() => () => { playerRef.current.stop(); system.stop(); }, [system]);

	if (!settings) {
		return <SettingsRow label="Provider" testid="row-tts-provider" dimmed>
			<span className="text-xs text-muted-foreground">{error ?? "…"}</span>
		</SettingsRow>;
	}
	const disabled = saving;
	const commit = (patch: Parameters<typeof ttsSection>[1]) => save(ttsSection(settings as EffectiveTts, patch, FACTORY_SETTINGS.tts));
	const test = () => {
		setTestNote(null);
		const sample = sampleLine(lessonLang);
		// "System voice" speaks directly; a remote provider goes through the same path as the tutor.
		(settings.provider === "system" ? system : player).speak(sample.text, { lang: sample.lang, voiceName: settings.system.voice || undefined });
	};

	return <>
		<SettingsRow label="Provider" testid="row-tts-provider">
			<ThinSelect
				value={settings.provider}
				ariaLabel="Tutor voice provider"
				testid="tts-provider"
				disabled={disabled}
				onChange={(next) => { if (isTtsProvider(next)) void commit({ provider: next }); }}
			>
				{TTS_PROVIDERS.map((id) => <option key={id} value={id}>{PROVIDER_LABELS[id]}</option>)}
			</ThinSelect>
		</SettingsRow>
		{settings.provider === "kokoro" && <>
			<SettingsRow label="Kokoro URL" testid="row-tts-kokoro-url">
				<CommitInput value={settings.kokoro.url} ariaLabel="Kokoro server URL" testid="tts-kokoro-url" disabled={disabled}
					placeholder={FACTORY_SETTINGS.tts.kokoro.url} onCommit={(next) => commit({ kokoro: { url: next || FACTORY_SETTINGS.tts.kokoro.url } })} />
			</SettingsRow>
			<SettingsRow label="Kokoro voice" hint="Empty picks one by the summary's language" testid="row-tts-kokoro-voice">
				<CommitInput value={settings.kokoro.voice} ariaLabel="Kokoro voice" testid="tts-kokoro-voice" disabled={disabled}
					placeholder="automatic" onCommit={(next) => commit({ kokoro: { voice: next } })} />
			</SettingsRow>
		</>}
		{settings.provider === "gemini" && <>
			<SettingsRow label="Gemini model" testid="row-tts-gemini-model">
				<CommitInput value={settings.gemini.model} ariaLabel="Gemini TTS model" testid="tts-gemini-model" disabled={disabled}
					placeholder={FACTORY_SETTINGS.tts.gemini.model} onCommit={(next) => commit({ gemini: { model: next || FACTORY_SETTINGS.tts.gemini.model } })} />
			</SettingsRow>
			<SettingsRow label="Gemini voice" testid="row-tts-gemini-voice">
				<ThinSelect value={settings.gemini.voice} ariaLabel="Gemini voice" testid="tts-gemini-voice" disabled={disabled}
					onChange={(next) => { void commit({ gemini: { voice: next } }); }}>
					{[...new Set<string>([settings.gemini.voice, ...GEMINI_VOICES])].map((name) => <option key={name} value={name}>{name}</option>)}
				</ThinSelect>
			</SettingsRow>
		</>}
		<SettingsRow label="System voice" hint={settings.provider === "system" ? `Voices for ${(lessonLang ?? "your language").split("-")[0]} (your dictation language)` : "Also used if the chosen voice fails"} testid="row-tts-system-voice">
			<ThinSelect value={settings.system.voice} ariaLabel="System voice" testid="tts-system-voice" disabled={disabled}
				onChange={(next) => { void commit({ system: { voice: next } }); }}>
				<option value="">Automatic</option>
				{voicesForLanguage(installed, lessonLang).map((v) => (
					<option key={`${v.name}|${v.lang}`} value={v.name}>{v.name} · {v.lang}{v.localService === false ? " (online)" : ""}</option>
				))}
				{/* A saved voice the list does not show: say why, instead of a blank select. */}
				{settings.system.voice && !voicesForLanguage(installed, lessonLang).some((v) => v.name === settings.system.voice) && (
					<option value={settings.system.voice}>
						{settings.system.voice} ({installed.some((v) => v.name === settings.system.voice) ? "another language: not used" : "not installed"})
					</option>
				)}
			</ThinSelect>
		</SettingsRow>
		<SettingsRow label="Hear it" testid="row-tts-test">
			<Button type="button" variant="ghost" data-testid="tts-test" onClick={test}>Test voice</Button>
		</SettingsRow>
		{settings.provider === "kokoro" && <p data-testid="tts-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
			Run a Kokoro-FastAPI server, for example <code className="font-mono">docker run -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu</code>. It speaks English, Spanish, French, Italian, Portuguese, Hindi, Japanese and Chinese; other languages use the system voice.
		</p>}
		{settings.provider === "gemini" && <p data-testid="tts-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
			Uses your Google (Gemini) API key: add it above under Providers. Each summary costs a small fraction of a cent.
		</p>}
		{testNote && <p data-testid="tts-test-note" className="px-1 text-[11px] text-muted-foreground">{testNote}</p>}
		{error && <p role="alert" data-testid="tts-error" className="px-1 text-[11px] text-destructive">{error}</p>}
	</>;
}

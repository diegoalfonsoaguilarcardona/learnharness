import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, test } from "node:test";
import { parseHTML } from "linkedom";
import { createSystemTtsPlayer, pickVoice, splitForSpeech, type TtsPlayer, type TtsStatus, type VoiceLike } from "../components/tts/tts-player.ts";
import { createVoiceStore } from "../components/voice-preference.ts";
import { TutorStrip } from "../components/tutor-voice.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { setDictationActive } from "../components/dictation-state.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { TutorSummary, UserSettings } from "../src/core/index.ts";

describe("pickVoice", () => {
	const voices: VoiceLike[] = [
		{ name: "Alex", lang: "en-US", default: true, localService: true },
		{ name: "Monica", lang: "es-ES", localService: true },
		{ name: "Paulina (Premium)", lang: "es-MX", localService: true },
		{ name: "Jorge", lang: "es-ES", localService: true },
	];
	it("matches the language and prefers quality, then an exact locale", () => {
		assert.equal(pickVoice(voices, "es")?.name, "Paulina (Premium)");
		assert.equal(pickVoice(voices, "es-ES")?.name, "Monica", "an exact locale beats a better voice of another locale");
		assert.equal(pickVoice(voices, "en")?.name, "Alex");
		assert.equal(pickVoice(voices, "es_MX" as string)?.name, "Paulina (Premium)");
	});
	it("returns undefined when nothing matches or there is no language", () => {
		assert.equal(pickVoice(voices, "ja"), undefined);
		assert.equal(pickVoice(voices, undefined), undefined);
		assert.equal(pickVoice([], "es"), undefined);
	});
});

class FakeUtterance {
	static all: FakeUtterance[] = [];
	lang = "";
	voice: unknown = null;
	onstart: (() => void) | null = null;
	onend: (() => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(readonly text: string) { FakeUtterance.all.push(this); }
}
function fakeSynth(voices: VoiceLike[] = []) {
	const log: string[] = [];
	const synth = {
		getVoices: () => voices,
		speak: (u: FakeUtterance) => { log.push(`speak:${u.text}`); },
		cancel: () => { log.push("cancel"); },
		pause: () => { log.push("pause"); },
		resume: () => { log.push("resume"); },
	};
	return { synth: synth as unknown as SpeechSynthesis, log };
}

describe("createSystemTtsPlayer", () => {
	it("speaks, reports status, and ignores the dying utterance's late events", () => {
		FakeUtterance.all = [];
		const { synth, log } = fakeSynth([{ name: "Monica", lang: "es-ES" }]);
		const player = createSystemTtsPlayer(synth, FakeUtterance as unknown as typeof SpeechSynthesisUtterance);
		const seen: TtsStatus[] = [];
		player.subscribe((s) => seen.push(s));
		assert.equal(player.isSupported(), true);
		player.speak("hola uno", { lang: "es" });
		assert.equal(player.getStatus(), "speaking");
		const first = FakeUtterance.all[0]!;
		assert.equal(first.lang, "es");
		assert.deepEqual(first.voice, { name: "Monica", lang: "es-ES" });
		player.speak("hola dos"); // replaces: cancel() makes the first one fire a late error
		first.onerror?.();
		assert.equal(player.getStatus(), "speaking", "a cancelled utterance must not flip the new one to idle");
		FakeUtterance.all[1]!.onend?.();
		assert.equal(player.getStatus(), "idle");
		assert.deepEqual(log, ["cancel", "speak:hola uno", "cancel", "speak:hola dos"]);
		assert.deepEqual(seen, ["speaking", "idle"]);
	});
	it("pauses, resumes and stops; empty text and unsupported environments are no-ops", () => {
		FakeUtterance.all = [];
		const { synth, log } = fakeSynth();
		const player = createSystemTtsPlayer(synth, FakeUtterance as unknown as typeof SpeechSynthesisUtterance);
		player.pause(); // idle: nothing to pause
		player.speak("   ");
		assert.deepEqual(log, []);
		player.speak("texto");
		player.pause();
		assert.equal(player.getStatus(), "paused");
		player.resume();
		assert.equal(player.getStatus(), "speaking");
		player.stop();
		assert.equal(player.getStatus(), "idle");
		assert.deepEqual(log, ["cancel", "speak:texto", "pause", "resume", "cancel"]);
		const none = createSystemTtsPlayer(undefined, undefined);
		assert.equal(none.isSupported(), false);
		none.speak("x"); none.pause(); none.resume(); none.stop();
		assert.equal(none.getStatus(), "idle");
	});
});

describe("speaking in short pieces", () => {
	it("splits at sentence ends, packs short ones together, and never exceeds the limit", () => {
		assert.deepEqual(splitForSpeech("Hola mundo."), ["Hola mundo."]);
		assert.deepEqual(splitForSpeech("Uno. Dos. Tres."), ["Uno. Dos. Tres."], "short sentences share a piece");
		const long = Array.from({ length: 12 }, (_, i) => `Esta es la frase número ${i + 1} de la prueba larga.`).join(" ");
		const chunks = splitForSpeech(long, 100);
		assert.ok(chunks.length > 3);
		for (const c of chunks) assert.ok(c.length <= 100, `${c.length}: ${c}`);
		assert.equal(chunks.join(" "), long, "nothing is lost or reordered");
		for (const c of chunks) assert.match(c, /[.]$/, "pieces end at sentence boundaries");
	});
	it("breaks a very long sentence at commas, then at words", () => {
		const commas = splitForSpeech(`${"palabra, ".repeat(40)}fin`, 60);
		for (const c of commas) assert.ok(c.length <= 60);
		const noPunctuation = splitForSpeech("a ".repeat(200).trim(), 50);
		for (const c of noPunctuation) assert.ok(c.length > 0 && c.length <= 50);
		assert.equal(noPunctuation.join(" ").replace(/\s+/g, " "), "a ".repeat(200).trim());
		assert.deepEqual(splitForSpeech("   "), []);
	});

	it("speaks the pieces in order with the chosen voice and is idle only after the last one", () => {
		FakeUtterance.all = [];
		const voices: VoiceLike[] = [{ name: "Google español", lang: "es-ES", localService: false }, { name: "Mónica", lang: "es-ES", localService: true }];
		const { synth, log } = fakeSynth(voices);
		const player = createSystemTtsPlayer(synth, FakeUtterance as unknown as typeof SpeechSynthesisUtterance);
		const text = Array.from({ length: 10 }, (_, i) => `Frase número ${i + 1} con bastante texto para ocupar espacio.`).join(" ");
		player.speak(text, { lang: "es" });
		assert.ok(FakeUtterance.all.length > 1, "a long summary becomes several utterances");
		assert.equal(FakeUtterance.all.map((u) => u.text).join(" "), text);
		assert.ok(FakeUtterance.all.every((u) => (u.voice as { name: string }).name === "Google español"), "the good online voice is the automatic choice");
		assert.equal(log[0], "cancel");
		FakeUtterance.all.slice(0, -1).forEach((u) => u.onend?.());
		assert.equal(player.getStatus(), "speaking", "still speaking until the last piece ends");
		FakeUtterance.all.at(-1)!.onend?.();
		assert.equal(player.getStatus(), "idle");
	});

	it("retries once with a local voice when an online voice fails (offline), and ignores its own cancellations", () => {
		FakeUtterance.all = [];
		const voices: VoiceLike[] = [{ name: "Google español", lang: "es-ES", localService: false }, { name: "Mónica", lang: "es-ES", localService: true }];
		const { synth, log } = fakeSynth(voices);
		const player = createSystemTtsPlayer(synth, FakeUtterance as unknown as typeof SpeechSynthesisUtterance);
		player.speak("Hola, esto es una prueba.", { lang: "es" });
		const first = FakeUtterance.all[0]!;
		assert.equal((first.voice as { name: string }).name, "Google español");
		(first.onerror as unknown as (e: { error: string }) => void)({ error: "network" });
		assert.equal(FakeUtterance.all.length, 2, "one retry");
		assert.equal((FakeUtterance.all[1]!.voice as { name: string }).name, "Mónica");
		assert.equal(log.filter((l) => l === "cancel").length, 2, "the failed run is cancelled before the retry");
		assert.equal(player.getStatus(), "speaking");
		(first.onerror as unknown as (e: { error: string }) => void)({ error: "canceled" }); // a late event from the dead run
		assert.equal(player.getStatus(), "speaking", "a dead run cannot end the new one");
		(FakeUtterance.all[1]!.onerror as unknown as (e: { error: string }) => void)({ error: "synthesis-failed" });
		assert.equal(player.getStatus(), "idle", "a local voice that fails ends the run (no loop)");
		assert.equal(FakeUtterance.all.length, 2);
	});
});

describe("voice store", () => {
	const json = (body: unknown, status = 200) => Response.json(body, { status });
	it("loads the saved mode, saves through its own section and adopts only the confirmation", async () => {
		const puts: unknown[] = [];
		let record: UserSettings = { version: 1, voice: { tutorMode: true } };
		let saved = 0;
		const store = createVoiceStore((async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return json({ settings: record });
			assert.equal(url, "/api/settings/voice");
			puts.push(JSON.parse(init!.body as string));
			record = { ...record, voice: JSON.parse(init!.body as string) };
			return json({ settings: record });
		}) as unknown as typeof fetch, () => { saved++; });
		await store.load();
		assert.equal(store.getSnapshot().tutorMode, true);
		assert.equal(await store.setTutorMode(false), true);
		assert.deepEqual(puts, [{ tutorMode: false }]);
		assert.equal(store.getSnapshot().tutorMode, false);
		assert.equal(saved, 1);
	});
	it("is fail-soft: a bad read or write surfaces as an error string, never a throw", async () => {
		const bad = createVoiceStore((async () => json({}, 500)) as unknown as typeof fetch);
		await bad.load();
		assert.equal(bad.getSnapshot().tutorMode, undefined);
		assert.match(bad.getSnapshot().error!, /Could not load/);
		assert.equal(await bad.setTutorMode(true), false);
		assert.match(bad.getSnapshot().error!, /Could not save/);
		assert.equal(bad.getSnapshot().saving, false);
	});
});

// ── the strip ───────────────────────────────────────────────────────────────

class FakePlayer implements TtsPlayer {
	calls: string[] = [];
	status: TtsStatus = "idle";
	supported = true;
	listeners = new Set<(s: TtsStatus) => void>();
	isSupported() { return this.supported; }
	getStatus() { return this.status; }
	subscribe(l: (s: TtsStatus) => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
	set(s: TtsStatus) { this.status = s; for (const l of [...this.listeners]) l(s); }
	speak(text: string, o?: { lang?: string }) { this.calls.push(`speak:${text}|${o?.lang ?? ""}`); this.set("speaking"); }
	pause() { this.calls.push("pause"); this.set("paused"); }
	resume() { this.calls.push("resume"); this.set("speaking"); }
	stop() { this.calls.push("stop"); this.set("idle"); }
}

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { setDictationActive(false); await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const summary = (n: number, extra: Partial<TutorSummary> = {}): TutorSummary =>
	({ id: `tv_${n}`, anchorId: `m${n}`, text: `Resumen ${n}`, lang: "es", createdAt: "2026-01-01T00:00:00.000Z", ...extra });

async function mountStrip(opts: { tutorMode: boolean; stored: TutorSummary[]; chatId?: string; dictationLanguage?: string }) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = {
		record: { version: 1, voice: { tutorMode: opts.tutorMode }, ...(opts.dictationLanguage ? { dictation: { language: opts.dictationLanguage } } : {}) } as UserSettings,
		stored: [...opts.stored],
		puts: [] as unknown[],
		failTutorFetch: false,
		/** Holds the voice PUT open — a slow first save (dev server compiling). */
		putGate: undefined as Promise<void> | undefined,
		failPut: false,
	};
	const handlers: Record<string, (data: string) => void> = {};
	const source: NotifySource = { close() {}, onOpen() {}, onEvent: (name, cb) => { handlers[name] = cb; } };
	const player = new FakePlayer();
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
		navigator: { language: "en-US", userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return Response.json({ settings: state.record });
			if (url === "/api/settings/voice") {
				await state.putGate;
				if (state.failPut) return Response.json({}, { status: 500 });
				const body = JSON.parse(init!.body as string);
				state.puts.push(body);
				state.record = { ...state.record, voice: body };
				return Response.json({ settings: state.record });
			}
			if (url.endsWith("/tutor-voice")) {
				if (state.failTutorFetch) return Response.json({}, { status: 500 });
				return Response.json({ summaries: state.stored });
			}
			throw new Error(`unexpected fetch ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	const chatId = opts.chatId ?? "chat_1";
	await act(async () => { root.render(<ServerEventsProvider connect={() => source}><TutorStrip chatId={chatId} player={player} /></ServerEventsProvider>); });
	// The store is a window-lifetime singleton: force it to read THIS fixture's record.
	await act(async () => { notifySettingsSaved("voice"); notifySettingsSaved("dictation"); await new Promise((r) => setImmediate(r)); });
	await act(async () => { await new Promise((r) => setImmediate(r)); });
	const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });
	return {
		state, player, settle,
		/** The server announces a new summary for a chat. */
		announce: async (id = chatId) => { await act(async () => { handlers["tutor-voice-changed"]?.(JSON.stringify({ chatId: id })); }); await settle(); },
		q: (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`),
		click: async (testid: string) => { await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)!.click(); }); await settle(); },
	};
}

test("what was already stored when the chat opened is shown but never spoken", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [summary(1)] });
	assert.equal(f.q("tutor-summary")!.textContent, "Resumen 1");
	assert.deepEqual(f.player.calls.filter((c) => c.startsWith("speak")), []);
});

test("a summary that arrives while open autoplays once, in its own language", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [summary(1)] });
	f.state.stored.push(summary(2));
	await f.announce();
	assert.deepEqual(f.player.calls.filter((c) => c.startsWith("speak")), ["speak:Resumen 2|es"]);
	assert.equal(f.q("tutor-summary")!.textContent, "Resumen 2");
	await f.announce(); // a repeated notification must not repeat the audio
	assert.equal(f.player.calls.filter((c) => c.startsWith("speak")).length, 1);
});

test("a summary without a detected language is read in the LESSON language (dictation), not the browser's", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [], dictationLanguage: "es" });
	f.state.stored.push(summary(1, { lang: undefined }));
	await f.announce();
	assert.ok(f.player.calls.includes("speak:Resumen 1|es"), f.player.calls.join(","));
});

test("tutor mode off: nothing autoplays", async () => {
	const f = await mountStrip({ tutorMode: false, stored: [] });
	f.state.stored.push(summary(1));
	await f.announce();
	assert.equal(f.player.calls.filter((c) => c.startsWith("speak")).length, 0);
	assert.equal(f.q("tutor-summary"), null, "off shows the invitation, not summaries");
});

test("other chats' announcements are ignored", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [] });
	f.state.stored.push(summary(1));
	await f.announce("chat_other");
	assert.equal(f.player.calls.filter((c) => c.startsWith("speak")).length, 0);
});

test("dictating cuts the voice at once and a summary arriving meanwhile stays silent", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [] });
	f.state.stored.push(summary(1));
	await f.announce();
	assert.equal(f.player.status, "speaking");
	const stopsBefore = f.player.calls.filter((c) => c === "stop").length;
	await act(async () => { setDictationActive(true); });
	assert.equal(f.player.status, "idle");
	assert.equal(f.player.calls.filter((c) => c === "stop").length, stopsBefore + 1);
	f.state.stored.push(summary(2));
	await f.announce();
	assert.equal(f.player.calls.filter((c) => c.startsWith("speak")).length, 1, "no speaking over the learner");
	assert.equal(f.q("tutor-summary")!.textContent, "Resumen 2", "it is still shown, just not spoken");
});

test("controls: pause/resume, replay and stop", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [summary(1)] });
	assert.ok(f.q("tutor-play") && !f.q("tutor-pause"));
	assert.equal((f.q("tutor-stop") as HTMLButtonElement).disabled, true);
	await f.click("tutor-play");
	assert.deepEqual(f.player.calls.filter((c) => c.startsWith("speak")), ["speak:Resumen 1|es"]);
	await f.click("tutor-pause");
	assert.equal(f.player.status, "paused");
	await f.click("tutor-pause"); // shows Resume while paused
	assert.equal(f.player.status, "speaking");
	await f.click("tutor-replay");
	assert.equal(f.player.calls.filter((c) => c.startsWith("speak")).length, 2);
	await f.click("tutor-stop");
	assert.equal(f.player.status, "idle");
});

test("the switch saves tutor mode; turning it off silences the voice", async () => {
	const f = await mountStrip({ tutorMode: false, stored: [] });
	assert.equal(f.q("toggle-tutor-mode")!.getAttribute("aria-checked"), "false");
	await f.click("toggle-tutor-mode");
	assert.deepEqual(f.state.puts, [{ tutorMode: true }]);
	assert.equal(f.q("toggle-tutor-mode")!.getAttribute("aria-checked"), "true");
	f.state.stored.push(summary(1));
	await f.announce();
	assert.equal(f.player.status, "speaking");
	await f.click("toggle-tutor-mode");
	assert.deepEqual(f.state.puts.at(-1), { tutorMode: false });
	assert.equal(f.player.status, "idle");
});

test("fail-soft: a broken summaries endpoint or an environment without voices never throws", async () => {
	const f = await mountStrip({ tutorMode: true, stored: [] });
	f.state.failTutorFetch = true;
	await f.announce();
	assert.ok(f.q("tutor-strip"));
	f.state.failTutorFetch = false;
	f.player.supported = false;
	f.state.stored.push(summary(1));
	await f.announce();
	assert.equal(f.q("tutor-play"), null, "no controls without speech support");
	assert.match(f.q("tutor-strip")!.textContent!, /no speech voices/);
});

test("a slow save shows the new state immediately; a failed save rolls it back", async () => {
	const f = await mountStrip({ tutorMode: false, stored: [] });
	let release!: () => void;
	f.state.putGate = new Promise<void>((resolve) => { release = resolve; });
	await act(async () => { f.q("toggle-tutor-mode")!.click(); });
	assert.equal(f.q("toggle-tutor-mode")!.getAttribute("aria-checked"), "true", "on at once, while the request is still in flight");
	assert.equal((f.q("toggle-tutor-mode") as HTMLButtonElement).disabled, true, "no double clicks while saving");
	await act(async () => { release(); });
	await f.settle();
	assert.equal(f.q("toggle-tutor-mode")!.getAttribute("aria-checked"), "true");
	assert.equal((f.q("toggle-tutor-mode") as HTMLButtonElement).disabled, false);

	f.state.putGate = undefined;
	f.state.failPut = true;
	await f.click("toggle-tutor-mode"); // try to turn it off; the server refuses
	assert.equal(f.q("toggle-tutor-mode")!.getAttribute("aria-checked"), "true", "rolled back to what is really saved");
	assert.match(f.q("tutor-error")!.textContent!, /Could not save/);
});

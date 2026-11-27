import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, test } from "node:test";
import { parseHTML } from "linkedom";
import { createRemoteTtsPlayer } from "../components/tts/remote-player.ts";
import { isNoveltyVoice, pickVoice, type TtsPlayer, type TtsStatus, type VoiceLike } from "../components/tts/tts-player.ts";
import { createTtsStore, ttsSection } from "../components/tts-preference.ts";
import { TtsSettingRows, sampleLine, voicesForLanguage } from "../components/tts-setting.tsx";
import { TutorStrip } from "../components/tutor-voice.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { FACTORY_SETTINGS, type TutorSummary, type UserSettings } from "../src/core/index.ts";

const factory = FACTORY_SETTINGS.tts;

class FakeSystem implements TtsPlayer {
	calls: string[] = [];
	status: TtsStatus = "idle";
	listeners = new Set<(s: TtsStatus) => void>();
	isSupported() { return true; }
	getStatus() { return this.status; }
	subscribe(l: (s: TtsStatus) => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
	set(s: TtsStatus) { this.status = s; for (const l of [...this.listeners]) l(s); }
	speak(text: string, o?: { lang?: string }) { this.calls.push(`speak:${text}|${o?.lang ?? ""}`); this.set("speaking"); }
	pause() { this.calls.push("pause"); this.set("paused"); }
	resume() { this.calls.push("resume"); this.set("speaking"); }
	stop() { this.calls.push("stop"); this.set("idle"); }
}

class FakeAudio {
	static all: FakeAudio[] = [];
	paused = true;
	onended: (() => void) | null = null;
	onerror: (() => void) | null = null;
	currentTime = 0;
	playError: Error | null = null;
	constructor(public src: string) { FakeAudio.all.push(this); }
	async play() { if (this.playError) throw this.playError; this.paused = false; }
	pause() { this.paused = true; }
}

function remote(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
	const system = new FakeSystem();
	const requests: { url: string; body: { text: string; lang?: string }; signal: AbortSignal }[] = [];
	const notes: (string | null)[] = [];
	const revoked: string[] = [];
	FakeAudio.all = [];
	const player = createRemoteTtsPlayer({
		fallback: system,
		onFallback: (m) => notes.push(m),
		request: (async (url: string, init: RequestInit) => {
			requests.push({ url, body: JSON.parse(init.body as string), signal: init.signal as AbortSignal });
			return respond(url, init);
		}) as unknown as typeof fetch,
		createAudio: (url) => new FakeAudio(url) as never,
		objectUrls: { create: () => "blob:fake", revoke: (u) => { revoked.push(u); } },
	});
	const statuses: TtsStatus[] = [];
	player.subscribe((s) => statuses.push(s));
	const flush = () => new Promise((r) => setImmediate(r));
	return { player, system, requests, notes, revoked, statuses, flush };
}
const audioResponse = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
const failure = (message: string, status = 502) => Response.json({ message }, { status });

describe("remote TTS player", () => {
	it("asks /api/tts, plays the audio, and reports success", async () => {
		const r = remote(() => audioResponse());
		r.player.speak("Hola mundo", { lang: "es" });
		assert.equal(r.player.getStatus(), "speaking", "fetching counts as speaking right away");
		await r.flush();
		assert.deepEqual(r.requests.map((q) => [q.url, q.body]), [["/api/tts", { text: "Hola mundo", lang: "es" }]]);
		assert.equal(FakeAudio.all[0]!.src, "blob:fake");
		assert.equal(FakeAudio.all[0]!.paused, false);
		assert.deepEqual(r.notes, [null], "a remote success clears any earlier fallback note");
		FakeAudio.all[0]!.onended?.();
		assert.equal(r.player.getStatus(), "idle");
		assert.deepEqual(r.revoked, ["blob:fake"], "the object URL is released");
		assert.deepEqual(r.system.calls.filter((c) => c.startsWith("speak")), []);
	});

	it("pauses, resumes and stops the audio; stop aborts an in-flight request", async () => {
		const r = remote(() => audioResponse());
		r.player.speak("uno");
		await r.flush();
		r.player.pause();
		assert.equal(r.player.getStatus(), "paused");
		assert.equal(FakeAudio.all[0]!.paused, true);
		r.player.resume();
		assert.equal(r.player.getStatus(), "speaking");
		assert.equal(FakeAudio.all[0]!.paused, false);
		r.player.stop();
		assert.equal(r.player.getStatus(), "idle");
		assert.ok(r.revoked.includes("blob:fake"));

		const slow = remote(() => new Promise<Response>(() => {}));
		slow.player.speak("lento");
		const signal = slow.requests[0]!.signal;
		slow.player.stop();
		assert.equal(signal.aborted, true);
		assert.equal(slow.player.getStatus(), "idle");
	});

	it("falls back to the system voice with the server's reason when the call fails", async () => {
		const r = remote(() => failure("Kokoro server unreachable at http://127.0.0.1:8880"));
		r.player.speak("hola", { lang: "es" });
		await r.flush();
		assert.deepEqual(r.notes, ["Kokoro server unreachable at http://127.0.0.1:8880"]);
		assert.deepEqual(r.system.calls.filter((c) => c.startsWith("speak")), ["speak:hola|es"]);
		assert.equal(r.player.getStatus(), "speaking", "status mirrors the system voice while it speaks");
		r.player.pause();
		assert.ok(r.system.calls.includes("pause"), "controls reach the voice that is actually playing");
		r.system.set("idle");
		assert.equal(r.player.getStatus(), "idle");
	});

	it("explains network failures, blocked autoplay and unplayable audio", async () => {
		const down = remote(() => { throw new TypeError("fetch failed"); });
		down.player.speak("x");
		await down.flush();
		assert.deepEqual(down.notes, ["Could not reach the voice server"]);

		const blocked = remote(() => audioResponse());
		const originalPlay = FakeAudio.prototype.play;
		FakeAudio.prototype.play = async () => { throw new DOMException("no gesture", "NotAllowedError"); };
		try {
			blocked.player.speak("y");
			await blocked.flush();
		} finally { FakeAudio.prototype.play = originalPlay; }
		assert.match(blocked.notes[0]!, /blocked autoplay/);
		assert.equal(blocked.system.calls.filter((c) => c.startsWith("speak")).length, 1);

		const broken = remote(() => audioResponse());
		broken.player.speak("z");
		await broken.flush();
		FakeAudio.all[0]!.onerror?.();
		assert.match(broken.notes.at(-1)!, /could not be played/);
	});

	it("drops a late response from a superseded request", async () => {
		let release!: (r: Response) => void;
		const first = new Promise<Response>((resolve) => { release = resolve; });
		let n = 0;
		const r = remote(() => (++n === 1 ? first : audioResponse()));
		r.player.speak("primero");
		r.player.speak("segundo");
		await r.flush();
		assert.equal(FakeAudio.all.length, 1, "only the newest request plays");
		release(audioResponse());
		await r.flush();
		assert.equal(FakeAudio.all.length, 1, "the old response is ignored");
		assert.deepEqual(r.system.calls.filter((c) => c.startsWith("speak")), []);
	});

	it("ignores empty text", () => {
		const r = remote(() => audioResponse());
		r.player.speak("   ");
		assert.equal(r.requests.length, 0);
		assert.equal(r.player.getStatus(), "idle");
	});
});

describe("tts settings store", () => {
	it("keeps defaults out of the saved section", () => {
		assert.deepEqual(ttsSection(factory, { provider: "kokoro" }, factory), { provider: "kokoro", kokoro: {}, gemini: {} });
		assert.deepEqual(ttsSection(factory, { gemini: { voice: "Kore", model: "gemini-x" } }, factory), {
			provider: "system", kokoro: {}, gemini: { model: "gemini-x", voice: "Kore" },
		});
		assert.deepEqual(ttsSection(factory, { kokoro: { url: "http://h:1", voice: "ef_dora" } }, factory).kokoro, { url: "http://h:1", voice: "ef_dora" });
		assert.deepEqual(ttsSection({ ...factory, gemini: { model: "gemini-x", voice: "Kore" } }, { provider: "gemini" }, factory).gemini, { model: "gemini-x", voice: "Kore" }, "unrelated fields are kept");
	});
	it("loads, saves through its own section, and is fail-soft", async () => {
		let record: UserSettings = { version: 1, tts: { provider: "gemini" } };
		const puts: unknown[] = [];
		const store = createTtsStore((async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return Response.json({ settings: record });
			assert.equal(url, "/api/settings/tts");
			puts.push(JSON.parse(init!.body as string));
			record = { ...record, tts: JSON.parse(init!.body as string) };
			return Response.json({ settings: record });
		}) as unknown as typeof fetch);
		await store.load();
		assert.equal(store.getSnapshot().settings?.provider, "gemini");
		assert.equal(await store.save({ provider: "kokoro" }), true);
		assert.deepEqual(puts, [{ provider: "kokoro" }]);
		assert.equal(store.getSnapshot().settings?.provider, "kokoro");
		const bad = createTtsStore((async () => Response.json({}, { status: 500 })) as unknown as typeof fetch);
		await bad.load();
		assert.match(bad.getSnapshot().error!, /Could not load/);
		assert.equal(await bad.save({ provider: "kokoro" }), false);
		assert.match(bad.getSnapshot().error!, /Could not save/);
	});
	it("greets in the learner's language", () => {
		assert.equal(sampleLine("es-419").lang, "es");
		assert.match(sampleLine("es").text, /^Hola/);
		assert.equal(sampleLine("fr-FR").lang, "fr");
		assert.equal(sampleLine("ja").lang, "en", "a language without a sample gets the English one");
		assert.equal(sampleLine(undefined).lang, "en");
	});
});

// ── integration: the strip and the settings rows ────────────────────────────

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });
const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });

async function mount(element: (source: NotifySource) => React.ReactNode, state: { record: UserSettings; stored?: TutorSummary[]; ttsFails?: boolean; voices?: VoiceLike[]; browserLanguage?: string }) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const out = { puts: [] as unknown[], ttsPosts: [] as { text: string; lang?: string }[], spoken: [] as string[], voicesUsed: [] as (string | null)[], langsUsed: [] as string[] };
	const handlers: Record<string, (d: string) => void> = {};
	const source: NotifySource = { close() {}, onOpen() {}, onEvent: (n, cb) => { handlers[n] = cb; } };
	FakeAudio.all = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
		navigator: { language: state.browserLanguage ?? "es-419", userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true,
		Audio: FakeAudio,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return Response.json({ settings: state.record });
			if (url === "/api/settings/tts" || url === "/api/settings/voice") {
				const body = JSON.parse(init!.body as string);
				out.puts.push(body);
				state.record = { ...state.record, [url.split("/").pop()!]: body };
				return Response.json({ settings: state.record });
			}
			if (url === "/api/tts") {
				out.ttsPosts.push(JSON.parse(init!.body as string));
				return state.ttsFails ? Response.json({ message: "Gemini voice needs a Google (Gemini) API key" }, { status: 503 }) : new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/wav" } });
			}
			if (url.endsWith("/tutor-voice")) return Response.json({ summaries: state.stored ?? [] });
			throw new Error(`unexpected fetch ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	// speechSynthesis for the system voice, recording what it speaks.
	class Utterance { constructor(public text: string) {} lang = ""; voice: unknown = null; onstart: null | (() => void) = null; onend: null | (() => void) = null; onerror: null | (() => void) = null; }
	for (const [key, value] of Object.entries({
		SpeechSynthesisUtterance: Utterance,
		speechSynthesis: { getVoices: () => state.voices ?? [], speak: (u: Utterance) => { out.spoken.push(u.text); out.voicesUsed.push((u.voice as { name?: string } | null)?.name ?? null); out.langsUsed.push(u.lang); }, cancel() {}, pause() {}, resume() {} },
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
	await act(async () => { root.render(<ServerEventsProvider connect={() => source}>{element(source)}</ServerEventsProvider>); });
	await act(async () => { notifySettingsSaved("tts"); notifySettingsSaved("voice"); notifySettingsSaved("dictation"); await new Promise((r) => setImmediate(r)); });
	await settle();
	return {
		out, state,
		q: (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`),
		announce: async () => { await act(async () => { handlers["tutor-voice-changed"]?.(JSON.stringify({ chatId: "chat_1" })); }); await settle(); },
		click: async (id: string) => { await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click(); }); await settle(); },
		pick: async (id: string, value: string) => {
			await act(async () => {
				const el = document.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!;
				// linkedom drops the selection if a later option is set to false afterwards: clear first, then pick.
				const options = Array.from(el.options);
				for (const o of options) o.selected = false;
				options.find((o) => o.value === value)!.selected = true;
				el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
				await new Promise((r) => setImmediate(r));
			});
			await settle();
		},
	};
}

const summary = (n: number): TutorSummary => ({ id: `tv_${n}`, anchorId: `m${n}`, text: `Resumen ${n}`, lang: "es", createdAt: "2026-01-01T00:00:00.000Z" });

test("with a remote provider the strip speaks through /api/tts, in the summary's language", async () => {
	const f = await mount(() => <TutorStrip chatId="chat_1" />, { record: { version: 1, voice: { tutorMode: true }, tts: { provider: "kokoro" } }, stored: [] });
	f.state.stored = [summary(1)];
	await f.announce();
	assert.deepEqual(f.out.ttsPosts, [{ text: "Resumen 1", lang: "es" }]);
	assert.equal(FakeAudio.all.length, 1, "the remote audio plays");
	assert.deepEqual(f.out.spoken, [], "the system voice stays silent");
	assert.equal(f.q("tutor-fallback"), null);
});

test("when the remote voice fails, the system voice reads it and the strip says why", async () => {
	const f = await mount(() => <TutorStrip chatId="chat_1" />, { record: { version: 1, voice: { tutorMode: true }, tts: { provider: "gemini" } }, stored: [], ttsFails: true });
	f.state.stored = [summary(1)];
	await f.announce();
	assert.deepEqual(f.out.spoken, ["Resumen 1"]);
	assert.match(f.q("tutor-fallback")!.textContent!, /Using the system voice instead: Gemini voice needs a Google \(Gemini\) API key/);
});

test("the default (system voice) never touches /api/tts", async () => {
	const f = await mount(() => <TutorStrip chatId="chat_1" />, { record: { version: 1, voice: { tutorMode: true } }, stored: [] });
	f.state.stored = [summary(1)];
	await f.announce();
	assert.deepEqual(f.out.ttsPosts, []);
	assert.deepEqual(f.out.spoken, ["Resumen 1"]);
});

test("Settings: choosing a provider saves the section and reveals its rows; Test voice reports a failure", async () => {
	const f = await mount(() => <TtsSettingRows />, { record: { version: 1, dictation: { language: "es" } } });
	assert.equal((f.q("tts-provider") as unknown as HTMLSelectElement).value, "system");
	assert.equal(f.q("row-tts-kokoro-url"), null);
	await f.pick("tts-provider", "kokoro");
	assert.deepEqual(f.out.puts, [{ provider: "kokoro", kokoro: {}, gemini: {} }]);
	assert.ok(f.q("row-tts-kokoro-url") && f.q("row-tts-kokoro-voice"));
	assert.match(f.q("tts-hint")!.textContent!, /docker run -p 8880:8880/);

	await f.pick("tts-provider", "gemini");
	assert.ok(f.q("row-tts-gemini-model") && f.q("tts-gemini-voice"));
	assert.equal((f.q("tts-gemini-voice") as unknown as HTMLSelectElement).value, "Sulafat");
	assert.equal(f.q("row-tts-kokoro-url"), null);
	assert.match(f.q("tts-hint")!.textContent!, /Google \(Gemini\) API key/);

	f.state.ttsFails = true;
	await f.click("tts-test");
	assert.deepEqual(f.out.ttsPosts, [{ text: sampleLine("es-419").text, lang: "es" }]);
	assert.match(f.q("tts-test-note")!.textContent!, /Could not use it \(Gemini voice needs a Google \(Gemini\) API key\); played with the system voice/);
	assert.equal(f.out.spoken.length, 1, "the failure is audible: the system voice read the sample");
});

// The exact Spanish voices Chrome reported on the owner's Mac (Nov 2026).
const CHROME_ES: VoiceLike[] = [
	{ name: "Eddy (Spanish (Spain))", lang: "es-ES", localService: true },
	{ name: "Eddy (Spanish (Mexico))", lang: "es-MX", localService: true },
	{ name: "Flo (Spanish (Mexico))", lang: "es-MX", localService: true },
	{ name: "Grandma (Spanish (Mexico))", lang: "es-MX", localService: true },
	{ name: "Mónica", lang: "es-ES", localService: true },
	{ name: "Paulina", lang: "es-MX", localService: true },
	{ name: "Reed (Spanish (Spain))", lang: "es-ES", localService: true },
	{ name: "Google español", lang: "es-ES", localService: false },
	{ name: "Google español de Estados Unidos", lang: "es-US", localService: false },
];

describe("choosing a system voice", () => {
	it("recognizes Apple's novelty voices by their nested-parentheses names", () => {
		assert.equal(isNoveltyVoice("Eddy (Spanish (Spain))"), true);
		assert.equal(isNoveltyVoice("Grandma (Spanish (Mexico))"), true);
		for (const ok of ["Mónica", "Paulina", "Diego (Enhanced)", "Isabela (Premium)", "Google español", "Samantha"]) assert.equal(isNoveltyVoice(ok), false, ok);
	});

	it("automatically prefers the good online Google voice, never a novelty one, and falls to a compact local voice offline", () => {
		for (const lang of ["es", "es-419"]) {
			assert.equal(pickVoice(CHROME_ES, lang)!.name, "Google español de Estados Unidos", lang);
		}
		assert.equal(pickVoice(CHROME_ES, "es-MX")!.name, "Paulina", "an exact locale narrows the choice first");
		assert.equal(pickVoice(CHROME_ES, "es-ES")!.name, "Google español");
		const offline = CHROME_ES.filter((v) => v.localService);
		assert.equal(pickVoice(offline, "es")!.name, "Paulina", "Latin-American Spanish before Spain's, compact before novelty");
		for (const v of CHROME_ES) if (isNoveltyVoice(v.name)) assert.notEqual(pickVoice(CHROME_ES, "es")!.name, v.name);
	});

	it("a downloaded Enhanced/Premium voice beats the compact ones", () => {
		const voices = [...CHROME_ES, { name: "Isabela (Enhanced)", lang: "es-AR", localService: true }];
		assert.equal(pickVoice(voices, "es")!.name, "Isabela (Enhanced)");
	});

	it("the learner's choice wins for its language, and is ignored for another", () => {
		const voices = [...CHROME_ES, { name: "Samantha", lang: "en-US", localService: true }];
		assert.equal(pickVoice(voices, "es", "Mónica")!.name, "Mónica");
		assert.equal(pickVoice(voices, "es-MX", "Mónica")!.name, "Mónica", "even over the exact-locale voice");
		assert.equal(pickVoice(voices, "es", "Eddy (Spanish (Spain))")!.name, "Eddy (Spanish (Spain))", "you may choose a novelty voice on purpose");
		assert.equal(pickVoice(voices, "en", "Mónica")!.name, "Samantha", "a Spanish voice is not used for an English summary");
		assert.equal(pickVoice(voices, "es", "Nobody")!.name, "Google español de Estados Unidos", "an uninstalled choice falls back to automatic");
	});

	it("the selector lists the learner's language, novelty voices last", () => {
		const names = voicesForLanguage([...CHROME_ES, { name: "Samantha", lang: "en-US" }], "es-419").map((v) => v.name);
		assert.deepEqual(names.slice(0, 4), ["Google español", "Google español de Estados Unidos", "Mónica", "Paulina"]);
		assert.ok(!names.includes("Samantha"));
		assert.equal(names.at(-1), "Reed (Spanish (Spain))");
		assert.deepEqual(voicesForLanguage([{ name: "Kyoko", lang: "ja-JP" }], "es").map((v) => v.name), ["Kyoko"], "no voice for the language → show what exists");
	});

	it("keeps the choice in the saved section only when set", () => {
		assert.deepEqual(ttsSection(factory, { system: { voice: "Paulina" } }, factory), { provider: "system", system: { voice: "Paulina" }, kokoro: {}, gemini: {} });
		assert.deepEqual(ttsSection({ ...factory, system: { voice: "Paulina" } }, { provider: "kokoro" }, factory).system, { voice: "Paulina" }, "unrelated changes keep it");
		assert.equal("system" in ttsSection({ ...factory, system: { voice: "Paulina" } }, { system: { voice: "" } }, factory), false, "Automatic clears it");
	});
});

test("Settings: the System voice selector lists installed voices, saves the choice, and Test voice uses it", async () => {
	const f = await mount(() => <TtsSettingRows />, { record: { version: 1, dictation: { language: "es" } }, voices: [...CHROME_ES, { name: "Samantha", lang: "en-US", localService: true }, { name: "Bells", lang: "en-US", localService: true }] });
	const select = f.q("tts-system-voice") as unknown as HTMLSelectElement;
	const options = Array.from(select.options).map((o) => o.textContent);
	assert.equal(options[0], "Automatic");
	assert.ok(options.includes("Mónica · es-ES") && options.includes("Paulina · es-MX"));
	assert.ok(options.includes("Google español · es-ES (online)"));
	assert.ok(!options.some((o) => /Samantha|Bells/.test(o ?? "")), "only the lesson language (your dictation language, not the browser's)");
	assert.equal(options.at(-1), "Reed (Spanish (Spain)) · es-ES", "novelty voices at the end");
	assert.equal(select.value, "");

	await f.pick("tts-system-voice", "Paulina");
	assert.deepEqual(f.out.puts, [{ provider: "system", system: { voice: "Paulina" }, kokoro: {}, gemini: {} }]);
	assert.equal((f.q("tts-system-voice") as unknown as HTMLSelectElement).value, "Paulina");

	await f.click("tts-test");
	assert.deepEqual(f.out.voicesUsed, ["Paulina"]);

	await f.pick("tts-system-voice", "");
	assert.deepEqual(f.out.puts.at(-1), { provider: "system", kokoro: {}, gemini: {} }, "Automatic removes the saved voice");
});

test("the tutor strip reads with the chosen voice, not Eddy", async () => {
	const f = await mount(() => <TutorStrip chatId="chat_1" />, { record: { version: 1, voice: { tutorMode: true }, tts: { system: { voice: "Mónica" } } }, stored: [], voices: CHROME_ES });
	f.state.stored = [summary(1)];
	await f.announce();
	assert.deepEqual(f.out.voicesUsed, ["Mónica"]);
});

test("the tutor strip without a choice picks a good automatic voice (the original bug: Eddy)", async () => {
	const f = await mount(() => <TutorStrip chatId="chat_1" />, { record: { version: 1, voice: { tutorMode: true } }, stored: [], voices: CHROME_ES });
	f.state.stored = [summary(1)];
	await f.announce();
	assert.equal(f.out.voicesUsed[0], "Google español de Estados Unidos");
});

test("a saved voice from another language is shown as such, not as a blank selector (the owner had Google US English with Spanish lessons)", async () => {
	const f = await mount(() => <TtsSettingRows />, {
		record: { version: 1, dictation: { language: "es" }, tts: { system: { voice: "Google US English" } } },
		voices: [...CHROME_ES, { name: "Google US English", lang: "en-US", localService: false }],
	});
	const select = f.q("tts-system-voice") as unknown as HTMLSelectElement;
	const labels = Array.from(select.options).map((o) => o.textContent);
	assert.ok(labels.includes("Google US English (another language: not used)"), labels.join(" | "));
	assert.equal(select.value, "Google US English");
	assert.ok(!labels.includes("Google US English · en-US (online)"), "English voices are not offered for Spanish lessons");
	await f.pick("tts-system-voice", "Paulina");
	assert.deepEqual(f.out.puts.at(-1), { provider: "system", system: { voice: "Paulina" }, kokoro: {}, gemini: {} });
	const gone = Array.from((f.q("tts-system-voice") as unknown as HTMLSelectElement).options).map((o) => o.textContent);
	assert.ok(!gone.some((l) => /another language/.test(l ?? "")), "choosing a Spanish voice replaces it");
});

// The owner's real situation: Chrome/macOS in ENGLISH, lessons and dictation in SPANISH.
const ENGLISH_BROWSER = "en-US";

test("Settings with an English browser and Spanish lessons: the test phrase is Spanish, and each voice you pick is the one that speaks", async () => {
	const f = await mount(() => <TtsSettingRows />, {
		record: { version: 1, dictation: { language: "es" } }, voices: [...CHROME_ES, { name: "Samantha", lang: "en-US", localService: true }], browserLanguage: ENGLISH_BROWSER,
	});
	assert.ok(!Array.from((f.q("tts-system-voice") as unknown as HTMLSelectElement).options).some((o) => /Samantha/.test(o.textContent ?? "")), "no English voices for Spanish lessons");

	await f.pick("tts-system-voice", "Paulina");
	await f.click("tts-test");
	assert.deepEqual(f.out.voicesUsed, ["Paulina"]);
	assert.equal(f.out.spoken[0], sampleLine("es").text, "the test phrase is in Spanish");
	assert.equal(f.out.langsUsed[0], "es");

	await f.pick("tts-system-voice", "Mónica");
	await f.click("tts-test");
	assert.deepEqual(f.out.voicesUsed, ["Paulina", "Mónica"], "changing the voice changes the voice that speaks");

	await f.pick("tts-system-voice", "");
	await f.click("tts-test");
	assert.equal(f.out.voicesUsed[2], "Google español de Estados Unidos", "Automatic = the good Spanish voice, not an English one");
});

test("the tutor strip with an English browser reads a summary WITHOUT a detected language in Spanish, with the chosen voice", async () => {
	const noLang = { id: "tv_1", anchorId: "m1", text: "Resumen sin idioma detectado", createdAt: "2026-01-01T00:00:00.000Z" } as TutorSummary;
	const f = await mount(() => <TutorStrip chatId="chat_1" />, {
		record: { version: 1, dictation: { language: "es" }, voice: { tutorMode: true }, tts: { system: { voice: "Mónica" } } },
		stored: [], voices: [...CHROME_ES, { name: "Samantha", lang: "en-US", localService: true }], browserLanguage: ENGLISH_BROWSER,
	});
	f.state.stored = [noLang];
	await f.announce();
	assert.deepEqual(f.out.voicesUsed, ["Mónica"], "the chosen Spanish voice, not an English one");
	assert.equal(f.out.langsUsed[0], "es");
	await f.click("tutor-replay");
	assert.deepEqual(f.out.voicesUsed, ["Mónica", "Mónica"], "Play uses it too");
});

test("without a choice, an English browser still reads a language-less Spanish summary with a Spanish voice", async () => {
	const noLang = { id: "tv_1", anchorId: "m1", text: "Resumen sin idioma detectado", createdAt: "2026-01-01T00:00:00.000Z" } as TutorSummary;
	const f = await mount(() => <TutorStrip chatId="chat_1" />, {
		record: { version: 1, dictation: { language: "es" }, voice: { tutorMode: true } },
		stored: [], voices: [...CHROME_ES, { name: "Samantha", lang: "en-US", localService: true }, { name: "Fred", lang: "en-US", localService: true }], browserLanguage: ENGLISH_BROWSER,
	});
	f.state.stored = [noLang];
	await f.announce();
	assert.equal(f.out.voicesUsed[0], "Google español de Estados Unidos");
});

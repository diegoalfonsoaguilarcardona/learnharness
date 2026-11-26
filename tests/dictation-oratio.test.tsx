import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { parseHTML } from "linkedom";
import { DictationBar, finishDictation, useDictation, type Dictation } from "../components/dictation.tsx";
import { chunkFilename } from "../components/dictation-transport-oratio.ts";
import { ORATIO_CHUNK_MS, ORATIO_KEYLESS, type UserSettings } from "../src/core/index.ts";

class Recorder {
	static all: Recorder[] = [];
	static isTypeSupported = () => true;
	state: "inactive" | "recording" = "inactive";
	mimeType = "audio/webm;codecs=opus";
	ondataavailable: ((e: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor(readonly stream: unknown, readonly options: Record<string, unknown>) { Recorder.all.push(this); }
	start() { this.state = "recording"; }
	stop() {
		this.state = "inactive";
		// Real recorders deliver the blob, then fire stop — asynchronously.
		queueMicrotask(() => {
			this.ondataavailable?.({ data: new Blob([`audio-${Recorder.all.indexOf(this)}`], { type: this.mimeType }) });
			this.onstop?.();
		});
	}
}
class Socket { static all: unknown[] = []; constructor() { Socket.all.push(this); } }
class AudioGraph {
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet { port = {}; connect() {} disconnect() {} }

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function fixture(provider: Record<string, unknown> = { provider: "oratio", oratio: { mode: "local" } }) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = {
		record: { version: 1, dictation: { language: "es-419" }, dictationProvider: provider } as unknown as UserSettings,
		preflight: { status: 200, message: "" },
		uploads: [] as { language: string; name: string; text: string }[],
		replies: [] as (Response | Error)[],
		/** When set, uploads wait for it — a slow transcription. */
		gate: undefined as Promise<void> | undefined,
		stops: 0,
		appends: [] as string[],
	};
	Recorder.all = []; Socket.all = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { state.stops++; } }] }) } },
		MediaRecorder: Recorder, WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet,
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return Response.json({ settings: state.record });
			assert.equal(url, "/api/stt/oratio");
			if (!init) {
				return state.preflight.status === 200
					? Response.json({ ok: true })
					: Response.json({ message: state.preflight.message }, { status: state.preflight.status });
			}
			const form = init.body as FormData;
			const file = form.get("audio") as File;
			state.uploads.push({ language: String(form.get("language")), name: file.name, text: await file.text() });
			await state.gate;
			const reply = state.replies.shift() ?? Response.json({ text: `chunk ${state.uploads.length}` });
			if (reply instanceof Error) throw reply;
			return reply;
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
	let latest!: Dictation;
	function Harness() {
		latest = useDictation({ append: (text) => state.appends.push(text) });
		return <DictationBar dictation={latest} />;
	}
	const root = createRoot(document.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<Harness />); });
	return { state, get dictation() { return latest; } };
}

afterEach(async () => {
	mock.timers.reset();
	await dispose?.(); restore?.(); dispose = undefined; restore = undefined;
});

const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });

test("names the chunk after its real container (whisper decodes by extension)", () => {
	assert.equal(chunkFilename("audio/webm;codecs=opus"), "audio.webm");
	assert.equal(chunkFilename("audio/mp4"), "audio.m4a");
	assert.equal(chunkFilename("audio/ogg"), "audio.ogg");
});

test("Oratio records opus (no WebSocket), uploads on stop with the dictation language, and appends once", async () => {
	const f = await fixture();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.phase, "recording");
	assert.equal(Socket.all.length, 0, "Oratio never opens the Deepgram socket");
	assert.equal(Recorder.all.length, 1);
	assert.equal(Recorder.all[0]!.options.mimeType, "audio/webm;codecs=opus");
	assert.equal(Recorder.all[0]!.options.audioBitsPerSecond, 32_000);
	assert.equal(f.state.uploads.length, 0, "nothing uploads while the first chunk is still recording");

	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.phase, "idle");
	assert.deepEqual(f.state.uploads.map((u) => [u.language, u.name]), [["es-419", "audio.webm"]]);
	assert.deepEqual(f.state.appends, ["chunk 1"]);
	assert.equal(f.state.stops, 1, "the mic is released");
});

test("rotates the recorder every chunk window and joins the texts in speaking order", async () => {
	const f = await fixture();
	mock.timers.enable({ apis: ["setTimeout"] });
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(Recorder.all.length, 1);
	await act(async () => { mock.timers.tick(ORATIO_CHUNK_MS); });
	await settle();
	assert.equal(Recorder.all.length, 2, "a fresh recorder takes over");
	assert.equal(f.state.uploads.length, 1, "the finished chunk uploads while recording continues");
	assert.equal(f.dictation.phase, "recording");
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.deepEqual(f.state.uploads.map((u) => u.text), ["audio-0", "audio-1"], "chunks upload in order");
	assert.deepEqual(f.state.appends, ["chunk 1 chunk 2"]);
});

test("a missing token fails at the click with the keyless line — no recorder, mic released", async () => {
	const f = await fixture({ provider: "oratio", oratio: { mode: "server" } });
	f.state.preflight = { status: 503, message: ORATIO_KEYLESS };
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.dictation.error, ORATIO_KEYLESS);
	assert.equal(Recorder.all.length, 0);
	assert.equal(f.state.stops, 1);
	assert.deepEqual(f.state.appends, []);
});

test("a failed final upload surfaces the server's message and appends nothing", async () => {
	const f = await fixture();
	f.state.replies.push(Response.json({ message: "Oratio rejected the token (401)" }, { status: 502 }));
	await act(async () => { f.dictation.toggle(); });
	await settle();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.dictation.error, "Oratio rejected the token (401)");
	assert.deepEqual(f.state.appends, []);
});

test("Esc (cancel) during Oratio recording discards the audio: no upload, no append", async () => {
	const f = await fixture();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	await act(async () => { f.dictation.cancel(); });
	await settle();
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.state.uploads.length, 0);
	assert.deepEqual(f.state.appends, []);
	assert.equal(f.state.stops, 1);
});

const text = (testid: string) => document.querySelector(`[data-testid="${testid}"]`)?.textContent ?? null;
const livePulse = () => document.querySelector(".animate-pulse");

test("submitting without Stop: the bar stops looking live and says Transcribiendo… until the text lands", async () => {
	const f = await fixture();
	let release!: () => void;
	f.state.gate = new Promise<void>((resolve) => { release = resolve; });
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.phase, "recording");
	assert.equal(text("dictation-toggle"), "Stop");
	assert.ok(livePulse(), "recording shows the live red dot");

	// A submit awaits finishDictation() — it must put the run into the stopping state right away.
	let finished = false;
	let done!: Promise<void>;
	await act(async () => { done = finishDictation().then(() => { finished = true; }); });
	await settle();
	assert.equal(f.dictation.phase, "stopping");
	assert.equal(finished, false, "submit waits for the transcript");
	assert.equal(text("dictation-toggle"), "Transcribiendo…");
	assert.equal(livePulse(), null, "no live red dot while transcribing");
	assert.equal((document.querySelector('[data-testid="dictation-toggle"]') as HTMLButtonElement).disabled, true);
	assert.deepEqual(f.state.appends, []);

	await act(async () => { release(); await done; });
	await settle();
	assert.equal(finished, true);
	assert.deepEqual(f.state.appends, ["chunk 1"]);
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.state.stops, 1, "the mic was released");
});

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_VOICE, DEFAULT_KOKORO_URL, GEMINI_VOICES, isTtsProvider, kokoroVoiceFor, pcmToWav,
} from "../src/core/tts.ts";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseTtsSettingsBody } from "../src/server/settings-body.ts";
import { GEMINI_NEEDS_KEY, listKokoroVoices, synthesizeSpeech, ttsConfigError, type TtsConfig } from "../src/server/tts.ts";

const base: TtsConfig = FACTORY_SETTINGS.tts;
const kokoro: TtsConfig = { ...base, provider: "kokoro" };
const gemini: TtsConfig = { ...base, provider: "gemini" };

describe("tts core", () => {
	it("defaults to the system voice, Kokoro's port and Google's current model with the warm voice", () => {
		assert.equal(base.provider, "system");
		assert.equal(base.kokoro.url, "http://127.0.0.1:8880");
		assert.equal(DEFAULT_KOKORO_URL, base.kokoro.url);
		assert.equal(base.gemini.model, DEFAULT_GEMINI_MODEL);
		assert.equal(base.gemini.voice, "Sulafat");
		assert.equal(DEFAULT_GEMINI_VOICE, "Sulafat");
		assert.equal(GEMINI_VOICES.length, 30);
		assert.ok(GEMINI_VOICES.includes("Sulafat"));
		assert.ok(isTtsProvider("kokoro") && !isTtsProvider("elevenlabs"));
	});

	it("picks a Kokoro voice by the language letter, preferring female voices", () => {
		const voices = ["af_heart", "af_bella", "am_adam", "bf_emma", "em_alex", "ef_dora", "ff_siwis", "pm_alex", "pf_dora", "jf_alpha"];
		assert.equal(kokoroVoiceFor(voices, "es"), "ef_dora");
		assert.equal(kokoroVoiceFor(voices, "es-419"), "ef_dora");
		assert.equal(kokoroVoiceFor(voices, "en"), "af_heart");
		assert.equal(kokoroVoiceFor(voices, undefined), "af_heart", "no language → English");
		assert.equal(kokoroVoiceFor(voices, "pt-BR"), "pf_dora");
		assert.equal(kokoroVoiceFor(["em_alex", "em_santa"], "es"), "em_alex", "a male voice when no female exists");
		assert.equal(kokoroVoiceFor(voices, "de"), undefined, "Kokoro has no German");
		assert.equal(kokoroVoiceFor(["af_heart"], "es"), undefined, "no Spanish voice installed");
	});

	it("wraps raw PCM in a valid WAV header", () => {
		const pcm = new Uint8Array([1, 2, 3, 4, 5, 6]);
		const wav = pcmToWav(pcm, 24_000);
		const view = new DataView(wav.buffer);
		assert.equal(String.fromCharCode(...wav.subarray(0, 4)), "RIFF");
		assert.equal(String.fromCharCode(...wav.subarray(8, 12)), "WAVE");
		assert.equal(view.getUint32(4, true), 36 + pcm.length);
		assert.equal(view.getUint16(22, true), 1, "mono");
		assert.equal(view.getUint32(24, true), 24_000);
		assert.equal(view.getUint16(34, true), 16, "16-bit");
		assert.equal(view.getUint32(40, true), pcm.length);
		assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4, 5, 6]);
	});
});

describe("tts settings", () => {
	it("resolves from a stored delta and drops invalid pieces on read", () => {
		const record = sanitizeUserSettings({ version: 1, tts: { provider: "gemini", kokoro: { url: "localhost:9000/", voice: "bad voice!" }, gemini: { voice: "Kore", model: "has space" } } });
		const tts = resolveSettings(record).tts;
		assert.equal(tts.provider, "gemini");
		assert.equal(tts.kokoro.url, "http://localhost:9000", "a bare local host gets http (local servers rarely speak TLS)");
		assert.equal(tts.kokoro.voice, "", "invalid voice dropped → automatic");
		assert.equal(tts.gemini.voice, "Kore");
		assert.equal(tts.gemini.model, DEFAULT_GEMINI_MODEL, "invalid model dropped");
		for (const junk of [null, [], "kokoro", { provider: "elevenlabs" }]) {
			assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, tts: junk })).tts.provider, "system");
		}
		assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, voice: { tutorMode: true } })).tts.provider, "system", "tts is its own section");
	});
	it("the system voice is stored by name and validated", () => {
		const stored = sanitizeUserSettings({ version: 1, tts: { system: { voice: "Diego (Enhanced)" } } });
		assert.equal(resolveSettings(stored).tts.system.voice, "Diego (Enhanced)");
		assert.equal(resolveSettings(null).tts.system.voice, "", "automatic by default");
		for (const bad of [{ system: { voice: 3 } }, { system: { voice: "a\nb" } }, { system: "x" }]) {
			assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, tts: bad })).tts.system.voice, "");
		}
		assert.deepEqual(parseTtsSettingsBody({ system: { voice: " Paulina " } }), { ok: true, settings: { system: { voice: "Paulina" } } });
		assert.deepEqual(parseTtsSettingsBody({ system: { voice: "" } }), { ok: true, settings: {} });
		for (const bad of [{ system: "x" }, { system: { voice: 3 } }, { system: { voice: "a\tb" } }]) assert.equal(parseTtsSettingsBody(bad).ok, false, JSON.stringify(bad));
	});
	it("the PUT parser is strict, and empty strings mean unset", () => {
		assert.deepEqual(parseTtsSettingsBody({ provider: "kokoro", kokoro: { url: "http://127.0.0.1:8880/", voice: "" }, gemini: { model: "", voice: "Kore" } }), {
			ok: true, settings: { provider: "kokoro", kokoro: { url: "http://127.0.0.1:8880" }, gemini: { voice: "Kore" } },
		});
		assert.deepEqual(parseTtsSettingsBody({}), { ok: true, settings: {} });
		for (const bad of [null, [], { provider: "x" }, { kokoro: "x" }, { kokoro: { url: "ftp://h" } }, { kokoro: { voice: "a b" } }, { gemini: { model: "a b" } }, { gemini: { voice: 3 } }, { gemini: "x" }]) {
			assert.equal(parseTtsSettingsBody(bad).ok, false, JSON.stringify(bad));
		}
	});
});

const json = (body: unknown, status = 200) => Response.json(body, { status });
const recorder = (respond: (url: string, init: RequestInit) => Response | Promise<Response>) => {
	const calls: { url: string; init: RequestInit }[] = [];
	const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init: init ?? {} }); return respond(url, init ?? {}); }) as unknown as typeof fetch;
	return { calls, fetchImpl };
};
const bodyOf = (c: { init: RequestInit }) => JSON.parse(c.init.body as string);
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

describe("synthesizeSpeech", () => {
	it("refuses empty or oversized text and the system provider before any network", async () => {
		const { calls, fetchImpl } = recorder(() => json({}));
		assert.equal((await synthesizeSpeech({ text: "  ", config: kokoro, geminiKey: undefined, fetchImpl })).ok, false);
		const long = await synthesizeSpeech({ text: "x".repeat(2001), config: kokoro, geminiKey: undefined, fetchImpl });
		assert.ok(!long.ok && long.status === 413);
		const system = await synthesizeSpeech({ text: "hola", config: base, geminiKey: undefined, fetchImpl });
		assert.ok(!system.ok && system.status === 400);
		assert.equal(calls.length, 0);
		assert.equal(ttsConfigError(gemini, undefined), GEMINI_NEEDS_KEY);
		assert.equal(ttsConfigError(gemini, "k"), null);
		assert.equal(ttsConfigError(kokoro, undefined), null);
	});

	describe("Kokoro", () => {
		it("lists voices, picks one for the language and posts the OpenAI-style request", async () => {
			const { calls, fetchImpl } = recorder((url) => url.endsWith("/v1/audio/voices")
				? json({ voices: ["af_heart", "ef_dora", "em_alex"] })
				: new Response(new Uint8Array([9, 9, 9]), { headers: { "content-type": "audio/mpeg" } }));
			const r = await synthesizeSpeech({ text: "hola mundo", lang: "es", config: kokoro, geminiKey: undefined, fetchImpl });
			assert.ok(r.ok);
			assert.deepEqual([...r.audio], [9, 9, 9]);
			assert.equal(r.contentType, "audio/mpeg");
			assert.equal(calls[0]!.url, "http://127.0.0.1:8880/v1/audio/voices");
			assert.equal(calls[1]!.url, "http://127.0.0.1:8880/v1/audio/speech");
			assert.deepEqual(bodyOf(calls[1]!), { model: "kokoro", input: "hola mundo", voice: "ef_dora", response_format: "mp3" });
		});
		it("uses the voice chosen in settings without listing", async () => {
			const { calls, fetchImpl } = recorder(() => new Response(new Uint8Array([1])));
			await synthesizeSpeech({ text: "hi", lang: "en", config: { ...kokoro, kokoro: { url: "http://h:1", voice: "am_adam" } }, geminiKey: undefined, fetchImpl });
			assert.equal(calls.length, 1);
			assert.equal(calls[0]!.url, "http://h:1/v1/audio/speech");
			assert.equal(bodyOf(calls[0]!).voice, "am_adam");
		});
		it("falls back to known voices when the list is unreadable, and reports a language it has no voice for", async () => {
			const noList = recorder((url) => url.endsWith("/voices") ? json({}, 404) : new Response(new Uint8Array([1])));
			await synthesizeSpeech({ text: "bonjour", lang: "fr", config: kokoro, geminiKey: undefined, fetchImpl: noList.fetchImpl });
			assert.equal(bodyOf(noList.calls[1]!).voice, "ff_siwis");
			const german = recorder((url) => url.endsWith("/voices") ? json({ voices: ["af_heart"] }) : new Response(new Uint8Array([1])));
			const r = await synthesizeSpeech({ text: "hallo", lang: "de", config: kokoro, geminiKey: undefined, fetchImpl: german.fetchImpl });
			assert.ok(!r.ok && r.status === 422 && /no voice for "de"/.test(r.message));
			assert.equal(german.calls.length, 1, "no synthesis call for an unsupported language");
			assert.deepEqual(await listKokoroVoices("http://x", (async () => json(["a_b", "c_d"])) as unknown as typeof fetch), ["a_b", "c_d"]);
		});
		it("explains an unreachable server and surfaces the server's own error", async () => {
			const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
			const r = await synthesizeSpeech({ text: "hi", lang: "en", config: kokoro, geminiKey: undefined, fetchImpl: down });
			assert.ok(!r.ok && /unreachable at http:\/\/127\.0\.0\.1:8880/.test(r.message) && /docker run/.test(r.message));
			const bad = recorder((url) => url.endsWith("/voices") ? json({ voices: ["af_heart"] }) : json({ detail: "voice not found" }, 400));
			const r2 = await synthesizeSpeech({ text: "hi", lang: "en", config: kokoro, geminiKey: undefined, fetchImpl: bad.fetchImpl });
			assert.ok(!r2.ok && /Kokoro failed \(400\): voice not found/.test(r2.message));
		});
	});

	describe("Gemini", () => {
		const wavBytes = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 7, 7];
		const okBody = (data: string, mimeType?: string) => ({ candidates: [{ content: { parts: [{ inlineData: { data, ...(mimeType ? { mimeType } : {}) } }] } }] });

		it("needs the key before any call", async () => {
			const { calls, fetchImpl } = recorder(() => json({}));
			const r = await synthesizeSpeech({ text: "hola", config: gemini, geminiKey: undefined, fetchImpl });
			assert.ok(!r.ok && r.status === 503 && r.message === GEMINI_NEEDS_KEY);
			assert.equal(calls.length, 0);
		});
		it("posts the documented request with the key in a header, and passes a WAV through", async () => {
			const { calls, fetchImpl } = recorder(() => json(okBody(b64(wavBytes), "audio/wav")));
			const r = await synthesizeSpeech({ text: "hola", config: gemini, geminiKey: "SECRET-KEY-123", fetchImpl });
			assert.ok(r.ok);
			assert.equal(r.contentType, "audio/wav");
			assert.deepEqual([...r.audio], wavBytes);
			assert.equal(calls[0]!.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent");
			assert.deepEqual(calls[0]!.init.headers, { "Content-Type": "application/json", "x-goog-api-key": "SECRET-KEY-123" });
			assert.ok(!calls[0]!.url.includes("SECRET-KEY-123"), "the key is never in the URL");
			assert.deepEqual(bodyOf(calls[0]!), {
				contents: [{ role: "user", parts: [{ text: "hola" }] }],
				generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: "Sulafat" } } },
			});
		});
		it("wraps headerless PCM (audio/L16) in a WAV using the advertised rate", async () => {
			const { fetchImpl } = recorder(() => json(okBody(b64([1, 2, 3, 4]), "audio/L16;codec=pcm;rate=24000")));
			const r = await synthesizeSpeech({ text: "x", config: gemini, geminiKey: "k", fetchImpl });
			assert.ok(r.ok && r.contentType === "audio/wav");
			assert.equal(String.fromCharCode(...r.audio.subarray(0, 4)), "RIFF");
			assert.deepEqual([...r.audio.subarray(44)], [1, 2, 3, 4]);
		});
		it("retries once with the older voice shape when the API rejects the documented one", async () => {
			let n = 0;
			const { calls, fetchImpl } = recorder(() => (++n === 1
				? json({ error: { message: 'Invalid JSON payload received. Unknown name "voice" at generation_config' } }, 400)
				: json(okBody(b64(wavBytes), "audio/wav"))));
			const r = await synthesizeSpeech({ text: "hola", config: { ...gemini, gemini: { model: "m", voice: "Kore" } }, geminiKey: "k", fetchImpl });
			assert.ok(r.ok);
			assert.equal(calls.length, 2);
			assert.deepEqual(bodyOf(calls[1]!).generationConfig.speechConfig.voiceConfig, { prebuiltVoiceConfig: { voiceName: "Kore" } });
		});
		it("reports key, quota and generic failures without leaking the key", async () => {
			for (const [status, pattern] of [[403, /rejected the key \(403\)/], [429, /rate limit or quota/], [500, /Gemini failed \(500\)/]] as const) {
				const { fetchImpl } = recorder(() => json({ error: { message: `boom ${status}` } }, status));
				const r = await synthesizeSpeech({ text: "x", config: gemini, geminiKey: "SECRET-KEY-123", fetchImpl });
				assert.ok(!r.ok && pattern.test(r.message), r.ok ? "" : r.message);
				assert.ok(!r.ok && !r.message.includes("SECRET-KEY-123"));
			}
			const empty = recorder(() => json({ candidates: [] }));
			const r = await synthesizeSpeech({ text: "x", config: gemini, geminiKey: "k", fetchImpl: empty.fetchImpl });
			assert.ok(!r.ok && /no audio/.test(r.message));
		});
	});
});

const testData = mkdtempSync(path.join(tmpdir(), "lh-tts-"));
process.env.LH_DATA_DIR = testData;
const savedKey = process.env.GEMINI_API_KEY;
const realFetch = globalThis.fetch;
after(() => {
	rmSync(testData, { recursive: true, force: true });
	globalThis.fetch = realFetch;
	if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
});

describe("POST /api/tts", () => {
	it("validates the body, applies the stored provider and returns the audio with its content type", async () => {
		const { writeSettings } = await import("../src/store/settings.ts");
		const { POST } = await import("../app/api/tts/route.ts");
		const post = (body: unknown) => POST(new Request("http://localhost/api/tts", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
		delete process.env.GEMINI_API_KEY;

		writeSettings({ version: 1 });
		assert.equal((await post({ text: "hola" })).status, 400, "the system voice is not served by the server");
		assert.equal((await post("not json")).status, 400);
		assert.equal((await post({ nope: 1 })).status, 400);

		writeSettings({ version: 1, tts: { provider: "gemini" } });
		const keyless = await post({ text: "hola" });
		assert.equal(keyless.status, 503);
		assert.match(((await keyless.json()) as { message: string }).message, /Google \(Gemini\) API key/);

		process.env.GEMINI_API_KEY = "k".repeat(30);
		let seen: { url: string; key: string | null } | null = null;
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			seen = { url, key: (init.headers as Record<string, string>)["x-goog-api-key"] ?? null };
			return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from([1, 2]).toString("base64"), mimeType: "audio/L16;rate=24000" } }] } }] });
		}) as unknown as typeof fetch;
		const ok = await post({ text: "hola", lang: "es" });
		assert.equal(ok.status, 200);
		assert.equal(ok.headers.get("content-type"), "audio/wav");
		assert.equal(ok.headers.get("cache-control"), "no-store");
		assert.equal(new Uint8Array(await ok.arrayBuffer()).length, 46);
		assert.deepEqual(seen, { url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent", key: "k".repeat(30) });

		writeSettings({ version: 1, tts: { provider: "kokoro", kokoro: { url: "http://127.0.0.1:8880" } } });
		globalThis.fetch = (async () => { throw new TypeError("refused"); }) as unknown as typeof fetch;
		const down = await post({ text: "hola", lang: "es" });
		assert.equal(down.status, 502);
		assert.match(((await down.json()) as { message: string }).message, /Kokoro server unreachable/);
	});
});

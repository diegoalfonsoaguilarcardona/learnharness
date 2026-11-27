import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	DEFAULT_ORATIO_LOCAL_URL, normalizeOratioUrl, whisperLanguage,
} from "../src/core/dictation.ts";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { validateKeyShape } from "../src/core/auth-keys.ts";
import { parseDictationProviderSettingsBody } from "../src/server/settings-body.ts";
import { oratioConfigError, transcribeWithOratio, type OratioConfig } from "../src/server/oratio-stt.ts";

const server: OratioConfig = { mode: "server", serverUrl: "https://oratio.example.com", localUrl: DEFAULT_ORATIO_LOCAL_URL };
const local: OratioConfig = { ...server, mode: "local" };
const audio = new Blob(["fake-opus"], { type: "audio/webm" });

describe("Oratio pure helpers", () => {
	it("normalizes URLs like the Mac app (scheme added, slash/query dropped, http(s) only)", () => {
		assert.equal(normalizeOratioUrl("oratio.vercel.app/"), "https://oratio.vercel.app");
		assert.equal(normalizeOratioUrl("  http://127.0.0.1:2022/ "), "http://127.0.0.1:2022");
		assert.equal(normalizeOratioUrl("https://a.example.com/base/?x=1#y"), "https://a.example.com/base");
		for (const bad of ["", "   ", "ftp://host", "javascript:alert(1)", 42, null, undefined]) {
			assert.equal(normalizeOratioUrl(bad), null, String(bad));
		}
	});
	it("a scheme-less LOCAL URL defaults to http, a hosted one to https", () => {
		assert.equal(normalizeOratioUrl("127.0.0.1:2022", "http"), "http://127.0.0.1:2022");
		assert.equal(normalizeOratioUrl("127.0.0.1:2022"), "https://127.0.0.1:2022");
		assert.equal(normalizeOratioUrl("https://x.dev", "http"), "https://x.dev", "an explicit scheme always wins");
		const stored = sanitizeUserSettings({ version: 1, dictationProvider: { oratio: { localUrl: "127.0.0.1:2022", serverUrl: "o.example.com" } } });
		assert.deepEqual(resolveSettings(stored).dictationProvider.oratio, { mode: "server", serverUrl: "https://o.example.com", localUrl: "http://127.0.0.1:2022" });
		assert.deepEqual(parseDictationProviderSettingsBody({ oratio: { localUrl: "localhost:2022", serverUrl: "o.example.com" } }), {
			ok: true, settings: { oratio: { serverUrl: "https://o.example.com", localUrl: "http://localhost:2022" } },
		});
	});
	it("maps dictation languages to whisper codes", () => {
		assert.equal(whisperLanguage("multi"), "auto");
		assert.equal(whisperLanguage("es-419"), "es");
		assert.equal(whisperLanguage("en-GB"), "en");
		assert.equal(whisperLanguage("pt"), "pt");
	});
	it("accepts Oratio tokens by shape and rejects short or spaced pastes", () => {
		assert.deepEqual(validateKeyShape("ORATIO_API_TOKEN", "a".repeat(24)), { ok: true });
		assert.equal(validateKeyShape("ORATIO_API_TOKEN", "short").ok, false);
		assert.equal(validateKeyShape("ORATIO_API_TOKEN", "has a space in it!!").ok, false);
	});
});

describe("dictationProvider settings", () => {
	it("defaults to Deepgram with Oratio in server mode, the owner's Vercel URL and the whisper.cpp local URL", () => {
		for (const record of [null, { version: 1 }]) {
			assert.deepEqual(resolveSettings(record).dictationProvider, FACTORY_SETTINGS.dictationProvider);
		}
		assert.equal(FACTORY_SETTINGS.dictationProvider.provider, "deepgram");
		assert.equal(FACTORY_SETTINGS.dictationProvider.oratio.mode, "server");
		assert.equal(FACTORY_SETTINGS.dictationProvider.oratio.localUrl, "http://127.0.0.1:2022");
		assert.equal(FACTORY_SETTINGS.dictationProvider.oratio.serverUrl, "https://oratio-xi.vercel.app", "the owner's Oratio is the default server");
	});
	it("resolves a stored delta and drops invalid pieces on read", () => {
		const record = sanitizeUserSettings({
			version: 1,
			dictation: { language: "es" },
			dictationProvider: { provider: "oratio", oratio: { mode: "local", serverUrl: "oratio.example.com/", localUrl: "ftp://nope" } },
		});
		const effective = resolveSettings(record).dictationProvider;
		assert.equal(effective.provider, "oratio");
		assert.deepEqual(effective.oratio, { mode: "local", serverUrl: "https://oratio.example.com", localUrl: "http://127.0.0.1:2022" });
		assert.equal(resolveSettings(record).dictation.language, "es", "language is a separate section");
		for (const junk of [null, [], "oratio", { provider: "whisper" }]) {
			assert.equal(resolveSettings(sanitizeUserSettings({ version: 1, dictationProvider: junk })).dictationProvider.provider, "deepgram");
		}
	});
	it("parser is strict on write", () => {
		const ok = parseDictationProviderSettingsBody({ provider: "oratio", oratio: { mode: "server", serverUrl: "o.example.com/", localUrl: "" } });
		assert.deepEqual(ok, { ok: true, settings: { provider: "oratio", oratio: { mode: "server", serverUrl: "https://o.example.com" } } });
		assert.deepEqual(parseDictationProviderSettingsBody({}), { ok: true, settings: {} });
		for (const bad of [null, [], { provider: "x" }, { oratio: "x" }, { oratio: { mode: "cloud" } }, { oratio: { serverUrl: 3 } }, { oratio: { localUrl: "ftp://h" } }]) {
			assert.equal(parseDictationProviderSettingsBody(bad).ok, false, JSON.stringify(bad));
		}
	});
});

describe("transcribeWithOratio", () => {
	function recorder(respond: () => Response | Promise<Response>) {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return respond(); }) as unknown as typeof fetch;
		return { calls, fetchImpl };
	}

	it("needs a token and URL in server mode, only a URL in local mode (no network attempted)", async () => {
		assert.ok(oratioConfigError(server, undefined));
		assert.ok(oratioConfigError({ ...server, serverUrl: "" }, "tok"));
		assert.equal(oratioConfigError(server, "tok"), null);
		assert.equal(oratioConfigError(local, undefined), null);
		const { calls, fetchImpl } = recorder(() => Response.json({}));
		const r = await transcribeWithOratio({ audio, filename: "a.webm", language: "es", config: server, token: undefined, fetchImpl });
		assert.deepEqual([r.ok, calls.length], [false, 0]);
		assert.equal(r.ok ? 0 : r.status, 503);
	});

	it("server mode: POST /api/whisper with Bearer + file only, returns the text", async () => {
		const { calls, fetchImpl } = recorder(() => Response.json({ text: " hola  mundo ", segments: [] }));
		const r = await transcribeWithOratio({ audio, filename: "chunk.webm", language: "es", config: server, token: "secret-token", fetchImpl });
		assert.deepEqual(r, { ok: true, text: "hola mundo" });
		assert.equal(calls[0]!.url, "https://oratio.example.com/api/whisper");
		assert.deepEqual(calls[0]!.init.headers, { Authorization: "Bearer secret-token" });
		const form = calls[0]!.init.body as FormData;
		assert.deepEqual([...form.keys()], ["file"], "the server ignores language/model — send only the file");
		assert.equal((form.get("file") as File).name, "chunk.webm");
	});

	it("local mode: POST /inference with whisper.cpp fields, no token, segments flattened", async () => {
		const { calls, fetchImpl } = recorder(() => Response.json({ segments: [{ text: " uno\n" }, { text: "dos " }] }));
		const r = await transcribeWithOratio({ audio, filename: "c.webm", language: "es-419", config: local, token: undefined, fetchImpl });
		assert.deepEqual(r, { ok: true, text: "uno dos" });
		assert.equal(calls[0]!.url, "http://127.0.0.1:2022/inference");
		assert.equal(calls[0]!.init.headers, undefined, "no Authorization header locally");
		const form = calls[0]!.init.body as FormData;
		assert.equal(form.get("language"), "es");
		assert.equal(form.get("response_format"), "verbose_json");
		assert.equal(form.get("temperature"), "0.0");
	});

	it("reports honest errors without leaking the token", async () => {
		const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
		const unreachable = await transcribeWithOratio({ audio, filename: "a.webm", language: "en", config: local, token: undefined, fetchImpl: down });
		assert.ok(!unreachable.ok && /unreachable at http:\/\/127\.0\.0\.1:2022/.test(unreachable.message) && /--convert/.test(unreachable.message));
		const unauthorized = recorder(() => new Response("nope", { status: 401 }));
		const r401 = await transcribeWithOratio({ audio, filename: "a.webm", language: "en", config: server, token: "secret-token", fetchImpl: unauthorized.fetchImpl });
		assert.ok(!r401.ok && /token/.test(r401.message) && !r401.message.includes("secret-token"));
		const convert = recorder(() => new Response("error: failed to read audio, use --convert", { status: 500 }));
		const rConv = await transcribeWithOratio({ audio, filename: "a.webm", language: "en", config: local, token: undefined, fetchImpl: convert.fetchImpl });
		assert.ok(!rConv.ok && /--convert/.test(rConv.message));
		const garbage = recorder(() => new Response("<html>", { status: 200 }));
		const rBad = await transcribeWithOratio({ audio, filename: "a.webm", language: "en", config: server, token: "t".repeat(12), fetchImpl: garbage.fetchImpl });
		assert.ok(!rBad.ok);
	});
});

const testData = mkdtempSync(path.join(tmpdir(), "lh-oratio-"));
process.env.LH_DATA_DIR = testData;
const savedToken = process.env.ORATIO_API_TOKEN;
const realFetch = globalThis.fetch;
after(() => {
	rmSync(testData, { recursive: true, force: true });
	globalThis.fetch = realFetch;
	if (savedToken === undefined) delete process.env.ORATIO_API_TOKEN; else process.env.ORATIO_API_TOKEN = savedToken;
});

describe("/api/stt/oratio route", () => {
	it("GET preflights config; POST validates the upload and forwards through the stored settings", async () => {
		const { writeSettings } = await import("../src/store/settings.ts");
		const { GET, POST } = await import("../app/api/stt/oratio/route.ts");
		delete process.env.ORATIO_API_TOKEN;

		writeSettings({ version: 1, dictationProvider: { provider: "oratio", oratio: { mode: "server", serverUrl: "https://o.example.com" } } });
		const keyless = await GET();
		assert.equal(keyless.status, 503, "server mode without a token is the keyless state");

		process.env.ORATIO_API_TOKEN = "z".repeat(24);
		assert.equal((await GET()).status, 200);

		const upload = (fields: Record<string, string | Blob>) => {
			const form = new FormData();
			for (const [k, v] of Object.entries(fields)) form.append(k, v);
			return POST(new Request("http://localhost/api/stt/oratio", { method: "POST", body: form }));
		};
		assert.equal((await upload({ language: "es" })).status, 400, "no audio");
		assert.equal((await upload({ audio: new Blob([]) })).status, 400, "empty audio");

		let seen: { url: string; auth: string | null } | null = null;
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			seen = { url, auth: (init.headers as Record<string, string>).Authorization ?? null };
			return Response.json({ text: "hola" });
		}) as unknown as typeof fetch;
		const ok = await upload({ audio: new File(["x"], "c.webm", { type: "audio/webm" }), language: "es" });
		assert.deepEqual(await ok.json(), { text: "hola" });
		assert.deepEqual(seen, { url: "https://o.example.com/api/whisper", auth: `Bearer ${"z".repeat(24)}` });

		// Local mode needs no token; GET reports an unreachable server honestly.
		delete process.env.ORATIO_API_TOKEN;
		writeSettings({ version: 1, dictationProvider: { provider: "oratio", oratio: { mode: "local", localUrl: "http://127.0.0.1:2022" } } });
		globalThis.fetch = (async () => { throw new TypeError("refused"); }) as unknown as typeof fetch;
		const down = await GET();
		assert.equal(down.status, 502);
		assert.match(((await down.json()) as { message: string }).message, /whisper-server/);
		globalThis.fetch = (async () => new Response("ok")) as unknown as typeof fetch;
		assert.equal((await GET()).status, 200);
	});
});

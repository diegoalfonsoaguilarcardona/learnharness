import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createDictationProviderStore } from "../components/dictation-provider-preference.ts";
import { DictationProviderSettingRows, dictationKeyId, providerSection } from "../components/dictation-provider-setting.tsx";
import { FACTORY_SETTINGS, resolveSettings, type UserSettings } from "../src/core/index.ts";

const factory = FACTORY_SETTINGS.dictationProvider;

describe("providerSection / dictationKeyId", () => {
	it("builds the whole desired section; URLs equal to their defaults stay absent", () => {
		assert.deepEqual(providerSection(factory, { provider: "oratio" }), { provider: "oratio", oratio: { mode: "server" } });
		assert.deepEqual(providerSection(factory, { serverUrl: "https://o.example.com", mode: "local" }), {
			provider: "deepgram", oratio: { mode: "local", serverUrl: "https://o.example.com" },
		});
		assert.deepEqual(providerSection(factory, { localUrl: "http://127.0.0.1:9000" }).oratio, { mode: "server", localUrl: "http://127.0.0.1:9000" });
	});
	it("shows only the key the chosen engine needs (local Oratio needs none)", () => {
		assert.equal(dictationKeyId(undefined), "DEEPGRAM_API_KEY");
		assert.equal(dictationKeyId(factory), "DEEPGRAM_API_KEY");
		assert.equal(dictationKeyId({ provider: "oratio", oratio: { ...factory.oratio, mode: "server" } }), "ORATIO_API_TOKEN");
		assert.equal(dictationKeyId({ provider: "oratio", oratio: { ...factory.oratio, mode: "local" } }), null);
	});
});

describe("dictation provider store", () => {
	const json = (body: unknown, status = 200) => Response.json(body, { status });

	it("is seeded by another read of /api/settings and then never requests on its own", async () => {
		const calls: string[] = [];
		const store = createDictationProviderStore((async (url: string) => { calls.push(url); return json({}); }) as unknown as typeof fetch);
		assert.equal(store.peek(), undefined);
		store.seed({ version: 1, dictationProvider: { provider: "oratio" } });
		assert.equal((await store.get()).provider, "oratio");
		assert.deepEqual(await store.load(), store.peek());
		assert.deepEqual(calls, []);
	});

	it("reads once when nothing seeded it, and reports a failed read", async () => {
		let reads = 0;
		const ok = createDictationProviderStore((async () => { reads++; return json({ settings: { version: 1, dictationProvider: { provider: "oratio", oratio: { mode: "local" } } } }); }) as unknown as typeof fetch);
		const [a, b] = await Promise.all([ok.get(), ok.get()]);
		assert.equal(reads, 1);
		assert.deepEqual([a.provider, b.oratio.mode], ["oratio", "local"]);
		const bad = createDictationProviderStore((async () => json({}, 500)) as unknown as typeof fetch);
		await assert.rejects(bad.get(), /Could not load dictation provider/);
	});

	it("PUTs the whole section to its own route and adopts only the server's confirmation", async () => {
		const puts: { url: string; body: unknown }[] = [];
		let saved = 0;
		const store = createDictationProviderStore((async (url: string, init?: RequestInit) => {
			puts.push({ url, body: JSON.parse(init!.body as string) });
			const record: UserSettings = { version: 1, dictation: { language: "es" }, dictationProvider: puts.at(-1)!.body as never };
			return json({ settings: record });
		}) as unknown as typeof fetch, () => { saved++; });
		store.seed(null);
		assert.equal(await store.save({ provider: "oratio", oratio: { mode: "server", serverUrl: "https://o.example.com" } }), true);
		assert.equal(puts[0]!.url, "/api/settings/dictationProvider");
		assert.deepEqual(puts[0]!.body, { provider: "oratio", oratio: { mode: "server", serverUrl: "https://o.example.com" } });
		assert.equal(store.peek()!.oratio.serverUrl, "https://o.example.com");
		assert.equal(saved, 1);
	});

	it("a rejected write keeps the previous choice and says so", async () => {
		const store = createDictationProviderStore((async () => json({ error: "nope" }, 400)) as unknown as typeof fetch);
		store.seed(null);
		assert.equal(await store.save({ provider: "oratio", oratio: { localUrl: "ftp://x" } }), false);
		assert.equal(store.peek()!.provider, "deepgram");
		assert.match(store.getSnapshot().error!, /Could not save dictation provider/);
	});
});

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

describe("Settings rows", () => {
	it("choosing Oratio saves the whole section, then offers mode and URL; Deepgram shows neither", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const state = { record: { version: 1 } as UserSettings, puts: [] as unknown[] };
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async (url: string, init?: RequestInit) => {
				if (url === "/api/settings") return Response.json({ settings: state.record });
				assert.equal(url, "/api/settings/dictationProvider");
				const body = JSON.parse(init!.body as string);
				state.puts.push(body);
				state.record = { ...state.record, dictationProvider: body };
				return Response.json({ settings: state.record });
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
		await act(async () => { root.render(<DictationProviderSettingRows />); });
		await act(async () => { await new Promise((r) => setImmediate(r)); });

		const select = (id: string) => document.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`);
		assert.equal(select("dictation-provider")!.value, "deepgram");
		assert.equal(document.querySelector('[data-testid="row-oratio-mode"]'), null);

		await act(async () => {
			const el = select("dictation-provider")!;
			for (const option of Array.from(el.options)) option.selected = option.value === "oratio";
			el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			await new Promise((r) => setImmediate(r));
		});
		assert.deepEqual(state.puts, [{ provider: "oratio", oratio: { mode: "server" } }]);
		assert.equal(select("dictation-provider")!.value, "oratio");
		assert.ok(select("oratio-mode"), "mode row appears");
		assert.ok(document.querySelector('[data-testid="oratio-server-url"]'), "server mode asks for the server URL");
		assert.equal(document.querySelector('[data-testid="oratio-local-url"]'), null);
		assert.equal(resolveSettings(state.record).dictationProvider.provider, "oratio");
	});
});

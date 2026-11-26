"use client";

import { useSyncExternalStore } from "react";
import {
	resolveSettings, sanitizeUserSettings,
	type DictationProviderSettings, type EffectiveSettings, type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

export type EffectiveDictationProvider = EffectiveSettings["dictationProvider"];

const INITIAL = { settings: undefined as EffectiveDictationProvider | undefined, saving: false, error: null as string | null };

/** The app-wide dictation engine choice (+ Oratio's connection), cached for the
 * window. Its own settings section: PUTs replace-whole, so it can never erase —
 * or be erased by — the language preference. It normally holds a value WITHOUT
 * a request of its own: any read of /api/settings (the language store's) seeds
 * it via seed(); a request happens only when nothing has seeded it yet.
 */
export function createDictationProviderStore(request: typeof fetch, saved: () => void = () => {}) {
	let snapshot = INITIAL;
	let reading: Promise<EffectiveDictationProvider> | null = null;
	let writing: Promise<boolean> | null = null;
	let revision = 0;
	const listeners = new Set<() => void>();
	const publish = (patch: Partial<typeof INITIAL>) => {
		snapshot = { ...snapshot, ...patch };
		for (const listener of listeners) listener();
	};

	/** A confirmed settings record arrived from elsewhere (the language store's read). */
	function seed(record: UserSettings | null) {
		if (writing) return; // our own write's confirmation wins
		revision++;
		reading = null;
		publish({ settings: resolveSettings(record).dictationProvider, error: null });
	}

	function load(refresh = false): Promise<EffectiveDictationProvider> {
		if (writing) return get();
		if (reading && !refresh) return reading;
		if (!refresh && snapshot.settings !== undefined) return Promise.resolve(snapshot.settings);
		const version = ++revision;
		reading = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null };
				if (!("settings" in body)) throw new Error();
				const record = sanitizeUserSettings(body.settings);
				if (body.settings !== null && record === null) throw new Error();
				if (version !== revision) return get();
				const settings = resolveSettings(record).dictationProvider;
				publish({ settings, error: null });
				return settings;
			} catch {
				if (version !== revision) return get();
				const message = "Could not load dictation provider. Try again.";
				publish({ error: message });
				throw new Error(message);
			} finally {
				if (version === revision) reading = null;
			}
		});
		return reading;
	}

	/** The whole desired section (replace-whole). Resolves true only once the server confirmed it. */
	function save(next: DictationProviderSettings): Promise<boolean> {
		if (writing) return Promise.resolve(false);
		revision++;
		reading = null;
		writing = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings/dictationProvider", {
					method: "PUT", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings };
				const record = sanitizeUserSettings(body.settings);
				if (!record) throw new Error();
				publish({ settings: resolveSettings(record).dictationProvider, error: null });
				saved();
				return true;
			} catch {
				publish({ error: "Could not save dictation provider. Try again." });
				return false;
			} finally {
				writing = null;
				publish({ saving: false });
			}
		});
		publish({ saving: true, error: null });
		return writing;
	}

	async function get(): Promise<EffectiveDictationProvider> {
		for (;;) {
			if (writing) await writing;
			else if (reading) await reading;
			else if (snapshot.settings === undefined) await load();
			else return snapshot.settings;
		}
	}

	return {
		seed, load, save, get,
		/** The cached value, or undefined — never a request. */
		peek: () => snapshot.settings,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
export const dictationProviderStore = createDictationProviderStore((...args) => fetch(...args), () => {
	announcingSave = true;
	try { notifySettingsSaved("dictationProvider"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = dictationProviderStore.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "dictationProvider" && !announcingSave) void dictationProviderStore.load(true).catch(() => {});
		});
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useDictationProvider() {
	const snapshot = useSyncExternalStore(subscribe, dictationProviderStore.getSnapshot, dictationProviderStore.getServerSnapshot);
	return { ...snapshot, load: dictationProviderStore.load, save: dictationProviderStore.save };
}

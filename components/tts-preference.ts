"use client";

import { useSyncExternalStore } from "react";
import { resolveSettings, sanitizeUserSettings, type EffectiveSettings, type TtsSettings, type UserSettings } from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

export type EffectiveTts = EffectiveSettings["tts"];

const INITIAL = { settings: undefined as EffectiveTts | undefined, saving: false, error: null as string | null };

/** The tutor voice's provider settings (section `tts`), cached for the window.
 * Fail-soft like the tutor-mode store: the voice is optional UI. PUTs replace the
 * whole section, so callers send the complete desired section (see ttsSection). */
export function createTtsStore(request: typeof fetch, saved: () => void = () => {}) {
	let snapshot = INITIAL;
	let reading: Promise<void> | null = null;
	let revision = 0;
	const listeners = new Set<() => void>();
	const publish = (patch: Partial<typeof INITIAL>) => {
		snapshot = { ...snapshot, ...patch };
		for (const listener of listeners) listener();
	};

	function load(refresh = false): Promise<void> {
		if (reading && !refresh) return reading;
		if (!refresh && snapshot.settings !== undefined) return Promise.resolve();
		const version = ++revision;
		reading = (async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null };
				const record = sanitizeUserSettings(body.settings);
				if (version !== revision) return;
				publish({ settings: resolveSettings(record).tts, error: null });
			} catch {
				if (version === revision) publish({ error: "Could not load the voice settings." });
			} finally {
				if (version === revision) reading = null;
			}
		})();
		return reading;
	}

	async function save(next: TtsSettings): Promise<boolean> {
		if (snapshot.saving) return false;
		revision++;
		publish({ saving: true, error: null });
		try {
			const res = await request("/api/settings/tts", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next),
			});
			if (!res.ok) throw new Error();
			const body = await res.json() as { settings: UserSettings };
			const record = sanitizeUserSettings(body.settings);
			if (!record) throw new Error();
			publish({ settings: resolveSettings(record).tts, error: null });
			saved();
			return true;
		} catch {
			publish({ error: "Could not save the voice settings. Try again." });
			return false;
		} finally {
			publish({ saving: false });
		}
	}

	return {
		load, save,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createTtsStore((...args) => fetch(...args), () => {
	announcingSave = true;
	try { notifySettingsSaved("tts"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "tts" && !announcingSave) void store.load(true);
		});
		void store.load();
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useTtsSettings() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, load: store.load, save: store.save };
}

/** The whole desired section from the effective values; values equal to their
 *  default stay absent (the stored-delta discipline). */
export function ttsSection(current: EffectiveTts, patch: {
	provider?: EffectiveTts["provider"];
	system?: Partial<EffectiveTts["system"]>;
	kokoro?: Partial<EffectiveTts["kokoro"]>;
	gemini?: Partial<EffectiveTts["gemini"]>;
}, factory: EffectiveTts): TtsSettings {
	const system = { ...current.system, ...patch.system };
	const kokoro = { ...current.kokoro, ...patch.kokoro };
	const gemini = { ...current.gemini, ...patch.gemini };
	return {
		provider: patch.provider ?? current.provider,
		...(system.voice ? { system: { voice: system.voice } } : {}),
		kokoro: {
			...(kokoro.url && kokoro.url !== factory.kokoro.url ? { url: kokoro.url } : {}),
			...(kokoro.voice ? { voice: kokoro.voice } : {}),
		},
		gemini: {
			...(gemini.model && gemini.model !== factory.gemini.model ? { model: gemini.model } : {}),
			...(gemini.voice && gemini.voice !== factory.gemini.voice ? { voice: gemini.voice } : {}),
		},
	};
}

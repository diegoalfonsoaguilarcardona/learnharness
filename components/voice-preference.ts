"use client";

import { useSyncExternalStore } from "react";
import { resolveSettings, sanitizeUserSettings, type UserSettings } from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

const INITIAL = {
	tutorMode: undefined as boolean | undefined,
	saving: false,
	/** The value being saved, shown immediately: a slow first save (the dev server
	 *  compiling the route) must not look like a dead switch. Rolls back on failure. */
	pending: undefined as boolean | undefined,
	error: null as string | null,
};

/** The app-wide tutor-mode switch (settings section `voice`), cached for the
 * window. Reads and writes are fail-soft: the strip it drives is optional UI,
 * so a failed request surfaces as `error` — never as an exception. */
export function createVoiceStore(request: typeof fetch, saved: () => void = () => {}) {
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
		if (!refresh && snapshot.tutorMode !== undefined) return Promise.resolve();
		const version = ++revision;
		reading = (async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null };
				const record = sanitizeUserSettings(body.settings);
				if (version !== revision) return;
				publish({ tutorMode: resolveSettings(record).voice.tutorMode, error: null });
			} catch {
				if (version === revision) publish({ error: "Could not load tutor mode." });
			} finally {
				if (version === revision) reading = null;
			}
		})();
		return reading;
	}

	async function setTutorMode(on: boolean): Promise<boolean> {
		if (snapshot.saving) return false;
		revision++;
		publish({ saving: true, pending: on, error: null });
		try {
			const res = await request("/api/settings/voice", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tutorMode: on }),
			});
			if (!res.ok) throw new Error();
			const body = await res.json() as { settings: UserSettings };
			const confirmed = sanitizeUserSettings(body.settings)?.voice?.tutorMode;
			if (typeof confirmed !== "boolean") throw new Error();
			publish({ tutorMode: confirmed, error: null });
			saved();
			return true;
		} catch {
			publish({ error: "Could not save tutor mode." });
			return false;
		} finally {
			publish({ saving: false, pending: undefined });
		}
	}

	return {
		load, setTutorMode,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createVoiceStore((...args) => fetch(...args), () => {
	announcingSave = true;
	try { notifySettingsSaved("voice"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "voice" && !announcingSave) void store.load(true);
		});
		void store.load();
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useTutorMode() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, setTutorMode: store.setTutorMode };
}

"use client";

import { useEffect } from "react";
import {
	DEFAULT_ORATIO_LOCAL_URL, DEFAULT_ORATIO_SERVER_URL, DICTATION_PROVIDERS, FACTORY_SETTINGS, ORATIO_MODES, isDictationProvider, isOratioMode,
	type DictationProvider, type DictationProviderSettings, type OratioMode,
} from "@/src/core";
import { CommitInput, SettingsRow, ThinSelect } from "@/components/settings/controls";
import { useDictationActive } from "@/components/dictation-state";
import { useDictationProvider, type EffectiveDictationProvider } from "@/components/dictation-provider-preference";

const PROVIDER_LABELS: Record<DictationProvider, string> = { deepgram: "Deepgram (streaming)", oratio: "Oratio (Whisper)" };
const MODE_LABELS: Record<OratioMode, string> = { server: "Server (Vercel + OpenAI)", local: "Local (whisper.cpp)" };

/** The whole desired section from the effective values (PUTs replace-whole).
 *  An unset server URL stays absent; the local URL is stored as shown. */
export function providerSection(current: EffectiveDictationProvider, patch: {
	provider?: DictationProvider; mode?: OratioMode; serverUrl?: string; localUrl?: string;
}): DictationProviderSettings {
	const serverUrl = patch.serverUrl ?? current.oratio.serverUrl;
	const localUrl = patch.localUrl || current.oratio.localUrl;
	return {
		provider: patch.provider ?? current.provider,
		oratio: {
			mode: patch.mode ?? current.oratio.mode,
			// Stored-delta: a URL equal to its default is left absent.
			...(serverUrl && serverUrl !== FACTORY_SETTINGS.dictationProvider.oratio.serverUrl ? { serverUrl } : {}),
			...(localUrl !== FACTORY_SETTINGS.dictationProvider.oratio.localUrl ? { localUrl } : {}),
		},
	};
}

/** The key id whose row the Dictation group shows for this choice, or null
 *  (local Oratio takes no token). Shared with the Keys section's row filter. */
export function dictationKeyId(settings: EffectiveDictationProvider | undefined): string | null {
	if (!settings || settings.provider === "deepgram") return "DEEPGRAM_API_KEY";
	return settings.oratio.mode === "server" ? "ORATIO_API_TOKEN" : null;
}

/** Provider / mode / URL rows for the Settings → Providers → Dictation group. */
export function DictationProviderSettingRows() {
	const { settings, saving, error, load, save } = useDictationProvider();
	const active = useDictationActive();
	useEffect(() => { void load().catch(() => {}); }, [load]);
	const disabled = active || saving || settings === undefined;

	if (!settings) {
		return <SettingsRow label="Provider" testid="row-dictation-provider" dimmed>
			<span className="text-xs text-muted-foreground">{error ?? "…"}</span>
		</SettingsRow>;
	}
	const commit = (patch: Parameters<typeof providerSection>[1]) => save(providerSection(settings, patch));

	return <>
		<SettingsRow label="Provider" testid="row-dictation-provider" dimmed={active}>
			<ThinSelect
				value={settings.provider}
				ariaLabel="Dictation provider"
				testid="dictation-provider"
				disabled={disabled}
				onChange={(next) => { if (isDictationProvider(next)) void commit({ provider: next }); }}
			>
				{DICTATION_PROVIDERS.map((id) => <option key={id} value={id}>{PROVIDER_LABELS[id]}</option>)}
			</ThinSelect>
		</SettingsRow>
		{settings.provider === "oratio" && <>
			<SettingsRow label="Oratio mode" testid="row-oratio-mode" dimmed={active}>
				<ThinSelect
					value={settings.oratio.mode}
					ariaLabel="Oratio mode"
					testid="oratio-mode"
					disabled={disabled}
					onChange={(next) => { if (isOratioMode(next)) void commit({ mode: next }); }}
				>
					{ORATIO_MODES.map((id) => <option key={id} value={id}>{MODE_LABELS[id]}</option>)}
				</ThinSelect>
			</SettingsRow>
			{settings.oratio.mode === "server"
				? <SettingsRow label="Server URL" testid="row-oratio-server-url" dimmed={active}>
					<CommitInput
						value={settings.oratio.serverUrl}
						placeholder={DEFAULT_ORATIO_SERVER_URL}
						ariaLabel="Oratio server URL"
						testid="oratio-server-url"
						disabled={disabled}
						onCommit={(next) => commit({ serverUrl: next })}
					/>
				</SettingsRow>
				: <SettingsRow label="whisper.cpp URL" testid="row-oratio-local-url" dimmed={active}>
					<CommitInput
						value={settings.oratio.localUrl}
						placeholder={DEFAULT_ORATIO_LOCAL_URL}
						ariaLabel="whisper.cpp server URL"
						testid="oratio-local-url"
						disabled={disabled}
						onCommit={(next) => commit({ localUrl: next })}
					/>
				</SettingsRow>}
		</>}
		{error && <p role="alert" data-testid="dictation-provider-error" className="px-1 text-[11px] text-destructive">{error}</p>}
	</>;
}

/** The setup hint under the group, per choice. */
export function DictationProviderHint({ settings }: { settings: EffectiveDictationProvider | undefined }) {
	if (settings?.provider !== "oratio") {
		return <p data-testid="dictation-setup-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
			Create a <a
				href="https://console.deepgram.com/"
				target="_blank"
				rel="noreferrer"
				className="underline underline-offset-2 hover:text-foreground"
			>Deepgram API key</a> with the Member role or higher, then add it above.
		</p>;
	}
	return <p data-testid="dictation-setup-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
		{settings.oratio.mode === "server"
			? "Uses your Oratio server (change the URL if yours differs) and one of its API tokens. Recordings are sent in chunks, so dictations can be as long as you like."
			: <>Start whisper.cpp with <code className="font-mono">whisper-server -m &lt;model&gt; --host 127.0.0.1 --port 2022 --convert --tmp-dir /tmp -l auto</code>; no token needed.</>}
	</p>;
}

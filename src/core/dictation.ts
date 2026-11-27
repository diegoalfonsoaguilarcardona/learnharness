/** Nova-3 monolingual language codes, including documented locale aliases.
 * Source: https://developers.deepgram.com/docs/models-languages-overview
 * Multilingual is a separate mode; its supported language set differs.
 */
const NOVA_3_LANGUAGES = [
	["Afrikaans", ["af", "af-ZA"]],
	["Arabic", ["ar", "ar-AE", "ar-SA", "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD", "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR"]],
	["Armenian", ["hy"]],
	["Assamese", ["as", "as-IN"]],
	["Belarusian", ["be"]],
	["Bengali", ["bn"]],
	["Bosnian", ["bs"]],
	["Bulgarian", ["bg"]],
	["Catalan", ["ca"]],
	["Chinese (Cantonese, Traditional)", ["zh-HK"]],
	["Chinese (Mandarin, Simplified)", ["zh", "zh-CN", "zh-Hans"]],
	["Chinese (Mandarin, Traditional)", ["zh-TW", "zh-Hant"]],
	["Croatian", ["hr"]],
	["Czech", ["cs", "cs-CZ"]],
	["Danish", ["da", "da-DK"]],
	["Dutch", ["nl"]],
	["English", ["en", "en-US", "en-AU", "en-GB", "en-IN", "en-NZ"]],
	["Estonian", ["et"]],
	["Finnish", ["fi"]],
	["Flemish", ["nl-BE"]],
	["French", ["fr", "fr-CA"]],
	["Georgian", ["ka", "ka-GE"]],
	["German", ["de"]],
	["German (Switzerland)", ["de-CH"]],
	["Greek", ["el"]],
	["Gujarati", ["gu", "gu-IN"]],
	["Hebrew", ["he"]],
	["Hindi", ["hi"]],
	["Hungarian", ["hu"]],
	["Indonesian", ["id"]],
	["Italian", ["it"]],
	["Japanese", ["ja"]],
	["Kannada", ["kn"]],
	["Kazakh", ["kk", "kk-KZ"]],
	["Korean", ["ko", "ko-KR"]],
	["Latvian", ["lv"]],
	["Lithuanian", ["lt"]],
	["Macedonian", ["mk"]],
	["Malay", ["ms"]],
	["Marathi", ["mr"]],
	["Mongolian", ["mn"]],
	["Nepali", ["ne"]],
	["Norwegian", ["no"]],
	["Pashto", ["ps", "ps-AF"]],
	["Persian", ["fa"]],
	["Polish", ["pl"]],
	["Portuguese", ["pt", "pt-BR", "pt-PT"]],
	["Punjabi", ["pa", "pa-IN"]],
	["Romanian", ["ro"]],
	["Russian", ["ru"]],
	["Serbian", ["sr"]],
	["Slovak", ["sk"]],
	["Slovenian", ["sl"]],
	["Spanish", ["es", "es-419"]],
	["Swedish", ["sv", "sv-SE"]],
	["Tagalog", ["tl"]],
	["Tamil", ["ta"]],
	["Telugu", ["te"]],
	["Thai", ["th", "th-TH"]],
	["Turkish", ["tr", "tr-TR"]],
	["Ukrainian", ["uk"]],
	["Urdu", ["ur"]],
	["Vietnamese", ["vi"]],
] as const;

export type DictationLanguage = "multi" | (typeof NOVA_3_LANGUAGES)[number][1][number];

export const DICTATION_LANGUAGES: readonly { code: DictationLanguage; label: string }[] = [
	{ code: "multi", label: "Multilingual" },
	...NOVA_3_LANGUAGES.flatMap(([name, codes]) =>
		codes.map((code, i) => ({ code, label: i === 0 ? name : `${name} (${code})` })),
	).sort((a, b) => a.label.localeCompare(b.label, "en")),
];

export function isDictationLanguage(value: unknown): value is DictationLanguage {
	return DICTATION_LANGUAGES.some(({ code }) => code === value);
}

/** Only language varies. Keep the owner's tuned streaming parameters. */
export function deepgramListenUrl(language: DictationLanguage): string {
	return "wss://api.deepgram.com/v1/listen" +
		"?model=nova-3&encoding=linear16&sample_rate=16000&channels=1" +
		"&smart_format=true&punctuate=true&endpointing=300" +
		`&language=${encodeURIComponent(language)}`;
}

/** Speech-to-text engines the dictation hook can drive. Deepgram streams over
 * a WebSocket; Oratio records opus/webm and transcribes it in batch chunks. */
export const DICTATION_PROVIDERS = ["deepgram", "oratio"] as const;
export type DictationProvider = (typeof DICTATION_PROVIDERS)[number];

export function isDictationProvider(value: unknown): value is DictationProvider {
	return DICTATION_PROVIDERS.includes(value as DictationProvider);
}

/** Oratio runs either as the hosted server (Vercel + OpenAI, Bearer token) or
 * as a local whisper.cpp server. */
export const ORATIO_MODES = ["server", "local"] as const;
export type OratioMode = (typeof ORATIO_MODES)[number];

export function isOratioMode(value: unknown): value is OratioMode {
	return ORATIO_MODES.includes(value as OratioMode);
}

/** The owner's hosted Oratio (Vercel): the default server URL. */
export const DEFAULT_ORATIO_SERVER_URL = "https://oratio-xi.vercel.app";

/** whisper.cpp's `whisper-server` default (the Oratio Mac app uses the same). */
export const DEFAULT_ORATIO_LOCAL_URL = "http://127.0.0.1:2022";

/** The env-var/auth.json id of the Oratio server token (the Keys section row). */
export const ORATIO_KEY_ID = "ORATIO_API_TOKEN";

/** The short client-facing line when Oratio has no token / server URL yet. The
 * errored Dictate button recognizes it and deep-links Settings → Keys. */
export const ORATIO_KEYLESS = "Dictation needs an Oratio token or server URL";

/** Recording is cut into chunks of this length so each upload stays far below
 * Vercel's 4.5 MB request cap (opus ≈ 32 kbps → ≈ 2 MB per 8 minutes). */
export const ORATIO_CHUNK_MS = 8 * 60_000;

/**
 * Normalize a user-typed base URL: trim, add a scheme when none (`https` by
 * default, as the Mac app does for hosted servers; pass "http" for LOCAL servers,
 * which almost never speak TLS), accept only http(s), drop query/hash and any
 * trailing slash. Returns null for anything unusable.
 */
export function normalizeOratioUrl(raw: unknown, defaultScheme: "http" | "https" = "https"): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `${defaultScheme}://${trimmed}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (!url.hostname) return null;
	url.search = "";
	url.hash = "";
	return url.toString().replace(/\/+$/, "");
}

/** Map the dictation language (Deepgram codes such as "es-419" or "multi") to
 * whisper.cpp's `language` field: primary subtag, or "auto" for multilingual. */
export function whisperLanguage(language: string): string {
	if (language === "multi") return "auto";
	return language.split("-")[0]!.toLowerCase();
}

/**
 * Oratio dictation transport (provider "oratio").
 *
 *   GET  → readiness preflight: is Oratio configured (token/URL) and, in local
 *          mode, is whisper-server reachable? Lets a run fail at the click
 *          instead of after minutes of dictation.
 *   POST → multipart { audio: File, language?: string } → { text }. One call per
 *          recorded chunk; the client joins the chunks' texts.
 *
 * Settings (mode, URLs) come from the stored record; the token from the keys
 * store (ORATIO_API_TOKEN) — neither ever reaches the browser.
 */
import { ORATIO_KEY_ID } from "@/src/core";
import {
	effectiveSettings,
	keyValue,
	oratioConfigError,
	pingLocalOratio,
	transcribeWithOratio,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const config = effectiveSettings().dictationProvider.oratio;
	const configError = oratioConfigError(config, keyValue(ORATIO_KEY_ID));
	if (configError) return Response.json({ message: configError }, { status: 503 });
	if (config.mode === "local") {
		const ping = await pingLocalOratio(config.localUrl);
		if (!ping.ok) return Response.json({ message: ping.message }, { status: ping.status });
	}
	return Response.json({ ok: true });
}

export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return Response.json({ message: "Expected multipart form data" }, { status: 400 });
	}
	const audio = form.get("audio");
	if (!(audio instanceof Blob) || audio.size === 0) {
		return Response.json({ message: "No audio uploaded" }, { status: 400 });
	}
	const language = form.get("language");
	const result = await transcribeWithOratio({
		audio,
		filename: audio instanceof File && audio.name ? audio.name : "audio.webm",
		language: typeof language === "string" && language ? language : "multi",
		config: effectiveSettings().dictationProvider.oratio,
		token: keyValue(ORATIO_KEY_ID),
	});
	if (!result.ok) return Response.json({ message: result.message }, { status: result.status });
	return Response.json({ text: result.text });
}

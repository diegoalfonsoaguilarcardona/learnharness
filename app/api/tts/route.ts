/**
 * POST { text, lang? } → audio bytes (the tutor voice's remote providers).
 *
 * Which provider and its settings come from the stored `tts` section; the Gemini
 * key from the keys store (the Google provider key). Neither reaches the browser.
 * Errors are JSON { message } so the client can show them and fall back to the
 * system voice.
 */
import { GEMINI_KEY_ID } from "@/src/core";
import { effectiveSettings, keyValue, synthesizeSpeech } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const body = (await request.json().catch(() => null)) as { text?: unknown; lang?: unknown } | null;
	if (!body || typeof body.text !== "string") return Response.json({ message: "Expected { text }" }, { status: 400 });
	const result = await synthesizeSpeech({
		text: body.text,
		lang: typeof body.lang === "string" ? body.lang : undefined,
		config: effectiveSettings().tts,
		geminiKey: keyValue(GEMINI_KEY_ID),
	});
	if (!result.ok) return Response.json({ message: result.message }, { status: result.status });
	return new Response(result.audio as BodyInit, {
		headers: { "Content-Type": result.contentType, "Cache-Control": "no-store" },
	});
}

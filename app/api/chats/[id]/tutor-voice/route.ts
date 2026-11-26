/**
 * GET → { summaries }: the chat's spoken tutor summaries, oldest → newest.
 * The client refetches this on the "tutor-voice-changed" event
 * (notify-then-fetch); summaries never live in the chat record.
 */
import { stores } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	if (!/^[A-Za-z0-9_-]+$/.test(id) || !stores.chatStore.getChat(id)) {
		return Response.json({ error: "Unknown chat" }, { status: 404 });
	}
	return Response.json({ summaries: stores.tutorVoiceStore.list(id) });
}

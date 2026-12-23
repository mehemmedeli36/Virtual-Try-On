import { withHandlers } from "@/server/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withHandlers((h) => h.rateTryOn(req, id));
}

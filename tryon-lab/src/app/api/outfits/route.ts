import { withHandlers } from "@/server/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withHandlers((h) => h.listOutfits(req));
}

export function POST(req: Request) {
  return withHandlers((h) => h.createOutfit(req));
}

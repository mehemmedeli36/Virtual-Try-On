import { withHandlers } from "@/server/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(req: Request) {
  return withHandlers((h) => h.uploadImage(req));
}

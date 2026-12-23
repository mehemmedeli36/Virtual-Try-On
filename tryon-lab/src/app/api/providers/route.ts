import { withHandlers } from "@/server/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return withHandlers((h) => h.listProviders());
}

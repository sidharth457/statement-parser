import { createHash, timingSafeEqual } from "node:crypto";
import { fail, json } from "@/lib/http";
import { deleteOlderThan } from "@/lib/storage";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Daily sweep for uploads that were never parsed. Vercel Cron sends CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const sent = request.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))) {
    return fail(401, "UNAUTHORIZED", "Not allowed.");
  }
  return json({ removed: await deleteOlderThan(24 * 60 * 60_000) });
}

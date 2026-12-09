import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { HttpError, handle, readBody, text } from "@/lib/http";

// Only Google's own domains are fetched; short links (maps.app.goo.gl) redirect to a full maps.google.com URL.
const ALLOWED_HOSTS = new Set(["maps.app.goo.gl", "maps.google.com", "www.google.com", "google.com"]);

const COORD_PATTERNS = [
  /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
  /[?&](?:q|ll|query)=(-?\d+\.\d+),(-?\d+\.\d+)/,
];

function extractLatLng(url: string): { lat: number; lng: number } | null {
  for (const re of COORD_PATTERNS) {
    const m = url.match(re);
    if (m) return { lat: Number(m[1]), lng: Number(m[2]) };
  }
  return null;
}

/** Google's "share" links put the pin's label in the /place/<name>/ path segment, if the link came from a named place. */
function extractPlaceName(url: string): string | undefined {
  const m = url.match(/\/maps\/place\/([^/@]+)/);
  if (!m) return undefined;
  const name = decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
  return name && !/^-?\d+\.\d+,-?\d+\.\d+$/.test(name) ? name : undefined;
}

interface Address { line1?: string; city?: string; state?: string; pincode?: string }

/** Free reverse geocoding via OSM Nominatim (same provider as the map tiles); a custom User-Agent is required by its usage policy. */
async function reverseGeocode(lat: number, lng: number): Promise<Address | undefined> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
  const res = await fetch(url, {
    headers: { "User-Agent": "distributor-app/1.0 (internal sales tool)" },
    signal: AbortSignal.timeout(6000),
  }).catch(() => null);
  if (!res?.ok) return undefined;
  const data = await res.json().catch(() => null) as { address?: Record<string, string> } | null;
  const a = data?.address;
  if (!a) return undefined;
  const line1 = [a.house_number, a.road].filter(Boolean).join(" ") || a.neighbourhood || a.suburb;
  return {
    line1: line1 || undefined,
    city: a.city || a.town || a.village || a.suburb,
    state: a.state,
    pincode: a.postcode,
  };
}

/** Resolves a (possibly shortened) Google Maps share link to coordinates; the page content is never read, only the final URL. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const link = text(body.url, "url", { max: 500 })!;

  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    throw new HttpError(400, "That doesn't look like a valid link");
  }
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new HttpError(400, "Only Google Maps links are supported");
  }

  const res = await fetch(parsed.toString(), { redirect: "follow", signal: AbortSignal.timeout(6000) }).catch(() => null);
  const finalUrl = res?.url ?? parsed.toString();

  const coords = extractLatLng(finalUrl);
  if (!coords || Math.abs(coords.lat) > 90 || Math.abs(coords.lng) > 180) {
    throw new HttpError(422, "Couldn't find a location in that link. Try sharing the pin's location from Google Maps.");
  }

  const placeName = extractPlaceName(finalUrl);
  const address = await reverseGeocode(coords.lat, coords.lng);
  return json({ ...coords, placeName, address });
});

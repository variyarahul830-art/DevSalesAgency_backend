import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { HttpError, handle, readBody, text } from "@/lib/http";

// Only Google's own domains are fetched: short links (maps.app.goo.gl, goo.gl/maps) and google.<tld>/maps pages.
const GOOGLE_HOST = /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.[a-z]{2,3}(\.[a-z]{2})?)$/i;
const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
  "Accept-Language": "en-IN,en;q=0.9",
};

const COORD_PATTERNS = [
  /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, // the pin itself (more exact than the map centre)
  /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  /[?&](?:q|ll|query|center|destination|daddr)=(?:loc:)?(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i,
  /\/maps\/(?:place|search|dir)\/(-?\d+\.\d+)(?:,|%2C)\+?(-?\d+\.\d+)/i,
];
// Inside a Google Maps page the place appears as [null,null,lat,lng] or in a static-map "center=lat%2Clng".
const HTML_PATTERNS = [...COORD_PATTERNS, /center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/, /\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/];

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

const valid = (c: { lat: number; lng: number }) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 && !(c.lat === 0 && c.lng === 0);

function extractLatLng(textToSearch: string, patterns = COORD_PATTERNS): { lat: number; lng: number } | null {
  for (const re of patterns) {
    const m = textToSearch.match(re);
    if (m) {
      const c = { lat: Number(m[1]), lng: Number(m[2]) };
      if (valid(c)) return c;
    }
  }
  return null;
}

/** Google's "share" links put the pin's label in the /place/<name>/ path segment, if the link came from a named place. */
function extractPlaceName(url: string): string | undefined {
  const m = url.match(/\/maps\/place\/([^/@?]+)/);
  if (!m) return undefined;
  const name = safeDecode(m[1].replace(/\+/g, " ")).trim();
  return name && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(name) ? name : undefined;
}

/** The searched text of ?q=/?query= links, used when no coordinates are in the link. */
function extractQuery(url: URL): string | undefined {
  const q = url.searchParams.get("q") ?? url.searchParams.get("query") ?? url.searchParams.get("destination");
  return q && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(q.trim()) ? q.trim() : undefined;
}

/** Google sometimes sends server requests to a cookie-consent page; the real maps URL is in its "continue" parameter. */
function unwrapConsent(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.startsWith("consent.")) return u.searchParams.get("continue") ?? url;
  } catch {}
  return url;
}

interface Address { line1?: string; city?: string; state?: string; pincode?: string }

const NOMINATIM_HEADERS = { "User-Agent": "distributor-app/1.0 (internal sales tool)" };

function toAddress(a: Record<string, string> | undefined): Address | undefined {
  if (!a) return undefined;
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const area = a.neighbourhood || a.suburb || a.quarter || a.residential;
  const line1 = [a.amenity || a.shop || a.building, street, area].filter(Boolean).join(", ");
  return {
    line1: line1 || undefined,
    city: a.city || a.town || a.village || a.municipality || a.city_district || a.state_district || a.county,
    state: a.state,
    pincode: a.postcode?.replace(/\s+/g, ""),
  };
}

/** Free reverse geocoding via OSM Nominatim (same provider as the map tiles); a custom User-Agent is required by its usage policy. */
async function reverseGeocode(lat: number, lng: number): Promise<Address | undefined> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
  const res = await fetch(url, { headers: NOMINATIM_HEADERS, signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (!res?.ok) return undefined;
  const data = await res.json().catch(() => null) as { address?: Record<string, string> } | null;
  return toAddress(data?.address);
}

/** For links that only carry a searched name/address: look it up on Nominatim. */
async function forwardGeocode(query: string): Promise<{ lat: number; lng: number } | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: NOMINATIM_HEADERS, signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (!res?.ok) return null;
  const rows = await res.json().catch(() => null) as { lat: string; lon: string }[] | null;
  const c = rows?.[0] ? { lat: Number(rows[0].lat), lng: Number(rows[0].lon) } : null;
  return c && valid(c) ? c : null;
}

/**
 * Resolves a Google Maps link (short or full, or the whole text copied from Google Maps' Share button)
 * to coordinates, a place name and an address for autofilling the customer form.
 */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const pasted = text(body.url, "url", { max: 2000 })!;
  // The Share button copies "Shop name\nhttps://maps.app.goo.gl/..."; take the first link in the text.
  const link = pasted.match(/https?:\/\/\S+/i)?.[0]?.replace(/[)\].,]+$/, "") ?? pasted.trim();

  let parsed: URL;
  try {
    parsed = new URL(link.replace(/^http:/i, "https:"));
  } catch {
    // Plain "lat, lng" pasted instead of a link.
    const c = extractLatLng(`@${pasted.replace(/\s+/g, "")}`);
    if (!c) throw new HttpError(400, "Paste a Google Maps link (Share > Copy link)");
    return json({ ...c, address: await reverseGeocode(c.lat, c.lng) });
  }
  if (!GOOGLE_HOST.test(parsed.hostname) || (parsed.hostname.toLowerCase() === "goo.gl" && !parsed.pathname.startsWith("/maps"))) {
    throw new HttpError(400, "Only Google Maps links are supported");
  }

  // 1) Coordinates already in the pasted link: no need to ask Google.
  let finalUrl = parsed.toString();
  let coords = extractLatLng(safeDecode(finalUrl));
  let html = "";
  if (!coords) {
    // 2) Follow the short link to the full maps URL, then look in that URL and, if needed, the page.
    const res = await fetch(finalUrl, { redirect: "follow", headers: BROWSER_HEADERS, signal: AbortSignal.timeout(8000) }).catch(() => null);
    finalUrl = unwrapConsent(res?.url ?? finalUrl);
    coords = extractLatLng(safeDecode(finalUrl));
    if (!coords && res?.ok) {
      html = (await res.text().catch(() => "")).slice(0, 2_000_000);
      coords = extractLatLng(html, HTML_PATTERNS);
    }
  }

  let finalParsed: URL | null = null;
  try { finalParsed = new URL(finalUrl); } catch {}
  const placeName = extractPlaceName(finalUrl) ?? (finalParsed ? extractQuery(finalParsed)?.split(",")[0] : undefined);

  // 3) Only a name/address in the link: geocode that text.
  if (!coords) {
    const query = (finalParsed && extractQuery(finalParsed)) ?? extractPlaceName(finalUrl);
    if (query) coords = await forwardGeocode(query);
  }
  if (!coords) {
    throw new HttpError(422, "Couldn't find a location in that link. In Google Maps, open the shop, tap Share > Copy link, and paste it here.");
  }

  const address = await reverseGeocode(coords.lat, coords.lng);
  return json({ ...coords, placeName, address });
});

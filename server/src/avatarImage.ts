import { AVATAR_MAX_BYTES, AVATAR_PX } from '../../shared/src/avatars.ts';

/**
 * An uploaded avatar as the server takes it (Р-146). The page crops the picture to a square,
 * shrinks it to AVATAR_PX and encodes it as WebP (JPEG where the browser cannot make WebP). The
 * server does not trust that: it reads the file's own header, takes only a still WebP or a JPEG of
 * exactly that size, and writes the file anew without anything but the picture — no EXIF (where
 * a photo was taken), no XMP, no colour profile, no comments. The game has no image library
 * (decisions: no dependencies), so the pixels themselves are not re-encoded; a browser decodes
 * them as it decodes any picture of the web.
 */

export type AvatarType = 'image/webp' | 'image/jpeg';

export interface AvatarImage {
  type: AvatarType;
  bytes: Uint8Array;
}

const DATA_URL = /^data:(image\/(?:webp|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/;

/** A picture from the page's `data:` address, cleaned; null when it is not an avatar the game takes. */
export function readAvatarUpload(raw: unknown): AvatarImage | null {
  // Base64 is a third longer than the bytes it carries.
  if (typeof raw !== 'string' || raw.length > 40 + Math.ceil((AVATAR_MAX_BYTES * 4) / 3)) return null;
  const match = DATA_URL.exec(raw);
  if (!match) return null;
  const bytes = new Uint8Array(Buffer.from(match[2]!, 'base64'));
  return cleanAvatar(bytes, match[1] as AvatarType);
}

/** The picture without its metadata, or null when it is not a still square of AVATAR_PX in the named format. */
export function cleanAvatar(bytes: Uint8Array, type: AvatarType): AvatarImage | null {
  if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) return null;
  const cleaned = type === 'image/webp' ? cleanWebp(bytes) : cleanJpeg(bytes);
  if (!cleaned || cleaned.width !== AVATAR_PX || cleaned.height !== AVATAR_PX) return null;
  return { type, bytes: cleaned.bytes };
}

interface Cleaned {
  bytes: Uint8Array;
  width: number;
  height: number;
}

const ascii = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));
const le16 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const le32 = (b: Uint8Array, at: number): number => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/**
 * A WebP keeps only the chunks of the picture: VP8X (with the flags of the dropped chunks cleared),
 * ALPH and one VP8 or VP8L. An animation is refused.
 */
function cleanWebp(b: Uint8Array): Cleaned | null {
  if (b.length < 20 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return null;
  const end = Math.min(b.length, 8 + le32(b, 4));
  const kept: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let images = 0;
  let at = 12;
  while (at + 8 <= end) {
    const name = ascii(b, at, 4);
    const size = le32(b, at + 4);
    const dataAt = at + 8;
    if (dataAt + size > end) return null;
    const data = b.subarray(dataAt, dataAt + size);
    const whole = b.slice(at, dataAt + size + (size % 2));
    if (name === 'VP8X') {
      if (size < 10 || (data[0]! & 0x02) !== 0) return null;
      // Only the alpha flag stays: the colour profile, EXIF and XMP are gone.
      whole[8] = data[0]! & 0x10;
      width = le24(data, 4) + 1;
      height = le24(data, 7) + 1;
      kept.push(whole);
    } else if (name === 'ALPH') {
      kept.push(whole);
    } else if (name === 'VP8 ') {
      if (size < 10 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
      width = le16(data, 6) & 0x3fff;
      height = le16(data, 8) & 0x3fff;
      images++;
      kept.push(whole);
    } else if (name === 'VP8L') {
      if (size < 5 || data[0] !== 0x2f) return null;
      const bits = le32(data, 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
      images++;
      kept.push(whole);
    } else if (name === 'ANIM' || name === 'ANMF') {
      return null;
    }
    at = dataAt + size + (size % 2);
  }
  if (images !== 1) return null;
  const body = kept.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(12 + body);
  out.set(b.subarray(0, 12));
  const riffSize = 4 + body;
  out.set([riffSize & 0xff, (riffSize >>> 8) & 0xff, (riffSize >>> 16) & 0xff, (riffSize >>> 24) & 0xff], 4);
  let put = 12;
  for (const chunk of kept) {
    out.set(chunk, put);
    put += chunk.length;
  }
  return { bytes: out, width, height };
}

/** A JPEG loses its APP1–APP15 segments (EXIF, XMP, colour profile…) and its comments. */
function cleanJpeg(b: Uint8Array): Cleaned | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let scan = false;
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = (b[at + 2]! << 8) | b[at + 3]!;
    if (length < 2 || at + 2 + length > b.length) return null;
    const segment = b.subarray(at, at + 2 + length);
    // Start of a frame (not DHT C4, JPG C8, DAC CC): the size of the picture.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      height = (b[at + 5]! << 8) | b[at + 6]!;
      width = (b[at + 7]! << 8) | b[at + 8]!;
    }
    const metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) parts.push(segment);
    at += 2 + length;
    // After the start of the scan come the coded pixels up to the end: they are kept as they are.
    if (marker === 0xda) {
      scan = true;
      parts.push(b.subarray(at));
      break;
    }
  }
  if (!scan || width === 0 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return null;
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let put = 0;
  for (const part of parts) {
    out.set(part, put);
    put += part.length;
  }
  return { bytes: out, width, height };
}

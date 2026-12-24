// Reads a picture file part by part, to tell whether it is a picture and has no part that does not belong to
// one. It decodes nothing: bytes hidden in the compressed pixels or their tables are not seen.

const textAt = (file: Buffer, at: number, length: number) => file.toString('latin1', at, at + length);

/** A color profile says how long it is, and has its signature at byte 36. */
const isColorProfile = (part: Buffer) =>
  part.length >= 128 && part.readUInt32BE(0) === part.length && textAt(part, 36, 4) === 'acsp';

/**
 * The parts of a WebP that belong to its picture, and what tells that each is what it is called. EXIF and
 * XMP are not among them.
 */
const WEBP_PARTS: Readonly<Record<string, (part: Buffer) => boolean>> = {
  VP8X: (part) => part.length === 10,
  ICCP: isColorProfile,
  'VP8 ': (part) => textAt(part, 3, 3) === '\x9d\x01\x2a',
  VP8L: (part) => part[0] === 0x2f,
};

function webpProblem(file: Buffer): string | null {
  if (file.readUInt32LE(4) + 8 !== file.length) return 'its length is not the one it says';
  const names: string[] = [];
  let at = 12;
  while (at + 8 <= file.length) {
    const name = textAt(file, at, 4);
    const length = file.readUInt32LE(at + 4);
    const belongs = Object.hasOwn(WEBP_PARTS, name) && WEBP_PARTS[name](file.subarray(at + 8, at + 8 + length));
    if (!belongs || names.includes(name)) return `it has a part that is no picture: ${JSON.stringify(name)}`;
    names.push(name);
    at += 8 + length + (length % 2);
  }
  if (at !== file.length) return 'its last part is cut off';
  return names.includes('VP8 ') !== names.includes('VP8L') ? null : 'it has no pixels, or two pictures';
}

const FRAMES = [0xc0, 0xc2];
const SCAN = 0xda;
const END = 0xd9;

/** Whether the JPEG segment with this marker belongs to a picture. No comment does, nor Exif or XMP. */
function isPicturePart(marker: number, part: Buffer): boolean {
  // The JFIF header without a small picture in it, and a color profile, which a browser writes, in one piece.
  if (marker === 0xe0) return part.length === 14 && textAt(part, 0, 5) === 'JFIF\0';
  if (marker === 0xe2) return textAt(part, 0, 14) === 'ICC_PROFILE\0\x01\x01' && isColorProfile(part.subarray(14));
  // Tables, and how often the scan starts afresh.
  return [0xdb, 0xc4, 0xdd, SCAN, ...FRAMES].includes(marker);
}

/** Where the compressed pixels that begin at `start` end: at the next marker that is not part of them. */
function endOfScan(file: Buffer, start: number): number {
  let at = start;
  while (at + 1 < file.length) {
    const next = file[at + 1];
    if (file[at] === 0xff && next !== 0 && (next < 0xd0 || next > 0xd7)) return at;
    at += 1;
  }
  return file.length;
}

function jpegProblem(file: Buffer): string | null {
  let frames = 0;
  let scans = 0;
  let at = 2;
  while (at + 4 <= file.length) {
    if (file[at] !== 0xff) return 'its parts do not follow each other';
    const marker = file[at + 1];
    if (marker === END) return 'something follows its end';
    const end = at + 2 + file.readUInt16BE(at + 2);
    if (!isPicturePart(marker, file.subarray(at + 4, end))) return `it has a part that is no picture: ${marker.toString(16)}`;
    if (FRAMES.includes(marker)) frames += 1;
    if (marker === SCAN && frames !== 1) return 'its pixels do not follow one frame';
    if (marker === SCAN) scans += 1;
    at = marker === SCAN ? endOfScan(file, end) : end;
  }
  if (at + 2 !== file.length || file[at] !== 0xff || file[at + 1] !== END) return 'it is cut off';
  return frames === 1 && scans > 0 ? null : 'it has no pixels, or two pictures';
}

/** Why the file is not a whole JPEG or WebP with only a picture's own parts, or null when it is one. */
export function pictureProblem(file: Buffer): string | null {
  if (file.length < 16) return 'it is too short';
  if (textAt(file, 0, 3) === '\xff\xd8\xff') return jpegProblem(file);
  if (textAt(file, 0, 4) === 'RIFF' && textAt(file, 8, 4) === 'WEBP') return webpProblem(file);
  return 'it is no JPEG or WebP';
}

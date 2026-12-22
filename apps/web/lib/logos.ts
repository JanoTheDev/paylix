import path from "node:path";

/** Uploaded logos. In Docker this folder is a volume, so an update keeps them. */
export const logoDir = () => path.join(process.cwd(), "public", "uploads", "logos");

const FORMATS = [
  { ext: "png", mime: "image/png", at: { 0: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] } },
  { ext: "jpg", mime: "image/jpeg", at: { 0: [0xff, 0xd8, 0xff] } },
  // "RIFF" .... "WEBP"
  { ext: "webp", mime: "image/webp", at: { 0: [0x52, 0x49, 0x46, 0x46], 8: [0x57, 0x45, 0x42, 0x50] } },
] as const;

/** What the bytes really are; null for anything that is no supported picture. */
export function sniffLogo(bytes: Uint8Array): { ext: string; mime: string } | null {
  return (
    FORMATS.find((format) =>
      Object.entries(format.at).every(([start, magic]) =>
        (magic as readonly number[]).every((byte, i) => bytes[Number(start) + i] === byte),
      ),
    ) ?? null
  );
}

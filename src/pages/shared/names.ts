const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(\.|$)/i;
const MAX_CHARS = 120;
const MAX_ENDING_CHARS = 10;

const trimEnds = (text: string) => text.replace(/^[ .]+|[ .]+$/g, '');
const unreserved = (name: string) => (RESERVED.test(name) ? `_${name}` : name);

/** The ending after the last dot, without the dot. */
export function ending(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

/** A file name is hostile text. This makes it safe to show and to save. */
export function cleanName(raw: string): string {
  let name = raw
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(/\p{Zs}/gu, ' ')
    .replace(/[/\\:*?"<>|]/g, '_');
  name = unreserved(trimEnds(name));

  // Counted in code points, so that no character is cut in half.
  const chars = Array.from(name);
  if (chars.length > MAX_CHARS) {
    const kept = Array.from(ending(name));
    const suffix = kept.length > 0 && kept.length <= MAX_ENDING_CHARS ? `.${kept.join('')}` : '';
    const stem = chars.slice(0, MAX_CHARS - Array.from(suffix).length).join('');
    name = unreserved(trimEnds(trimEnds(stem) + suffix));
  }
  return name || 'file';
}

const USUAL_ENDINGS = new Set(
  'pdf txt rtf csv doc docx xls xlsx ppt pptx odt ods odp jpg jpeg png gif webp heic heif tif tiff bmp'.split(' '),
);

/** A usual document or picture type. Anything else gets a stronger warning. */
export function isUsualType(name: string): boolean {
  return USUAL_ENDINGS.has(ending(name).toLowerCase());
}

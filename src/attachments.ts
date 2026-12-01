export const MAX_ATTACHMENT_BYTES = 50_000_000;
export const MAX_ATTACHMENTS = 10;
export const MAX_PDF_PAGES = 200;
export const MAX_ATTACHMENT_NAME = 120;

const extensions = 'txt md markdown json csv ts tsx js jsx html css py rs go java kt c cpp h sql yaml yml xml rb sh toml log swift';
const textTypes = new Set(extensions.split(' '));
export const ATTACHMENT_ACCEPT = ['pdf', 'png', 'jpg', 'jpeg', ...textTypes].map(ext => '.' + ext).join(',');
export const ATTACHMENT_MIMES = ['text/plain', 'application/pdf', 'image/png', 'image/jpeg'] as const;
export const ATTACHMENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function attachmentMime(name: string): typeof ATTACHMENT_MIMES[number] | undefined {
  const ext = /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext && textTypes.has(ext)) return 'text/plain';
}

export function validAttachmentName(name: string) {
  return name.length > 0 && name.length <= MAX_ATTACHMENT_NAME && !/[/\\\u0000-\u001f\u007f]/.test(name);
}
export function attachmentSizeError(size: number) {
  if (!Number.isSafeInteger(size) || size < 1) return 'Choose a non-empty file.';
  if (size > MAX_ATTACHMENT_BYTES) return 'Each attachment must be 50 MB or smaller.';
}

// Preserve previews and vision input for small images without buffering large uploads.
export const MAX_INLINE_IMAGE_BYTES = 4_000_000;

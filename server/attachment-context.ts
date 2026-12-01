import type { Attachment, Message, Model } from '../src/domain.ts';
import { MAX_INLINE_IMAGE_BYTES } from '../src/attachments.ts';
import type { Store } from './store.ts';

const COMMON_WORDS = new Set('the and for from with this that what where which when how you can was are does file attachment summarize please is in of to on at it by or if be as'.split(' '));

export function modelContextBudget(roomLimit: number, model: Model | undefined, instructions: string, responseLength: number) {
  // UTF-8 byte length is a conservative estimate when a provider reports only a token window.
  const measure = model?.contextTokens ? (text: string) => Buffer.byteLength(text) : (text: string) => text.length;
  const available = model?.contextTokens
    ? model.contextTokens - measure(instructions) - Math.min(4000, Math.max(80, Math.ceil(responseLength / 2))) - 128
    : roomLimit;
  return { limit: Math.max(0, Math.min(roomLimit, available)), measure };
}

type Budget = ReturnType<typeof modelContextBudget>;
function bounded(text: string, limit: number, measure: Budget['measure']) {
  if (limit <= 0) return '';
  if (measure(text) <= limit) return text;
  let low = 0;
  let high = Math.min(text.length, limit);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(text.slice(0, mid)) <= limit) low = mid;
    else high = mid - 1;
  }
  const end = /[\uD800-\uDBFF]/.test(text[low - 1]) ? low - 1 : low;
  return text.slice(0, end);
}

function selectAttachments(db: Store, files: Attachment[], question: string, budget: Budget, vision: boolean) {
  const { limit, measure } = budget;
  const terms = [...new Set((question.toLowerCase().replace(/@[^\s]+/g, '').match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [])
    .filter(term => term.length >= 2 && term.length <= 48 && !COMMON_WORDS.has(term)))].slice(0, 16);
  const matchers = terms.toSorted((a, b) => b.length - a.length)
    .map(term => new RegExp('(?<![\\p{L}\\p{N}_])' + term + '(?![\\p{L}\\p{N}_])', 'iu'));
  const images: Attachment[] = [];
  let imageBytes = 0;
  let skippedImages = false;
  let text = '';
  for (const [index, file] of files.entries()) {
    const share = Math.floor((limit - measure(text)) / (files.length - index));
    let excerpt = '';
    if (file.mime.startsWith('image/')) {
      if (vision && imageBytes + file.size <= MAX_INLINE_IMAGE_BYTES) {
        images.push(file);
        imageBytes += file.size;
        excerpt = 'Image supplied.';
      } else {
        skippedImages = true;
        excerpt = vision ? 'Image omitted by the per-request size limit.' : 'Image input is unavailable for this provider.';
      }
    } else if (file.text !== undefined) {
      excerpt = file.text;
    } else if (share > 80 && file.id && file.chunks) {
      excerpt = db.findAttachmentChunks(file.id, terms, Math.min(36, Math.ceil(share / 1800) + 1)).map(chunk => {
        const label = chunk.page ? `Page ${chunk.page}, excerpt ${chunk.ordinal}` : `Excerpt ${chunk.ordinal}`;
        const max = share - measure('Attachment ' + file.name + label) - 25;
        const match = matchers.map(matcher => matcher.exec(chunk.text)).find(result => result !== null);
        const firstMatch = match?.index;
        const start = firstMatch !== undefined && measure(chunk.text.slice(0, firstMatch)) > max / 2
          ? Math.max(0, firstMatch - Math.max(10, Math.floor(max / 4))) : 0;
        return '[' + label + ']\n' + (start ? '…' : '') + chunk.text.slice(start);
      }).join('\n\n');
    } else if (file.chunks === 0) {
      excerpt = 'No selectable text.';
    }
    const header = '\n\nAttachment ' + file.name + (file.partial ? ' (partial extraction)' : '') + ':\n';
    if (share > measure(header) && excerpt) text += header + bounded(excerpt, share - measure(header), measure);
  }
  return { text, images, skippedImages };
}

export function messageContext(db: Store, messages: Message[], trigger: Message, budget: Budget, vision: boolean) {
  const { limit, measure } = budget;
  const target = messages.find(item => item.id === trigger.replyTo);
  const lines = messages.filter(item => item.id !== trigger.id && item.id !== target?.id && item.text && item.status === 'complete');
  const format = (item: Message) => item.name + ': ' + item.text;
  const latest = bounded('Latest user message:\n' + trigger.text, Math.floor(limit / 2), measure);
  const reply = target ? bounded('\n\nReply target:\n' + format(target), Math.floor(limit / 4), measure) : '';
  const available = limit - measure(latest + reply);
  const attachments = selectAttachments(db, trigger.attachments, trigger.text, { limit: Math.min(Math.floor(limit / 2), available), measure }, vision);
  const input = latest + reply + attachments.text;
  let remaining = Math.max(0, limit - measure(input) - 32);
  const newest: string[] = [];
  let index = lines.length;
  while (--index >= 0) {
    const line = format(lines[index]);
    const size = measure(line) + 1;
    if (size > remaining) break;
    newest.unshift(line);
    remaining -= size;
  }
  const label = 'Earlier context (extract):\n';
  let compact = '';
  if (remaining > measure(label) && index >= 0) {
    const extracts: string[] = [];
    let space = remaining - measure(label);
    while (index >= 0 && space > 0) {
      const older = lines[index--];
      const extract = bounded(older.name + ': ' + older.text.replace(/\s+/g, ' ').slice(0, 100), space, measure);
      extracts.push(extract);
      space -= measure(extract) + 1;
    }
    compact = label + extracts.join('\n');
  }
  return {
    transcript: [compact, newest.join('\n'), input].filter(Boolean).join('\n\n'),
    images: attachments.images,
    skippedImages: attachments.skippedImages,
    previousSpeaker: (target?.provider ? target : lines.findLast(item => item.provider))?.name,
  };
}

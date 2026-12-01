import { z } from 'zod';
import { ATTACHMENT_ID, ATTACHMENT_MIMES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_PDF_PAGES, validAttachmentName } from '../src/attachments.ts';
import { FAILURES, MODES, PROVIDERS, TONES } from '../src/domain.ts';

const id = z.string().regex(/^[\w-]{1,80}$/);
const time = z.iso.datetime();
const name = z.string().trim().min(1).max(80);
const hexImage = z.string().max(180000).refine(value => !value || /^data:image\/(png|jpeg|webp);base64,[\w+/]+=*$/.test(value));
const modelId = z.string().max(140).regex(/^[\w./:+@-]*$/);
const level = z.string().max(35).regex(/^[\w-]*$/);
const count = (min: number, max: number) => z.number().int().min(min).max(max);
export const ModelSchema = z.object({ id: modelId.min(1), tier: z.enum(['light', 'standard', 'advanced']), reasoning: z.array(level.min(1)).max(10), contextTokens: count(512, 10_000_000).optional() });
export const ProviderSchema = z.object({
  enabled: z.boolean(), consent: z.boolean(), endpoint: z.string().trim().max(300),
  models: z.array(ModelSchema).max(150), scenario: z.enum(FAILURES),
}).refine(data => new Set(data.models.map(model => model.id)).size === data.models.length, 'Model IDs must be unique');
export const ParticipantSchema = z.object({
  id, name, role: z.string().max(100), personality: z.string().max(600), prompt: z.string().max(4000), language: z.string().max(60),
  provider: z.enum(PROVIDERS), model: modelId, reasoning: level, tone: z.enum(TONES), avatar: hexImage, priority: count(-20, 20),
  limit: count(0, 8), length: count(100, 8000), autoSpeak: z.boolean(), autoRoute: z.boolean(), pinModel: z.boolean(), pinReasoning: z.boolean(),
});
export const RoomFields = z.object({
  name, purpose: z.string().max(3000), mode: z.enum(MODES), parallel: z.boolean(), favorite: z.boolean(), paused: z.boolean(),
  participants: z.array(ParticipantSchema).max(16).refine(items => (
    new Set(items.map(item => item.id)).size === items.length &&
    new Set(items.map(item => item.name.toLowerCase())).size === items.length &&
    items.every(item => item.id !== 'you' && item.name.toLowerCase() !== 'you')
  ), 'Participant names and IDs must be unique'),
  limits: z.object({ calls: count(1, 16), rounds: count(1, 6), parallel: count(1, 4), timeout: count(2, 180),
    retries: count(0, 1), context: count(2000, 64000), continuous: z.boolean() }),
});
export const RoomSchema = RoomFields.extend({ id, createdAt: time, updatedAt: time, branchedFrom: id.optional() });
const LegacyAttachmentSchema = z.object({
  name: z.string().min(1).max(120).regex(/^[^/\\\u0000-\u001f]+$/), size: count(1, 1_500_000), mime: z.string().max(80),
  text: z.string().max(16000).optional(),
  image: z.string().max(2_001_000).regex(/^data:image\/(png|jpeg);base64,[\w+/]+=*$/).optional(),
  partial: z.boolean().optional(),
}).refine(a => {
  if (a.image) {
    if (a.text !== undefined || !a.image.startsWith('data:' + a.mime + ';base64,')) return false;
    const bytes = Buffer.from(a.image.split(',')[1], 'base64');
    if (bytes.length !== a.size) return false;
    return a.mime === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  }
  return a.text !== undefined && /^(text\/plain|application\/pdf)$/.test(a.mime);
}, 'Unsupported or invalid attachment');
export const AttachmentRefSchema = z.object({ id: z.string().regex(ATTACHMENT_ID) }).strict();
export const StoredAttachmentSchema = z.object({
  id: z.string().regex(ATTACHMENT_ID), name: z.string().refine(validAttachmentName, 'Invalid attachment name.'),
  mime: z.enum(ATTACHMENT_MIMES), size: count(1, MAX_ATTACHMENT_BYTES), chunks: count(0, Number.MAX_SAFE_INTEGER),
  pages: count(0, MAX_PDF_PAGES).optional(), partial: z.boolean().optional(),
});
const AttachmentSchema = z.union([StoredAttachmentSchema, LegacyAttachmentSchema]);
export const MessageSchema = z.object({
  id, roomId: id, authorId: id, name, tone: z.enum(TONES), avatar: hexImage.optional(), text: z.string().max(24000),
  createdAt: time, replyTo: id.optional(), sourceId: id.optional(), status: z.enum(['complete', 'streaming', 'stopped', 'failed']),
  provider: z.enum(PROVIDERS).optional(), model: modelId.optional(), reasoning: level.optional(), route: z.string().max(1000).optional(),
  attachments: z.array(AttachmentSchema).max(MAX_ATTACHMENTS), error: z.string().max(1000).optional(), edited: z.boolean().optional(),
  phase: z.string().max(160).optional(), runId: id.optional(),
});
export const SendSchema = z.object({
  text: z.string().trim().max(16000), replyTo: id.optional(), targets: z.array(id).max(16).optional(),
  attachments: z.array(z.union([AttachmentRefSchema, LegacyAttachmentSchema])).max(MAX_ATTACHMENTS),
}).refine(data => data.text || data.attachments.length, 'Write a message or attach a file');
export const PrefsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']), router: z.enum(['rules', 'model']), routerModel: modelId, routerProvider: z.enum(PROVIDERS),
  promote: z.boolean(), left: count(196, 420), right: count(240, 460), hideLeft: z.boolean(), hideRight: z.boolean(),
});
export const UsageSchema = z.object({
  id, roomId: id, messageId: id.optional(), provider: z.enum(PROVIDERS), participant: name, model: modelId, reasoning: level,
  reason: z.string().max(1000), outcome: z.enum(['running', 'complete', 'stopped', 'failed']), createdAt: time,
  kind: z.enum(['answer', 'router']), inputTokens: count(0, 100000000).optional(), outputTokens: count(0, 100000000).optional(),
  error: z.string().max(1000).optional(),
});
export const BackupSchema = z.object({
  version: z.literal(1), rooms: z.array(z.object({
    room: RoomSchema, messages: z.array(MessageSchema).max(20000), usage: z.array(UsageSchema).max(40000),
  })).max(500),
  activeRoom: id.optional(), preferences: PrefsSchema.optional(), presets: z.array(ParticipantSchema).max(160).optional(),
  providers: z.partialRecord(z.enum(PROVIDERS), ProviderSchema).optional(),
});

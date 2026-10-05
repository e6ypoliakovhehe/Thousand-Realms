import { MAP_SIZE } from '../../shared/src/map/constants.ts';
import { formatCoords } from '../../shared/src/format.ts';
import type { FeedbackListResponse } from '../../shared/src/protocol.ts';
import type { Store } from './store/store.ts';
import { FEEDBACK_KINDS } from './store/feedbackStore.ts';
import type { FeedbackContext, FeedbackImage, FeedbackKind, FeedbackRow } from './store/feedbackStore.ts';

/**
 * "Report a bug" (Р-108): the player writes what happened, the page adds what it knew (release,
 * device, screen, the tile it looked at, its last errors) and maybe a picture. The server checks
 * every field, keeps the report and tells the owner through the bot, after the report is saved.
 */

export const FEEDBACK_TEXT_MIN = 3;
export const FEEDBACK_TEXT_MAX = 2000;
/** A picture larger than this is refused: the page shrinks screenshots well below it. */
export const FEEDBACK_IMAGE_BYTES = 400 * 1024;
/** The body of a report with a picture in base64. */
export const FEEDBACK_BODY_BYTES = 600 * 1024;
/** Reports a player sees of his own. */
const OWN_SHOWN = 5;

const VIEWS = new Set(['city', 'research', 'army', 'alliance', 'map']);
const PLATFORMS = new Set(['telegram', 'app', 'browser']);

export type FeedbackRefusal = 'bad_kind' | 'bad_text' | 'bad_image' | 'too_many';

export interface FeedbackInput {
  kind: FeedbackKind;
  text: string;
  context: FeedbackContext;
  image: FeedbackImage | null;
}

/** A short line of plain text, or nothing. */
function line(value: unknown, max: number, pattern?: RegExp): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  if (!clean || (pattern && !pattern.test(clean))) return undefined;
  return clean;
}

function whole(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** What the page said about itself, every field checked; anything odd is left out, never refused. */
export function readContext(raw: unknown): FeedbackContext {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const context: FeedbackContext = {};
  const release = line(input.release, 32, /^[0-9a-f]+$/);
  if (release) context.release = release;
  if (typeof input.platform === 'string' && PLATFORMS.has(input.platform)) context.platform = input.platform as FeedbackContext['platform'];
  const client = line(input.client, 20, /^[a-z_]+$/);
  if (client) context.client = client;
  const screen = input.screen as Record<string, unknown> | null | undefined;
  if (typeof screen === 'object' && screen !== null) {
    const w = whole(screen.w, 1, 20_000);
    const h = whole(screen.h, 1, 20_000);
    const dpr = typeof screen.dpr === 'number' && screen.dpr > 0 && screen.dpr <= 10 ? Math.round(screen.dpr * 100) / 100 : undefined;
    if (w !== undefined && h !== undefined) context.screen = { w, h, dpr: dpr ?? 1 };
  }
  if (typeof input.view === 'string' && VIEWS.has(input.view)) context.view = input.view;
  const x = whole(input.x, 0, MAP_SIZE - 1);
  const y = whole(input.y, 0, MAP_SIZE - 1);
  if (x !== undefined && y !== undefined) {
    context.x = x;
    context.y = y;
  }
  const lang = line(input.lang, 5, /^[a-z]{2}$/);
  if (lang) context.lang = lang;
  const agent = line(input.agent, 300);
  if (agent) context.agent = agent;
  if (Array.isArray(input.errors)) {
    const errors = input.errors.map((error) => line(error, 200)).filter((error): error is string => error !== undefined).slice(0, 3);
    if (errors.length > 0) context.errors = errors;
  }
  return context;
}

/** A picture sent as a data URL: JPEG or PNG, checked by its first bytes, no bigger than FEEDBACK_IMAGE_BYTES. */
export function readImage(raw: unknown): FeedbackImage | null | 'bad' {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return 'bad';
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!match) return 'bad';
  if ((match[2]!.length * 3) / 4 > FEEDBACK_IMAGE_BYTES + 3) return 'bad';
  const bytes = new Uint8Array(Buffer.from(match[2]!, 'base64'));
  if (bytes.length === 0 || bytes.length > FEEDBACK_IMAGE_BYTES) return 'bad';
  const type = match[1] as FeedbackImage['type'];
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if ((type === 'image/jpeg' && !jpeg) || (type === 'image/png' && !png)) return 'bad';
  return { type, bytes };
}

/** The report as the page sent it, checked. */
export function readFeedback(body: Record<string, unknown>): { ok: true; input: FeedbackInput } | { ok: false; reason: FeedbackRefusal } {
  const kind = body.kind;
  if (typeof kind !== 'string' || !FEEDBACK_KINDS.includes(kind as FeedbackKind)) return { ok: false, reason: 'bad_kind' };
  if (typeof body.text !== 'string') return { ok: false, reason: 'bad_text' };
  // Lines are kept: a player may list the steps that led to the bug.
  const text = body.text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (text.length < FEEDBACK_TEXT_MIN || text.length > FEEDBACK_TEXT_MAX) return { ok: false, reason: 'bad_text' };
  const image = readImage(body.image);
  if (image === 'bad') return { ok: false, reason: 'bad_image' };
  return { ok: true, input: { kind: kind as FeedbackKind, text, context: readContext(body.context), image } };
}

const KIND_WORDS: Record<FeedbackKind, string> = { bug: 'Ошибка', idea: 'Идея', other: 'Сообщение' };

/** What the page knew, in one line for the owner. */
export function contextLine(context: FeedbackContext): string {
  const parts: string[] = [];
  if (context.view) parts.push(`экран ${context.view}`);
  if (context.x !== undefined && context.y !== undefined) parts.push(formatCoords(context.x, context.y));
  if (context.platform) parts.push(context.client ? `${context.platform} (${context.client})` : context.platform);
  if (context.screen) parts.push(`${context.screen.w}×${context.screen.h}@${context.screen.dpr}`);
  if (context.lang) parts.push(context.lang);
  if (context.release) parts.push(`выпуск ${context.release}`);
  return parts.join(' · ');
}

/** The owner's message about a new report. The texts are for the owner only and are in Russian. */
export function ownerText(row: FeedbackRow, playerName: string): string {
  const lines = [`${KIND_WORDS[row.kind]} №${row.id} от «${playerName}» (игрок ${row.playerId}):`, row.text, '', contextLine(row.context)];
  if (row.context.errors?.length) lines.push(`Последние ошибки страницы: ${row.context.errors.join(' | ')}`);
  lines.push(`Ответить: npm run admin -- bug-answer ${row.id} текст`);
  return lines.join('\n');
}

export interface FeedbackDeps {
  store: Store;
  now: () => number;
  /** Told after the report is saved. Never throws into the request. */
  onReport?: (row: FeedbackRow, image: FeedbackImage | null) => void;
  log?: (message: string) => void;
}

export interface Feedback {
  send(playerId: number, body: Record<string, unknown>): { ok: true; id: number } | { ok: false; reason: FeedbackRefusal };
  /** The player's latest reports and the owner's answers. */
  own(playerId: number): FeedbackListResponse;
}

export function createFeedback(deps: FeedbackDeps): Feedback {
  return {
    send(playerId, body) {
      const read = readFeedback(body);
      if (!read.ok) return read;
      const { kind, text, context, image } = read.input;
      const id = deps.store.feedback.add({ playerId, kind, text, context, image, at: deps.now() });
      if (id === null) return { ok: false, reason: 'too_many' };
      const row = deps.store.feedback.get(id);
      if (row && deps.onReport) {
        try {
          deps.onReport(row, image);
        } catch (error) {
          deps.log?.(`report ${id} not forwarded: ${String(error)}`);
        }
      }
      return { ok: true, id };
    },

    own(playerId) {
      return {
        reports: deps.store.feedback.of(playerId, OWN_SHOWN).map((row) => ({
          id: row.id,
          kind: row.kind,
          text: row.text,
          at: row.at,
          answer: row.answer,
          answeredAt: row.answeredAt,
        })),
      };
    },
  };
}

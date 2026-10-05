import { formatDuration } from '../../shared/src/format.ts';
import { getLang, t } from '../../shared/src/i18n.ts';
import type { FeedbackContextView, FeedbackKindView, FeedbackListResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { recentErrors } from './errorReport.ts';
import { icon } from './icons.ts';

/**
 * "Report a bug" (Р-109): the sheet the player's sheet opens. The player picks what it is, writes
 * what happened and may add a screenshot; the page adds what it knows (device, screen, the tab and
 * the tile it looks at, its last errors). Below are the player's latest reports and the answers.
 */

export interface FeedbackSheet {
  sheet: HTMLElement;
  open(): void;
  close(): void;
}

/** Where the player is in the game right now: the tab and, on the map, the tile in the middle. */
export interface FeedbackPlace {
  view: string;
  x?: number;
  y?: number;
}

/** The longest side of a screenshot after shrinking, and the size the server takes. */
export const SHOT_SIDE = 1280;
export const SHOT_BYTES = 380 * 1024;
const TEXT_MAX = 2000;

const KINDS: { id: FeedbackKindView; name: string }[] = [
  { id: 'bug', name: 'Ошибка' },
  { id: 'idea', name: 'Идея' },
  { id: 'other', name: 'Другое' },
];

const REFUSALS: Record<string, string> = {
  too_many: 'Слишком много сообщений за час. Попробуйте позже.',
  bad_text: 'Опишите подробнее: хотя бы несколько слов.',
  bad_image: 'Эту картинку не получилось приложить. Попробуйте другую или отправьте без неё.',
  body_too_large: 'Картинка слишком большая. Попробуйте другую или отправьте без неё.',
};

/** The size a picture is drawn at so that its longest side is at most `max`. */
export function fitSize(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A picture from the device as a JPEG data URL small enough for the server; null when it cannot be read. */
async function shrink(file: File): Promise<string | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  for (const [side, quality] of [[SHOT_SIDE, 0.8], [1024, 0.7], [800, 0.6]] as const) {
    const size = fitSize(bitmap.width, bitmap.height, side);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality));
    if (blob && blob.size <= SHOT_BYTES) {
      return new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => done(null);
        reader.readAsDataURL(blob);
      });
    }
  }
  return null;
}

/** What the page knows about where it runs. */
function deviceContext(api: Api): FeedbackContextView {
  const webApp = (globalThis as { Telegram?: { WebApp?: { platform?: string } } }).Telegram?.WebApp;
  const standalone = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
  const context: FeedbackContextView = {
    platform: api.inTelegram() ? 'telegram' : standalone ? 'app' : 'browser',
    screen: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 },
    lang: getLang(),
    agent: navigator.userAgent,
  };
  if (api.inTelegram() && webApp?.platform && /^[a-z_]+$/.test(webApp.platform)) context.client = webApp.platform;
  const errors = recentErrors();
  if (errors.length > 0) context.errors = errors;
  return context;
}

export function createFeedback(options: { api: Api; place: () => FeedbackPlace; onOpen: () => void }): FeedbackSheet {
  const { api } = options;
  const sheet = el('div', 'hud-plate hud-sheet feedback');
  sheet.hidden = true;
  const title = el('h3', 'shop-title', t('Сообщить о баге'));
  const kinds = el('div', 'feedback-kinds');
  let kind: FeedbackKindView = 'bug';
  const kindButtons = KINDS.map(({ id, name }) => {
    const button = el('button', 'feedback-kind', t(name));
    button.type = 'button';
    button.addEventListener('click', () => {
      kind = id;
      paintKinds();
    });
    kinds.append(button);
    return { id, button };
  });
  function paintKinds(): void {
    for (const { id, button } of kindButtons) button.setAttribute('aria-pressed', String(id === kind));
  }
  paintKinds();

  const text = el('textarea', 'text-input feedback-text');
  text.rows = 5;
  text.maxLength = TEXT_MAX;
  const note = el('p', 'hud-sheet-text feedback-note', t('К сообщению приложатся версия игры, устройство, размер экрана и место на карте, где вы были.'));

  const shotRow = el('div', 'feedback-shot');
  const shotInput = el('input');
  shotInput.type = 'file';
  shotInput.accept = 'image/*';
  shotInput.hidden = true;
  const shotButton = el('button', 'hud-sheet-button hud-sheet-quiet feedback-wide');
  shotButton.type = 'button';
  shotButton.append(icon('i-image'), el('span', '', t('Приложить снимок экрана')));
  const preview = el('img', 'feedback-preview');
  preview.alt = '';
  const dropShot = el('button', 'feedback-drop');
  dropShot.type = 'button';
  dropShot.setAttribute('aria-label', t('Убрать снимок'));
  dropShot.append(icon('i-close'));
  const previewBox = el('div', 'feedback-preview-box');
  previewBox.append(preview, dropShot);
  previewBox.hidden = true;
  shotRow.append(shotInput, shotButton, previewBox);

  const send = el('button', 'hud-sheet-button feedback-wide');
  send.type = 'button';
  send.append(icon('i-bug'), el('span', '', t('Отправить')));
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  const ownTitle = el('h3', 'shop-title', t('Ваши сообщения'));
  const ownList = el('ul', 'feedback-list');
  ownTitle.hidden = true;
  sheet.append(title, kinds, text, note, shotRow, send, message, ownTitle, ownList);

  let shot: string | null = null;
  let sending = false;

  function say(words: string): void {
    setText(message, words);
    message.hidden = words === '';
  }

  function placeholder(): void {
    text.placeholder = kind === 'idea' ? t('Что бы вы добавили или изменили?') : t('Что случилось? Если можете, опишите шаги, после которых это произошло.');
  }
  for (const { button } of kindButtons) button.addEventListener('click', placeholder);
  placeholder();

  function setShot(dataUrl: string | null): void {
    shot = dataUrl;
    previewBox.hidden = dataUrl === null;
    shotButton.hidden = dataUrl !== null;
    if (dataUrl) preview.src = dataUrl;
    else preview.removeAttribute('src');
  }

  shotButton.addEventListener('click', () => shotInput.click());
  dropShot.addEventListener('click', () => setShot(null));
  shotInput.addEventListener('change', () => {
    const file = shotInput.files?.[0];
    shotInput.value = '';
    if (!file) return;
    say(t('Готовлю снимок…'));
    void shrink(file).then((dataUrl) => {
      setShot(dataUrl);
      say(dataUrl ? '' : t('Эту картинку не получилось приложить. Попробуйте другую или отправьте без неё.'));
    });
  });

  function renderOwn(data: FeedbackListResponse): void {
    ownList.replaceChildren();
    ownTitle.hidden = data.reports.length === 0;
    const now = api.now();
    for (const report of data.reports) {
      const item = el('li', 'feedback-item');
      const head = el('span', 'feedback-head', `${t(KINDS.find((k) => k.id === report.kind)?.name ?? 'Другое')} · ${t`${formatDuration(Math.max(0, now - report.at))} назад`}`);
      const words = el('span', 'feedback-words', report.text);
      item.append(head, words);
      if (report.answer !== null) item.append(el('span', 'feedback-answer', t`Ответ: ${report.answer}`));
      else item.append(el('span', 'feedback-head', t('Получено, ответ ещё не пришёл')));
      ownList.append(item);
    }
  }

  function loadOwn(): void {
    api.feedback().then(renderOwn, () => undefined);
  }

  send.addEventListener('click', () => {
    if (sending) return;
    const words = text.value.trim();
    if (words.length < 3) {
      say(t('Опишите подробнее: хотя бы несколько слов.'));
      return;
    }
    sending = true;
    send.disabled = true;
    say(t('Отправляю…'));
    const place = options.place();
    const context: FeedbackContextView = { ...deviceContext(api), view: place.view };
    if (place.x !== undefined && place.y !== undefined) {
      context.x = place.x;
      context.y = place.y;
    }
    api
      .sendFeedback({ kind, text: words, context, ...(shot ? { image: shot } : {}) })
      .then(
        () => {
          text.value = '';
          setShot(null);
          say(t('Спасибо! Сообщение получено. Ответ появится здесь, а если у вас есть Telegram — придёт и от бота.'));
          loadOwn();
        },
        (error: unknown) => {
          const code = (error as { code?: unknown } | null)?.code;
          const refusal = typeof code === 'string' ? REFUSALS[code] : undefined;
          say(refusal ? t(refusal) : t('Не получилось. Попробуйте ещё раз.'));
        },
      )
      .finally(() => {
        sending = false;
        send.disabled = false;
      });
  });

  return {
    sheet,
    open() {
      options.onOpen();
      sheet.hidden = false;
      say('');
      loadOwn();
    },
    close() {
      sheet.hidden = true;
    },
  };
}

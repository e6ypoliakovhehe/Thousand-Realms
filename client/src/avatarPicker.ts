import { AVATAR_MAX_BYTES, AVATAR_PX, STOCK_AVATARS } from '../../shared/src/avatars.ts';
import { t } from '../../shared/src/i18n.ts';
import type { CityResponse } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { avatarEl, paintAvatar } from './avatars.ts';
import { el, setText } from './dom.ts';
import type { GameStore } from './store.ts';

/**
 * The avatar in the player's sheet (Р-144): the player as others see him, and a way to change it —
 * a stock emblem, the letter of the name, a picture from the device or the Telegram photo. A picture
 * is cropped here to a square by dragging and zooming, shrunk to 128 pixels and encoded as WebP
 * (JPEG where the browser cannot), so that what leaves the device is small and has no metadata.
 */

export interface AvatarPicker {
  root: HTMLElement;
  /** Called by the sheet every tick while it is open. */
  render(response: CityResponse): void;
  /** The sheet closed: the picker folds up. */
  close(): void;
}

const ERROR_TEXT: Record<string, string> = {
  bad_avatar: 'Такого аватара нет.',
  bad_image: 'Картинка не подошла. Попробуйте другую.',
  too_many: 'Свои картинки можно загружать до 5 раз в сутки. Аватары из набора — без ограничений.',
  upload_closed: 'Загрузка своих картинок для вас пока закрыта. Аватары из набора доступны.',
  no_photo: 'В Telegram нет фото профиля или оно скрыто настройками.',
  network: 'Нет связи с сервером. Проверьте интернет.',
};

const errorText = (error: unknown): string => t(ERROR_TEXT[error instanceof ApiError ? error.code : 'network'] ?? 'Не получилось. Попробуйте ещё раз.');

/** Side of the cropping square on the screen, in CSS pixels. */
const VIEW = 200;
const MAX_ZOOM = 4;

/** A picture to crop: what `drawImage` takes, and its size. */
interface Source {
  image: CanvasImageSource;
  w: number;
  h: number;
}

async function sourceOf(blob: Blob): Promise<Source> {
  // A photo from a phone is turned the way it was taken.
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  return { image: bitmap, w: bitmap.width, h: bitmap.height };
}

/** The square, shrunk to AVATAR_PX: WebP if the browser makes it, JPEG otherwise; smaller until it fits. */
function encode(canvas: HTMLCanvasElement): string | null {
  for (const quality of [0.86, 0.75, 0.6, 0.45]) {
    let data = canvas.toDataURL('image/webp', quality);
    if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', quality);
    if (((data.length - data.indexOf(',') - 1) * 3) / 4 <= AVATAR_MAX_BYTES) return data;
  }
  return null;
}

export function createAvatarPicker(options: { api: Api; store: GameStore }): AvatarPicker {
  const { api, store } = options;
  const root = el('div', 'ava-picker');

  // ---- The player as others see him
  const head = el('div', 'ava-head');
  const big = avatarEl(undefined, '', 'ava-l');
  const headText = el('div', 'ava-head-text');
  const name = el('b', 'ava-name');
  const change = el('button', 'hud-sheet-button ava-change', t('Сменить аватар'));
  change.type = 'button';
  headText.append(name, change);
  head.append(big, headText);

  // ---- The choice
  const panel = el('div', 'ava-panel');
  panel.hidden = true;
  const grid = el('div', 'ava-grid');
  const choices = new Map<string, HTMLButtonElement>();
  const letterChoice = el('button', 'ava-choice');
  letterChoice.type = 'button';
  letterChoice.title = t('Первая буква имени');
  choices.set('', letterChoice);
  grid.append(letterChoice);
  for (const id of STOCK_AVATARS) {
    const button = el('button', 'ava-choice');
    button.type = 'button';
    button.append(avatarEl(id, '', 'ava-m'));
    choices.set(id, button);
    grid.append(button);
  }
  const uploadRow = el('div', 'hud-sheet-row');
  const uploadButton = el('button', 'hud-sheet-button', t('Загрузить своё'));
  const telegramButton = el('button', 'hud-sheet-button', t('Фото из Telegram'));
  for (const button of [uploadButton, telegramButton]) button.type = 'button';
  telegramButton.hidden = !api.inTelegram();
  uploadRow.append(uploadButton, telegramButton);
  const file = el('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.hidden = true;
  const note = el('p', 'hud-sheet-text ava-note', t('Свою картинку видят все игроки. На чужие картинки можно пожаловаться; неподходящую владелец игры уберёт.'));
  const message = el('p', 'hud-sheet-text ava-message');
  message.hidden = true;
  panel.append(grid, uploadRow, file, note, message);

  // ---- Cropping a picture
  const crop = el('div', 'ava-crop');
  crop.hidden = true;
  const view = el('canvas', 'ava-crop-view');
  const dpr = Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)));
  view.width = VIEW * dpr;
  view.height = VIEW * dpr;
  const zoomInput = el('input', 'ava-zoom');
  zoomInput.type = 'range';
  zoomInput.min = '1';
  zoomInput.max = String(MAX_ZOOM);
  zoomInput.step = '0.01';
  zoomInput.value = '1';
  zoomInput.setAttribute('aria-label', t('Масштаб'));
  const cropHint = el('p', 'hud-sheet-text ava-note', t('Передвиньте картинку и выберите масштаб.'));
  const cropRow = el('div', 'hud-sheet-row');
  const cropSave = el('button', 'hud-sheet-button', t('Поставить'));
  const cropCancel = el('button', 'hud-sheet-button hud-sheet-quiet', t('Отмена'));
  for (const button of [cropSave, cropCancel]) button.type = 'button';
  cropRow.append(cropSave, cropCancel);
  crop.append(view, zoomInput, cropHint, cropRow);

  root.append(head, panel, crop);

  let busy = false;
  let source: Source | null = null;
  let zoom = 1;
  let cx = 0;
  let cy = 0;

  function say(text: string | null): void {
    message.hidden = text === null;
    setText(message, text ?? '');
  }

  function setBusy(on: boolean): void {
    busy = on;
    for (const button of [...choices.values(), uploadButton, telegramButton, cropSave]) button.disabled = on;
  }

  const side = (): number => (source ? Math.min(source.w, source.h) / zoom : 0);

  /** Keeps the square inside the picture. */
  function clamp(): void {
    if (!source) return;
    const half = side() / 2;
    cx = Math.min(source.w - half, Math.max(half, cx));
    cy = Math.min(source.h - half, Math.max(half, cy));
  }

  function draw(): void {
    const ctx = view.getContext('2d');
    if (!ctx || !source) return;
    const s = side();
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, cx - s / 2, cy - s / 2, s, s, 0, 0, view.width, view.height);
  }

  function openCrop(next: Source): void {
    source = next;
    zoom = 1;
    zoomInput.value = '1';
    cx = next.w / 2;
    cy = next.h / 2;
    clamp();
    crop.hidden = false;
    panel.hidden = true;
    say(null);
    draw();
  }

  function closeCrop(): void {
    crop.hidden = true;
    if (source && 'close' in source.image) (source.image as ImageBitmap).close();
    source = null;
  }

  // Dragging moves the picture under the square.
  let drag: { id: number; x: number; y: number } | null = null;
  view.addEventListener('pointerdown', (event) => {
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    view.setPointerCapture(event.pointerId);
  });
  view.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const scale = side() / view.clientWidth;
    cx -= (event.clientX - drag.x) * scale;
    cy -= (event.clientY - drag.y) * scale;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    clamp();
    draw();
  });
  const endDrag = (): void => {
    drag = null;
  };
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);
  zoomInput.addEventListener('input', () => {
    zoom = Math.min(MAX_ZOOM, Math.max(1, Number(zoomInput.value) || 1));
    clamp();
    draw();
  });
  view.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      zoom = Math.min(MAX_ZOOM, Math.max(1, zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1)));
      zoomInput.value = String(zoom);
      clamp();
      draw();
    },
    { passive: false },
  );

  function run(action: () => Promise<CityResponse>, after?: () => void): void {
    if (busy) return;
    setBusy(true);
    say(null);
    store
      .run(action)
      .then(() => after?.())
      .catch((error: unknown) => say(errorText(error)))
      .finally(() => setBusy(false));
  }

  cropSave.addEventListener('click', () => {
    if (!source) return;
    const out = el('canvas');
    out.width = AVATAR_PX;
    out.height = AVATAR_PX;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    const s = side();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, cx - s / 2, cy - s / 2, s, s, 0, 0, AVATAR_PX, AVATAR_PX);
    const data = encode(out);
    if (!data) {
      say(t(ERROR_TEXT.bad_image!));
      return;
    }
    run(
      () => api.uploadAvatar(data),
      () => {
        closeCrop();
        panel.hidden = true;
      },
    );
  });
  cropCancel.addEventListener('click', () => {
    closeCrop();
    panel.hidden = false;
  });

  change.addEventListener('click', () => {
    if (!crop.hidden) return;
    panel.hidden = !panel.hidden;
    say(null);
  });
  for (const [id, button] of choices) {
    button.addEventListener('click', () => run(() => api.setAvatar(id === '' ? null : id)));
  }
  uploadButton.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const picked = file.files?.[0];
    file.value = '';
    if (!picked) return;
    if (!picked.type.startsWith('image/')) {
      say(t(ERROR_TEXT.bad_image!));
      return;
    }
    sourceOf(picked)
      .then(openCrop)
      .catch(() => say(t('Эту картинку не получилось открыть. Попробуйте JPEG или PNG.')));
  });
  telegramButton.addEventListener('click', () => {
    if (busy) return;
    setBusy(true);
    say(null);
    api
      .telegramPhoto()
      .then(async (data) => openCrop(await sourceOf(await (await fetch(data)).blob())))
      .catch((error: unknown) => say(errorText(error)))
      .finally(() => setBusy(false));
  });

  return {
    root,
    render(response) {
      const { avatar, name: playerName } = response.player;
      setText(name, playerName);
      paintAvatar(big, avatar, playerName);
      paintAvatar(letterChoice.querySelector('.ava') ?? letterChoice.appendChild(avatarEl(undefined, playerName, 'ava-m')), undefined, playerName);
      for (const [id, button] of choices) button.classList.toggle('ava-choice-on', (avatar ?? '') === id);
    },
    close() {
      closeCrop();
      panel.hidden = true;
      say(null);
    },
  };
}

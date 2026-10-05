import { LANGS, getLang, t } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import { icon } from '../icons.ts';
import { LANG_NAMES } from '../lang.ts';
import { disablePush, enablePush, pushState, pushSupported } from '../push.ts';
import type { PushState } from '../push.ts';

/**
 * Settings (Р-112): the language of the game, notifications of this device and the way to tell the
 * owner about a bug. The account (ways in, installing, leaving) stays in the player's sheet.
 */

export interface SettingsScreenOptions {
  root: HTMLElement;
  api: Api;
  /** The player picked another language: the page starts anew in it. */
  onChooseLang: (lang: Lang) => void;
  /** Opens the sheet "Сообщить о баге". */
  onReportBug: () => void;
}

export interface SettingsScreen {
  show(): void;
  hide(): void;
}

export function createSettingsScreen(options: SettingsScreenOptions): SettingsScreen {
  const { root, api } = options;
  const browser = !api.inTelegram();

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');

  // ---- Language: every name in its own words, so the switch is readable in either
  const langCard = el('section', 'b-row settings-card');
  const langHead = el('div', 'b-head');
  langHead.append(el('h3', '', t('Язык')));
  const langTabs = el('div', 'research-tabs');
  for (const lang of LANGS) {
    const button = el('button', `research-tab${lang === getLang() ? ' research-tab-on' : ''}`, LANG_NAMES[lang]);
    button.type = 'button';
    button.lang = lang;
    button.addEventListener('click', () => {
      if (lang === getLang()) return;
      for (const other of langTabs.querySelectorAll('button')) other.disabled = true;
      options.onChooseLang(lang);
    });
    langTabs.append(button);
  }
  langCard.append(langHead, langTabs, el('p', 'b-effect', t('Язык меняется на всех устройствах и в сообщениях бота.')));

  // ---- Notifications: the browser's own; in Telegram the bot writes
  const pushCard = el('section', 'b-row settings-card');
  const pushHead = el('div', 'b-head');
  pushHead.append(el('h3', '', t('Уведомления')));
  const pushText = el('p', 'b-effect');
  const pushButton = el('button', 'link-button settings-button');
  pushButton.type = 'button';
  pushCard.append(pushHead, pushText, pushButton);
  let push: PushState = 'unsupported';
  let pushKey: string | null = null;

  function renderPush(): void {
    if (!browser) {
      pushButton.hidden = true;
      setText(pushText, t('В Telegram о стройке, походах и нападениях пишет бот игры.'));
      return;
    }
    pushButton.hidden = pushKey === null || push === 'unsupported' || push === 'denied';
    setText(
      pushText,
      push === 'on'
        ? t('Включены на этом устройстве: браузер сообщит о стройке, походах и нападениях.')
        : push === 'denied'
          ? t('Браузер запретил уведомления. Разрешите их в настройках сайта.')
          : push === 'unsupported' || pushKey === null
            ? t('Этот браузер не умеет присылать уведомления игры.')
            : t('Выключены на этом устройстве.'),
    );
    pushButton.replaceChildren(icon('i-bell'), el('span', '', push === 'on' ? t('Выключить') : t('Включить уведомления')));
  }
  pushButton.addEventListener('click', () => {
    if (!pushKey) return;
    pushButton.disabled = true;
    (push === 'on' ? disablePush(api) : enablePush(api, pushKey))
      .then(
        (state) => {
          push = state;
        },
        () => setText(pushText, t('Не получилось. Попробуйте ещё раз.')),
      )
      .finally(() => {
        pushButton.disabled = false;
        renderPush();
      });
  });

  // ---- Help
  const helpCard = el('section', 'b-row settings-card');
  const helpHead = el('div', 'b-head');
  helpHead.append(el('h3', '', t('Помощь')));
  const bugButton = el('button', 'link-button settings-button');
  bugButton.type = 'button';
  bugButton.append(icon('i-bug'), el('span', '', t('Сообщить о баге')));
  bugButton.addEventListener('click', options.onReportBug);
  helpCard.append(helpHead, el('p', 'b-effect', t('Ошибка или идея? Напишите, к сообщению можно приложить снимок экрана.')), bugButton);

  scroll.append(el('div', 'city-title', t('Настройки игры. Аккаунт и вход — в листе игрока, по нажатию на имя.')), langCard, pushCard, helpCard);
  root.append(scroll);
  renderPush();

  return {
    show() {
      root.hidden = false;
      if (!browser) return;
      // The key of the server's notifications comes with the account; the state is the browser's.
      const state = pushSupported() ? pushState().catch((): PushState => 'unsupported') : Promise.resolve<PushState>('unsupported');
      Promise.all([api.account().then((account) => account.push, () => null), state]).then(([key, now]) => {
        pushKey = key;
        push = now;
        renderPush();
      });
    },
    hide() {
      root.hidden = true;
    },
  };
}

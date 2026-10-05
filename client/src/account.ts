import { t } from '../../shared/src/i18n.ts';
import type { AccountView, LoginKind } from '../../shared/src/protocol.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { IconId } from './icons.ts';
import { canInstall, install, isInstalled, isIos, onInstallChange } from './install.ts';
import { refusalText } from './login.ts';
import { disablePush, enablePush, pushState, pushSupported } from './push.ts';
import type { PushState } from './push.ts';

/**
 * The account in the player's sheet (Р-092, Р-093): the ways into it, linking an address and
 * Telegram, unlinking, browser notifications, installing the game, logging out.
 */

export interface AccountOptions {
  api: Api;
  onOpenLink: (url: string) => void;
  /** The player logged out on this device: the page starts over. */
  onLoggedOut: () => void;
}

export interface AccountSection {
  root: HTMLElement;
  /** Asks the server again: called when the sheet opens. */
  refresh(): void;
}

const NAMES: Record<LoginKind, string> = {
  telegram: 'Telegram',
  email: 'Эл. почта',
  guest: 'Гость на этом устройстве',
};
const ICONS: Record<LoginKind, IconId> = { telegram: 'i-telegram', email: 'i-mail', guest: 'i-phone' };

/** Why the account refused, by the server's code; the codes of logging in are in login.ts. */
const REFUSALS: Record<string, string> = {
  has_email: 'К аккаунту уже привязана почта.',
  email_taken: 'Этот адрес уже привязан к другому аккаунту.',
  has_telegram: 'Telegram уже привязан.',
  no_bot: 'Привязать Telegram пока нельзя: бот ещё не запущен.',
  current_login: 'Нельзя отвязать вход, через который вы сейчас играете.',
  last_login: 'Это последний способ входа: без него в аккаунт не вернуться.',
};
const refusal = (error: unknown): string => {
  const code = error instanceof ApiError ? error.code : '';
  return REFUSALS[code] ? t(REFUSALS[code]) : refusalText(error);
};

export function createAccountSection(options: AccountOptions): AccountSection {
  const { api } = options;
  const browser = !api.inTelegram();
  const root = el('div', 'account');
  const title = el('b', 'account-title', t('Аккаунт'));
  const list = el('div', 'account-list');
  const message = el('p', 'hud-sheet-text account-message');
  message.hidden = true;

  // Linking an address: the address, then the code.
  const linkEmail = el('button', 'hud-sheet-button', t('Привязать почту'));
  const linkTelegram = el('button', 'hud-sheet-button', t('Привязать Telegram'));
  const links = el('div', 'hud-sheet-row');
  links.append(linkEmail, linkTelegram);
  const emailForm = el('form', 'account-form');
  const emailInput = el('input', 'text-input');
  emailInput.type = 'email';
  emailInput.autocomplete = 'email';
  emailInput.placeholder = t('Адрес почты');
  const codeInput = el('input', 'text-input account-code');
  codeInput.inputMode = 'numeric';
  codeInput.autocomplete = 'one-time-code';
  codeInput.maxLength = 6;
  codeInput.placeholder = '000000';
  codeInput.hidden = true;
  const emailSubmit = el('button', 'hud-sheet-button', t('Получить код'));
  emailSubmit.type = 'submit';
  emailForm.append(emailInput, codeInput, emailSubmit);
  emailForm.hidden = true;

  // The browser as an app: notifications and installing.
  const notifications = el('button', 'hud-sheet-button account-wide');
  const installButton = el('button', 'hud-sheet-button account-wide');
  installButton.append(icon('i-install'), el('span', '', t('Установить игру')));
  const installNote = el('p', 'hud-sheet-text account-note');
  const outEverywhere = el('button', 'hud-sheet-button hud-sheet-quiet account-wide', t('Выйти на других устройствах'));
  const logout = el('button', 'hud-sheet-button hud-sheet-quiet account-wide');
  logout.append(icon('i-exit'), el('span', '', t('Выйти')));
  for (const button of [linkEmail, linkTelegram, notifications, installButton, outEverywhere, logout]) button.type = 'button';

  root.append(title, list, links, emailForm, message, notifications, installButton, installNote, logout, outEverywhere);
  logout.hidden = !browser;
  notifications.hidden = true;

  let view: AccountView | null = null;
  let push: PushState = 'unsupported';
  let codeSentTo = '';

  function say(text: string): void {
    setText(message, text);
    message.hidden = text === '';
  }

  function render(): void {
    const account = view;
    list.replaceChildren();
    if (!account) return;
    for (const login of account.logins) {
      const row = el('div', 'account-row');
      const name = el('span', 'account-name');
      name.append(el('b', '', t(NAMES[login.kind])));
      if (login.label) name.append(el('span', 'account-label', login.label));
      if (login.current) name.append(el('span', 'account-label', t('вы вошли так')));
      row.append(icon(ICONS[login.kind], 'account-icon'), name);
      if (!login.current && account.logins.length > 1) {
        const unlink = el('button', 'account-unlink', t('Отвязать'));
        unlink.type = 'button';
        unlink.addEventListener('click', () => {
          unlink.disabled = true;
          api.unlink(login.kind).then(
            (next) => {
              view = next;
              say(t('Готово. На других устройствах нужно войти заново.'));
              render();
            },
            (error: unknown) => {
              unlink.disabled = false;
              say(refusal(error));
            },
          );
        });
        row.append(unlink);
      }
      list.append(row);
    }
    const has = (kind: LoginKind): boolean => account.logins.some((login) => login.kind === kind);
    linkEmail.hidden = has('email') || !account.emailLogin;
    linkTelegram.hidden = has('telegram') || !account.telegramLink || !browser;
    links.hidden = linkEmail.hidden && linkTelegram.hidden;
    if (has('email')) emailForm.hidden = true;
    // Notifications of the browser are for a game played in the browser; Telegram has the bot.
    notifications.hidden = !browser || account.push === null || push === 'unsupported';
    notifications.replaceChildren(
      icon('i-bell'),
      el('span', '', push === 'on' ? t('Уведомления: включены') : push === 'denied' ? t('Уведомления запрещены в браузере') : t('Включить уведомления')),
    );
    notifications.disabled = push === 'denied';
    installButton.hidden = !browser || !canInstall();
    const iosHint = browser && isIos() && !isInstalled();
    installNote.hidden = !iosHint;
    setText(installNote, iosHint ? t('На iPhone: «Поделиться» → «На экран Домой». Так игра откроется как приложение и сможет присылать уведомления.') : '');
  }

  linkEmail.addEventListener('click', () => {
    emailForm.hidden = !emailForm.hidden;
    codeInput.hidden = true;
    codeSentTo = '';
    setText(emailSubmit, t('Получить код'));
    if (!emailForm.hidden) emailInput.focus();
  });
  emailForm.addEventListener('submit', (event) => {
    event.preventDefault();
    emailSubmit.disabled = true;
    const address = emailInput.value.trim();
    if (!codeSentTo || codeSentTo !== address) {
      api.sendLinkCode(address).then(
        (sent) => {
          emailSubmit.disabled = false;
          codeSentTo = address;
          codeInput.hidden = false;
          codeInput.value = sent.devCode ?? '';
          setText(emailSubmit, t('Привязать'));
          say(t`Код отправлен на ${address}.`);
          codeInput.focus();
        },
        (error: unknown) => {
          emailSubmit.disabled = false;
          say(refusal(error));
        },
      );
      return;
    }
    api.linkEmail(address, codeInput.value.trim()).then(
      (next) => {
        emailSubmit.disabled = false;
        view = next;
        emailForm.hidden = true;
        say(t('Почта привязана. Теперь по ней можно войти в браузере.'));
        render();
      },
      (error: unknown) => {
        emailSubmit.disabled = false;
        say(refusal(error));
      },
    );
  });
  linkTelegram.addEventListener('click', () => {
    linkTelegram.disabled = true;
    api.telegramLink().then(
      (link) => {
        linkTelegram.disabled = false;
        options.onOpenLink(link);
        say(t('Откройте игру в Telegram по этой ссылке в течение 15 минут, и Telegram привяжется к этому аккаунту.'));
      },
      (error: unknown) => {
        linkTelegram.disabled = false;
        say(refusal(error));
      },
    );
  });
  notifications.addEventListener('click', () => {
    const key = view?.push;
    if (!key) return;
    notifications.disabled = true;
    (push === 'on' ? disablePush(api) : enablePush(api, key))
      .then(
        (state) => {
          push = state;
          say(state === 'on' ? t('Уведомления включены на этом устройстве.') : state === 'denied' ? t('Браузер запретил уведомления. Разрешите их в настройках сайта.') : '');
        },
        () => say(t('Не получилось. Попробуйте ещё раз.')),
      )
      .finally(() => {
        notifications.disabled = false;
        render();
      });
  });
  installButton.addEventListener('click', () => {
    void install().then(render);
  });
  onInstallChange(render);
  outEverywhere.addEventListener('click', () => {
    outEverywhere.disabled = true;
    api.logoutAll().then(
      (next) => {
        outEverywhere.disabled = false;
        view = next;
        say(t('Готово: на других устройствах нужно войти заново.'));
        render();
      },
      (error: unknown) => {
        outEverywhere.disabled = false;
        say(refusal(error));
      },
    );
  });
  logout.addEventListener('click', () => {
    const guestOnly = view !== null && view.logins.every((login) => login.kind === 'guest');
    // A guest with nothing else linked comes back only on this device: he is told before he goes.
    if (guestOnly && logout.dataset.sure !== '1') {
      logout.dataset.sure = '1';
      say(t('Это гостевой аккаунт: вернуться в него можно только с этого устройства, кнопкой «Играть как гость». Нажмите «Выйти» ещё раз, чтобы выйти.'));
      return;
    }
    api.logout();
    options.onLoggedOut();
  });

  return {
    root,
    refresh() {
      say('');
      delete logout.dataset.sure;
      const state = browser && pushSupported() ? pushState().catch((): PushState => 'unsupported') : Promise.resolve<PushState>('unsupported');
      Promise.all([api.account(), state]).then(
        ([next, pushNow]) => {
          view = next;
          push = pushNow;
          render();
        },
        (error: unknown) => say(refusal(error)),
      );
    },
  };
}

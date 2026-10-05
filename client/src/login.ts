import { getLang, t } from '../../shared/src/i18n.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';

/**
 * The way into the game outside Telegram (Р-090): play as a guest on this device, or log in by
 * e-mail with a code. Inside Telegram nobody sees it: Telegram itself tells who the player is.
 */

/** Why a login was refused, by the server's code. */
const REFUSALS: Record<string, string> = {
  bad_email: 'Это не похоже на адрес почты.',
  bad_code: 'Код не подходит. Проверьте цифры.',
  code_expired: 'Код устарел. Получите новый.',
  too_many_tries: 'Слишком много попыток. Получите новый код.',
  too_soon: 'Код уже отправлен. Новый можно получить через минуту.',
  email_locked: 'Слишком много кодов и попыток для этого адреса. Попробуйте завтра.',
  email_off: 'Вход по почте пока не работает. Играйте как гость.',
  mail_failed: 'Письмо не ушло. Попробуйте ещё раз чуть позже.',
  rate_limited: 'Слишком много попыток. Подождите минуту.',
  banned: 'Аккаунт заблокирован за нарушение правил.',
  network: 'Нет связи с сервером. Проверьте интернет.',
  map_full: 'Карта заполнена. Попробуйте позже.',
};

export const refusalText = (error: unknown): string => {
  const code = error instanceof ApiError ? error.code : '';
  return t(REFUSALS[code] ?? 'Не получилось. Попробуйте ещё раз.');
};

export interface LoginOptions {
  /** The loading screen: the form takes its place under the logo. */
  splash: HTMLElement;
  api: Api;
  onOpenLink: (url: string) => void;
}

/** Shows the way in and resolves once the player is in. */
export function showLogin(options: LoginOptions): Promise<void> {
  const { splash, api } = options;
  const splashText = splash.querySelector<HTMLElement>('#splash-text');
  if (splashText) splashText.hidden = true;

  const root = el('div', 'login');
  const lead = el('p', 'login-lead', t('Один замок в браузере и в Telegram.'));

  // Step one: the ways in.
  const choose = el('div', 'login-step');
  const guest = el('button', 'login-button login-primary');
  guest.append(icon('i-phone'), el('span', '', t('Играть как гость')));
  const email = el('button', 'login-button');
  email.append(icon('i-mail'), el('span', '', t('Войти по почте')));
  const guestNote = el('p', 'login-note', t('Гостевой замок живёт на этом устройстве. Привяжите почту в игре, чтобы не потерять его.'));
  const telegramNote = el('p', 'login-note', t('Уже играете в Telegram? Привяжите там почту (кнопка с вашим именем) и войдите здесь по ней.'));
  choose.append(guest, email, guestNote, telegramNote);

  // Step two: the address.
  const askEmail = el('form', 'login-step');
  const emailInput = el('input', 'text-input login-input');
  emailInput.type = 'email';
  emailInput.autocomplete = 'email';
  emailInput.inputMode = 'email';
  emailInput.placeholder = t('Адрес почты');
  emailInput.maxLength = 254;
  const sendCode = el('button', 'login-button login-primary', t('Получить код'));
  sendCode.type = 'submit';
  const back = el('button', 'login-button login-quiet', t('Назад'));
  askEmail.append(emailInput, sendCode, back);

  // Step three: the code.
  const askCode = el('form', 'login-step');
  const sentTo = el('p', 'login-note');
  const codeInput = el('input', 'text-input login-input login-code');
  codeInput.inputMode = 'numeric';
  codeInput.autocomplete = 'one-time-code';
  codeInput.maxLength = 6;
  codeInput.placeholder = '000000';
  const enter = el('button', 'login-button login-primary', t('Войти'));
  enter.type = 'submit';
  const again = el('button', 'login-button login-quiet', t('Другой адрес'));
  askCode.append(sentTo, codeInput, enter, again);

  const error = el('p', 'login-error');
  error.hidden = true;

  const legal = el('div', 'login-legal');
  const rules = el('button', 'login-link', t('Правила'));
  const privacy = el('button', 'login-link', t('Конфиденциальность'));
  legal.append(rules, privacy);
  const page = (name: string): string => `${location.origin}/client/legal/${name}.html${getLang() === 'ru' ? '' : '#en'}`;
  rules.addEventListener('click', () => options.onOpenLink(page('terms')));
  privacy.addEventListener('click', () => options.onOpenLink(page('privacy')));

  for (const button of [guest, email, back, again, rules, privacy]) button.type = 'button';
  root.append(lead, choose, askEmail, askCode, error, legal);
  splash.append(root);

  function step(shown: HTMLElement): void {
    for (const one of [choose, askEmail, askCode]) one.hidden = one !== shown;
    error.hidden = true;
  }
  function fail(reason: unknown): void {
    setText(error, refusalText(reason));
    error.hidden = false;
  }
  function busy(on: boolean): void {
    for (const button of [guest, email, sendCode, enter, back, again]) button.disabled = on;
  }
  step(choose);
  email.hidden = true;
  // E-mail is offered once the server says it can send letters.
  api
    .authMethods()
    .then((methods) => {
      email.hidden = !methods.email;
      telegramNote.hidden = !methods.email;
    })
    .catch(() => undefined);

  return new Promise<void>((done) => {
    const finish = (): void => {
      root.remove();
      if (splashText) splashText.hidden = false;
      done();
    };
    guest.addEventListener('click', () => {
      busy(true);
      api.loginGuest().then(finish, (reason: unknown) => {
        busy(false);
        fail(reason);
      });
    });
    email.addEventListener('click', () => {
      step(askEmail);
      emailInput.focus();
    });
    back.addEventListener('click', () => step(choose));
    again.addEventListener('click', () => {
      step(askEmail);
      emailInput.focus();
    });
    askEmail.addEventListener('submit', (event) => {
      event.preventDefault();
      const address = emailInput.value.trim();
      busy(true);
      api.sendLoginCode(address).then(
        (sent) => {
          busy(false);
          step(askCode);
          setText(sentTo, t`Код отправлен на ${address}. Он действует 10 минут.`);
          // Development: no mail is sent, the server gives the code back.
          codeInput.value = sent.devCode ?? '';
          codeInput.focus();
        },
        (reason: unknown) => {
          busy(false);
          // A code sent a minute ago still works: the player goes on to enter it.
          if (reason instanceof ApiError && reason.code === 'too_soon') {
            step(askCode);
            setText(sentTo, t`Код уже отправлен на ${address}. Он действует 10 минут.`);
            return;
          }
          fail(reason);
        },
      );
    });
    askCode.addEventListener('submit', (event) => {
      event.preventDefault();
      busy(true);
      api.loginEmail(emailInput.value.trim(), codeInput.value.trim()).then(finish, (reason: unknown) => {
        busy(false);
        fail(reason);
      });
    });
  });
}

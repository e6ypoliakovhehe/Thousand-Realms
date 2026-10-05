import { RESOURCE_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResourceBag } from '../../shared/src/balance/types.ts';
import { formatCompact } from '../../shared/src/format.ts';
import { castleLevel } from '../../shared/src/city.ts';
import { getLang, t } from '../../shared/src/i18n.ts';
import { inviterReward } from '../../shared/src/invites.ts';
import type { InvitesResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { GameStore } from './store.ts';

/**
 * Invitations: a round button on the city's quick column and the sheet it opens, with the
 * player's link, what a friend and the player get, the friends who came by it and the reward
 * to take. The rules are the server's (shared/src/invites.ts); the sheet shows them.
 */

export interface InvitesSheet {
  button: HTMLButtonElement;
  sheet: HTMLElement;
  close(): void;
}

/** The parts of Telegram's WebApp the sheet uses. Story and ready message need newer Telegram apps. */
interface TelegramShare {
  openTelegramLink?: (url: string) => void;
  isVersionAtLeast?: (version: string) => boolean;
  shareMessage?: (id: string, callback?: (sent: boolean) => void) => void;
  shareToStory?: (mediaUrl: string, params?: { text?: string; widget_link?: { url: string; name?: string } }) => void;
}

function telegram(): TelegramShare | null {
  return (globalThis as { Telegram?: { WebApp?: TelegramShare } }).Telegram?.WebApp ?? null;
}

/** Telegram can do this here: the method is there and the app is new enough for it. */
function can(webApp: TelegramShare | null, method: 'shareMessage' | 'shareToStory', version: string): webApp is TelegramShare {
  return typeof webApp?.[method] === 'function' && webApp.isVersionAtLeast?.(version) === true;
}

export function createInvites(options: { balance: Balance; api: Api; store: GameStore; onOpen: () => void }): InvitesSheet {
  const { balance, api, store } = options;
  const rules = balance.invites;
  const button = el('button', 'hud-round');
  button.type = 'button';
  button.setAttribute('aria-label', t('Пригласить друзей'));
  button.title = t('Пригласить друзей');
  button.append(icon('i-invite'));

  const sheet = el('div', 'hud-plate hud-sheet invite');
  sheet.hidden = true;
  const title = el('h3', 'shop-title', t('Пригласить друзей'));
  const terms = el(
    'p',
    'hud-sheet-text',
    t`Друг, пришедший по вашей ссылке, найдёт в замке подарок: ${rules.inviteeHours} ч добычи. Когда его замок дорастёт до ${rules.needCastle} уровня, вы получите: ${rewardWords(rules.inviterReward)}.`,
  );
  const link = el('p', 'invite-link hud-num');
  const actions = el('div', 'hud-sheet-row');
  const share = el('button', 'hud-sheet-button', t('Отправить'));
  share.type = 'button';
  const story = el('button', 'hud-sheet-button hud-sheet-quiet', t('В историю'));
  story.type = 'button';
  const copy = el('button', 'hud-sheet-button hud-sheet-quiet', t('Скопировать'));
  copy.type = 'button';
  actions.append(share, story, copy);
  const rewardRow = el('div', 'tasks-login');
  const rewardText = el('span', 'tasks-login-text');
  const claim = el('button', 'tasks-claim', t('Забрать'));
  claim.type = 'button';
  rewardRow.append(icon('i-gift'), rewardText, claim);
  const friendsTitle = el('h3', 'shop-title', t('Друзья'));
  const list = el('ul', 'rank-list');
  const by = el('p', 'hud-sheet-text rank-note');
  const message = el('p', 'hud-sheet-text shop-message');
  message.hidden = true;
  sheet.append(title, terms, link, actions, rewardRow, friendsTitle, list, by, message);

  let data: InvitesResponse | null = null;
  let loading = false;
  let busy = false;
  let sharing = false;

  function render(): void {
    list.textContent = '';
    if (!data) {
      setText(link, loading ? t('Загрузка…') : t('Не получилось. Попробуйте ещё раз.'));
      actions.hidden = true;
      rewardRow.hidden = true;
      friendsTitle.hidden = true;
      by.hidden = true;
      return;
    }
    setText(link, data.link ?? t('Ссылка появится, когда игра откроется в Telegram.'));
    actions.hidden = data.link === null;
    story.hidden = !can(telegram(), 'shareToStory', '7.8');
    share.disabled = sharing;
    rewardRow.hidden = data.ready === 0;
    setText(rewardText, t`Друзей отстроили замок: ${data.ready}. Награда — ${rewardWords(inviterReward(balance, data.ready))}.`);
    claim.disabled = busy;
    friendsTitle.hidden = false;
    for (const friend of data.friends) {
      const item = el('li', 'rank-row');
      const text = el('span', 'rank-text');
      const state = friend.rewarded
        ? t('награда получена')
        : friend.castle >= rules.needCastle
          ? t('награда ждёт')
          : t`замок ${friend.castle} из ${rules.needCastle}`;
      text.append(el('span', 'rank-name', friend.name), el('span', 'rank-detail', state));
      item.append(icon('i-invite'), text);
      list.append(item);
    }
    if (data.friends.length === 0) list.append(el('li', 'rank-empty', t('По вашей ссылке пока никто не пришёл.')));
    const left = Math.max(0, rules.maxRewarded - data.rewarded);
    by.hidden = false;
    setText(by, [data.invitedBy ? t`Вас пригласил игрок ${data.invitedBy}.` : '', t`Наград за друзей осталось: ${left} из ${rules.maxRewarded}.`].filter(Boolean).join(' '));
  }

  function load(): void {
    if (loading) return;
    loading = true;
    render();
    api
      .invites()
      .then((answer) => {
        data = answer;
      })
      .catch(() => {
        // The sheet says it did not work; opening it again tries again.
      })
      .finally(() => {
        loading = false;
        render();
      });
  }

  function say(text: string): void {
    setText(message, text);
    message.hidden = false;
  }

  function rewardWords(bag: ResourceBag): string {
    return RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
      .join(', ');
  }

  claim.addEventListener('click', () => {
    if (busy) return;
    busy = true;
    message.hidden = true;
    render();
    let reward: ResourceBag = {};
    store
      .run(async () => {
        const taken = await api.claimInvites();
        reward = taken.reward;
        return taken;
      })
      .then(() => say(t`Получено: ${rewardWords(reward) || t('ничего')}.`))
      .catch(() => say(t('Не получилось. Попробуйте ещё раз.')))
      .finally(() => {
        busy = false;
        load();
      });
  });

  /** The plain way: Telegram's "share a link" window, or a new tab outside Telegram. */
  function shareLink(link: string): void {
    const text = t('Играем вместе в Thousand Realms: замок, войско и альянсы на одной карте.');
    const url = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    const webApp = telegram();
    if (webApp?.openTelegramLink) webApp.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener');
  }

  /** The report counts who shares; a failure here changes nothing for the player. */
  function counted(how: 'story' | 'message'): void {
    api.markShared(how).catch(() => {});
  }

  share.addEventListener('click', () => {
    const link = data?.link;
    if (!link || sharing) return;
    const webApp = telegram();
    // A ready message with the picture and a «Играть» button, where Telegram and the server can make one.
    if (!data?.message || !can(webApp, 'shareMessage', '8.0')) {
      shareLink(link);
      return;
    }
    sharing = true;
    render();
    api
      .inviteMessage()
      .then(({ id }) => webApp.shareMessage!(id, (sent) => (sent ? counted('message') : undefined)))
      .catch(() => shareLink(link))
      .finally(() => {
        sharing = false;
        render();
      });
  });

  story.addEventListener('click', () => {
    const link = data?.link;
    const webApp = telegram();
    if (!link || !can(webApp, 'shareToStory', '7.8')) return;
    const media = new URL(`/client/share/story-${getLang()}.jpg`, location.href).href;
    const castle = castleLevel(store.view().city);
    // Only Premium users get the link as a button on the story; everyone gets it in the text.
    webApp.shareToStory!(media, {
      text: t`Мой замок в Thousand Realms уже ${castle} уровня. Играем вместе: ${link}`,
      widget_link: { url: link, name: t('Играть') },
    });
    counted('story');
  });

  copy.addEventListener('click', () => {
    if (!data?.link) return;
    navigator.clipboard
      ?.writeText(data.link)
      .then(() => say(t('Ссылка скопирована.')))
      .catch(() => say(t('Не получилось скопировать. Нажмите на ссылку и скопируйте её сами.')));
  });

  button.addEventListener('click', () => {
    if (sheet.hidden) {
      options.onOpen();
      sheet.hidden = false;
      message.hidden = true;
      load();
    } else {
      sheet.hidden = true;
    }
  });

  return {
    button,
    sheet,
    close() {
      sheet.hidden = true;
    },
  };
}

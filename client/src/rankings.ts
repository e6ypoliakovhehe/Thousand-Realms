import { formatDuration, formatHud } from '../../shared/src/format.ts';
import { t } from '../../shared/src/i18n.ts';
import type { RankingsResponse } from '../../shared/src/protocol.ts';
import type { Api } from './api.ts';
import { el, setText } from './dom.ts';
import { avatarEl } from './avatars.ts';
import { icon } from './icons.ts';

/**
 * The rankings: a round button on the city's quick column and the sheet it opens, with the
 * strongest players and alliances of the world and the player's own place. The server counts the
 * lists every few minutes; the sheet asks for them each time it opens.
 */

export interface RankingsSheet {
  button: HTMLButtonElement;
  sheet: HTMLElement;
  close(): void;
}

type Tab = 'players' | 'alliances';

export function createRankings(options: { api: Api; onOpen: () => void }): RankingsSheet {
  const { api } = options;
  const button = el('button', 'hud-round');
  button.type = 'button';
  button.setAttribute('aria-label', t('Рейтинг'));
  button.title = t('Рейтинг');
  button.append(icon('i-crown'));

  const sheet = el('div', 'hud-plate hud-sheet rank');
  sheet.hidden = true;
  const tabs = el('div', 'hud-sheet-row');
  const playersTab = el('button', 'hud-sheet-button rank-tab', t('Игроки'));
  const alliancesTab = el('button', 'hud-sheet-button rank-tab', t('Альянсы'));
  playersTab.type = 'button';
  alliancesTab.type = 'button';
  tabs.append(playersTab, alliancesTab);
  const mine = el('p', 'hud-sheet-text rank-mine');
  const list = el('ol', 'rank-list');
  const note = el('p', 'hud-sheet-text rank-note');
  sheet.append(tabs, mine, list, note);

  let tab: Tab = 'players';
  let data: RankingsResponse | null = null;
  let loading = false;

  function render(): void {
    playersTab.classList.toggle('rank-tab-on', tab === 'players');
    alliancesTab.classList.toggle('rank-tab-on', tab === 'alliances');
    list.textContent = '';
    if (!data) {
      setText(mine, loading ? t('Загрузка…') : t('Не получилось. Попробуйте ещё раз.'));
      note.hidden = true;
      return;
    }
    note.hidden = false;
    setText(note, t`Могущество — постройки, наука, войско дома и в походах, герои и VIP. Подсчёт ${formatDuration(Math.max(0, api.now() - data.at))} назад, раз в 5 минут.`);
    if (tab === 'players') {
      setText(mine, data.me ? t`Ваше место: ${data.me.rank}, могущество ${formatHud(data.me.power)}` : t('Ваше место появится при следующем подсчёте.'));
      for (const row of data.players) {
        const item = line(row.rank, `${row.tag ? `[${row.tag}] ` : ''}${row.name}`, t`замок ${row.castle}`, row.power, data.me?.rank === row.rank);
        item.children[1]!.before(avatarEl(row.avatar, row.name));
        list.append(item);
      }
    } else {
      setText(mine, data.myAlliance ? t`Место вашего альянса: ${data.myAlliance.rank}, могущество ${formatHud(data.myAlliance.power)}` : t('Вы не в альянсе.'));
      for (const row of data.alliances) {
        list.append(line(row.rank, `[${row.tag}] ${row.name}`, t`игроков: ${row.members}`, row.power, data.myAlliance?.rank === row.rank));
      }
      if (data.alliances.length === 0) list.append(el('li', 'rank-empty', t('Альянсов пока нет.')));
    }
  }

  function line(rank: number, name: string, detail: string, power: number, own: boolean): HTMLElement {
    const item = el('li', own ? 'rank-row rank-own' : 'rank-row');
    const place = el('b', 'rank-place hud-num', String(rank));
    const text = el('span', 'rank-text');
    text.append(el('span', 'rank-name', name), el('span', 'rank-detail', detail));
    const value = el('span', 'rank-power hud-num');
    value.append(icon('i-power'), formatHud(power));
    item.append(place, text, value);
    return item;
  }

  function load(): void {
    if (loading) return;
    loading = true;
    render();
    api
      .rankings()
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

  button.addEventListener('click', () => {
    if (sheet.hidden) {
      options.onOpen();
      sheet.hidden = false;
      load();
    } else {
      sheet.hidden = true;
    }
  });
  playersTab.addEventListener('click', () => {
    tab = 'players';
    render();
  });
  alliancesTab.addEventListener('click', () => {
    tab = 'alliances';
    render();
  });

  return {
    button,
    sheet,
    close() {
      sheet.hidden = true;
    },
  };
}

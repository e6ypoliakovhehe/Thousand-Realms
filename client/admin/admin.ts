import type { Dashboard, DashboardDay } from '../../server/src/stats.ts';
import type { OwnerGiftView } from '../../server/src/gifts.ts';

/**
 * The owner's panel (Р-116): retention, money and what players do, in one page. The key comes in
 * the link after # (`npm run admin -- panel`, or /admin to the bot) and stays in this browser;
 * every request carries it in a header. The page is for the owner only and is in Russian.
 */

const KEY_STORE = 'thegame.adminKey';
const DAYS_STORE = 'thegame.adminDays';
const PERIODS = [7, 30, 90];
const RETENTION = [1, 3, 7, 14, 30];
const DAY_MS = 86_400_000;

/** What the journal of actions calls a request, in words. */
const ACTIONS: Record<string, string> = {
  'city/upgrade': 'стройка и улучшение',
  'city/demolish': 'снос постройки',
  'market/trade': 'обмен на рынке',
  'secret-shop/buy': 'покупка в секретной лавке',
  'secret-shop/refresh': 'новый товар в секретной лавке',
  'research/start': 'исследование',
  'troops/train': 'обучение войск',
  'hospital/heal': 'лечение',
  'march/gather': 'обоз на точку',
  'march/forage': 'сбор войском',
  'march/hunt': 'охота',
  'march/attack': 'нападение',
  'march/scout': 'разведка замка',
  'march/explore': 'разведка местности',
  'march/reinforce': 'подкрепление',
  'march/recall': 'отзыв марша',
  'rally/call': 'созыв сбора',
  'rally/join': 'вступление в сбор',
  'guest/dismiss': 'отпустить подкрепление',
  'heroes/hire': 'найм героя',
  'heroes/forge': 'снаряжение героя',
  'shop/speedup': 'ускорение за кристаллы',
  'shop/shield': 'щит за кристаллы',
  'shop/invoice': 'счёт на кристаллы',
  'items/speedup': 'ускорение предметом',
  'items/open': 'открыть пак',
  'daily/chest': 'сундук дня',
  'daily/login': 'награда за вход',
  'feat/claim': 'награда подвига',
  'quest/claim': 'награда задания',
  'gifts/claim': 'подарок из почты',
  'event/goal': 'цель мероприятия',
  'invites/message': 'приглашение сообщением',
  'invites/shared': 'история с приглашением',
  'invites/claim': 'награда за друзей',
  'world/chat': 'сообщение в чат мира',
  'alliance/chat': 'сообщение в чат альянса',
  'dm/open': 'начать личный разговор',
  'dm/say': 'личное сообщение',
  'alliance/create': 'создание альянса',
  'alliance/join': 'вступление в альянс',
  'alliance/help/all': 'помощь союзникам',
  'alliance/flag': 'знамя альянса',
  'auth/telegram': 'вход через Telegram',
  'auth/guest': 'вход гостем',
  'auth/email/login': 'вход по почте',
  feedback: 'сообщение о баге',
  lang: 'смена языка',
};

const CRYSTALS: Record<string, string> = {
  stars: 'куплено за Stars',
  stars_refund: 'забрано при возврате',
  speedup: 'ускорения',
  shield: 'щиты',
  admin: 'от владельца',
  item: 'из предметов',
  gift: 'подарки в почте',
};

const numberFormat = new Intl.NumberFormat('ru-RU');
const n = (value: number): string => numberFormat.format(Math.round(value));
const dec = (value: number | null, digits = 1): string => (value === null ? '—' : value.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 }));
const pct = (share: number | null): string => (share === null ? '—' : `${(share * 100).toLocaleString('ru-RU', { maximumFractionDigits: share < 0.1 ? 1 : 0 })} %`);
const date = (day: number): string => {
  const d = new Date(day * DAY_MS);
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

function span(ms: number | null): string {
  if (ms === null) return '—';
  const min = ms / 60_000;
  if (min < 60) return `${Math.round(min)} мин`;
  if (min < 48 * 60) return `${dec(min / 60)} ч`;
  return `${dec(min / 1440)} дн`;
}

function ago(ms: number | null, now: number): string {
  if (ms === null) return '—';
  const days = Math.floor((now - ms) / DAY_MS);
  return days <= 0 ? 'сегодня' : `${days} дн назад`;
}

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The key then lives until the page is closed.
  }
}

/** The key from the link's #key=…, taken off the address at once so it is not left in the history. */
function keyFromLink(): string | null {
  const match = /(?:^#|&)key=([^&]+)/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

let key = keyFromLink() ?? readStore(KEY_STORE);
let days = Number(readStore(DAYS_STORE)) || 30;
if (!PERIODS.includes(days)) days = 30;
let loading = false;

function tile(label: string, value: string, note = '', cls = ''): string {
  return `<div class="tile"><div class="label">${label}</div><div class="value ${cls}">${value}</div>${note ? `<div class="note">${note}</div>` : ''}</div>`;
}

/** A column chart: one bar per day; `part` draws a second value inside the first. Tapping a bar names it below. */
function bars(id: string, daily: DashboardDay[], value: (d: DashboardDay) => number, describe: (d: DashboardDay) => string, part?: (d: DashboardDay) => number, cls = ''): string {
  const max = Math.max(1, ...daily.map(value));
  const cols = daily
    .map((d, i) => {
      const v = value(d);
      const inner = part ? `<div class="fill part" style="height:${(part(d) / max) * 100}%"></div>` : '';
      return `<div class="col" data-chart="${id}" data-i="${i}"><div class="fill" style="height:${(v / max) * 100}%"></div>${inner}</div>`;
    })
    .join('');
  const last = daily[daily.length - 1];
  const first = daily[0];
  captions.set(id, daily.map(describe));
  return `<div class="chart"><div class="bars ${cls}">${cols}</div><div class="axis"><span>${first ? date(first.day) : ''}</span><span>макс. ${n(max)}</span><span>${last ? date(last.day) : ''}</span></div><div class="caption" id="cap-${id}">${last ? describe(last) : ''}</div></div>`;
}

const captions = new Map<string, string[]>();

/** A list of lines with a bar each: label, number on the right, bar by share of the biggest. */
function rows(items: { label: string; right: string; share: number; gone?: number; cls?: string }[]): string {
  if (items.length === 0) return '<p class="empty">Пока пусто.</p>';
  return `<div class="rows">${items
    .map(
      (item) =>
        `<div class="row"><div class="line"><span>${item.label}</span><span>${item.right}</span></div><div class="track"><b class="${item.cls ?? ''}" style="width:${Math.max(0, item.share - (item.gone ?? 0)) * 100}%"></b>${
          item.gone ? `<b class="gone" style="width:${item.gone * 100}%"></b>` : ''
        }</div></div>`,
    )
    .join('')}</div>`;
}

/** A cell coloured by how many came back: the brighter, the more. */
function heat(share: number | null | undefined): string {
  if (share === null || share === undefined) return '<td class="dim">—</td>';
  const alpha = 0.08 + Math.min(1, share * 2) * 0.5;
  return `<td class="heat" style="background:rgba(123,211,137,${alpha.toFixed(2)})">${pct(share)}</td>`;
}

function render(data: Dashboard): void {
  const s = data.summary;
  const now = data.generatedAt;
  const usd = (stars: number): string => `≈ $${dec(stars * data.starUsd, 0)}`;
  captions.clear();

  const summary = `<section class="card wide">
    <h2>Сводка за ${data.days} дн</h2>
    <p class="dim">Дни — по UTC. Активный игрок — заходил в игру хотя бы раз за день.</p>
    <div class="tiles">
      ${tile('Игроков всего', n(s.players), `новых за период: ${n(s.newcomers)}`)}
      ${tile('Сегодня в игре', n(s.dauToday), `вчера: ${n(s.dauYesterday)}`)}
      ${tile('За 7 / 30 дней', `${n(s.wau)} / ${n(s.mau)}`, 'разных игроков')}
      ${tile('Липкость', pct(s.stickiness), 'средний день недели / месяц')}
      ${tile('Время в игре', s.minutesPerActive === null ? '—' : `${dec(s.minutesPerActive, 0)} мин`, 'в день на активного')}
      ${tile('Заходов', dec(s.sittingsPerActive), 'в день на активного')}
      ${tile('Выручка', `${n(s.revenue)} ★`, `${usd(s.revenue)}${s.refunded ? ` · возвращено ${n(s.refunded)} ★` : ''}`, 'star')}
      ${tile('Платили', n(s.payers), `впервые: ${n(s.newPayers)} · ${pct(s.payerShare)} активных`)}
      ${tile('ARPDAU', s.arpdau === null ? '—' : `${dec(s.arpdau, 2)} ★`, 'выручка на игрока в день', 'star')}
      ${tile('ARPPU', s.arppu === null ? '—' : `${dec(s.arppu, 0)} ★`, 'выручка на платившего', 'star')}
      ${tile('За всё время', `${n(s.lifetimeRevenue)} ★`, `${n(s.lifetimePayers)} платили · ${pct(s.lifetimeConversion)} игроков`, 'star')}
      ${tile('Вернулись назавтра', pct(data.retention.overall[1] ?? null), `на 7-й день: ${pct(data.retention.overall[7] ?? null)}`)}
    </div>
  </section>`;

  const daily = `<section class="card wide">
    <h2>По дням</h2>
    <h3>Игроки в игре и новые</h3>
    ${bars('active', data.daily, (d) => d.active, (d) => `${date(d.day)}: в игре ${n(d.active)}, новых ${n(d.newcomers)}`, (d) => d.newcomers)}
    <div class="legend"><span><i style="background:var(--bar)"></i>в игре</span><span><i style="background:var(--free)"></i>новые</span></div>
    <h3>Минут в игре на активного</h3>
    ${bars('minutes', data.daily, (d) => d.minutes ?? 0, (d) => `${date(d.day)}: ${d.minutes === null ? 'не считалось' : `${dec(d.minutes, 0)} мин`}`)}
    <h3>Выручка, ★</h3>
    ${bars('stars', data.daily, (d) => d.stars, (d) => `${date(d.day)}: ${n(d.stars)} ★ ${usd(d.stars)}, платили ${n(d.payers)}`, undefined, 'star')}
  </section>`;

  const cohorts = data.retention.cohorts.slice().reverse();
  const retention = `<section class="card wide">
    <h2>Удержание</h2>
    <p class="dim">Доля пришедших в этот день, кто зашёл снова на 1-й, 3-й, 7-й… день. Пустые клетки — день ещё не прошёл.</p>
    <div class="scroll"><table>
      <thead><tr><th>Пришли</th><th>Игроков</th>${RETENTION.map((k) => `<th>Д${k}</th>`).join('')}</tr></thead>
      <tbody>
        <tr><td><b>Все</b></td><td>${n(cohorts.reduce((sum, c) => sum + c.players, 0))}</td>${RETENTION.map((k) => heat(data.retention.overall[k])).join('')}</tr>
        <tr><td>Платившие</td><td></td>${RETENTION.map((k) => heat(data.payerRetention.payers[k])).join('')}</tr>
        <tr><td>Не платившие</td><td></td>${RETENTION.map((k) => heat(data.payerRetention.others[k])).join('')}</tr>
        ${cohorts.map((c) => `<tr><td>${date(c.day)}</td><td>${n(c.players)}</td>${RETENTION.map((k) => heat(c.retention[k])).join('')}</tr>`).join('')}
      </tbody>
    </table></div>
    ${cohorts.length === 0 ? '<p class="empty">За период никто не пришёл.</p>' : ''}
  </section>`;

  const maxLevel = Math.max(1, ...data.churn.map((c) => c.players));
  const churn = `<section class="card">
    <h2>Где уходят</h2>
    <p class="dim">Замки по уровню. Красным — хозяин не заходил ${7} дней и больше.</p>
    ${rows(
      data.churn.map((c) => ({
        label: `Замок ${c.level}`,
        right: `${n(c.players)} · ушли ${n(c.gone)} (${pct(c.players ? c.gone / c.players : null)})`,
        share: c.players / maxLevel,
        gone: c.gone / maxLevel,
      })),
    )}
  </section>`;

  const funnel = `<section class="card">
    <h2>Первые шаги</h2>
    <p class="dim">Из пришедших за период: сколько дошли и за какое время от прихода (медиана).</p>
    ${rows(
      data.funnel.map((step) => ({
        label: step.label,
        right: `${n(step.players)} · ${pct(step.share)} · ${span(step.medianMs)}`,
        share: step.share,
        cls: step.key === 'pay' ? 'star' : '',
      })),
    )}
  </section>`;

  const m = data.money;
  const packMax = Math.max(1, ...m.packs.map((p) => p.count));
  const firstMax = Math.max(1, ...m.firstPay.buckets.map((b) => b.players));
  const crystalMax = Math.max(1, ...m.crystals.map((c) => Math.max(c.gained, c.spent)));
  const money = `<section class="card wide">
    <h2>Деньги</h2>
    <div class="tiles">
      ${tile('Счетов выставлено', n(m.orders.asked), `оплачено ${n(m.orders.paid)} · ${pct(m.orders.asked ? m.orders.paid / m.orders.asked : null)}`)}
      ${tile('Повторные покупки', pct(m.repeat.payers ? m.repeat.repeaters / m.repeat.payers : null), `${n(m.repeat.repeaters)} из ${n(m.repeat.payers)} · ${dec(m.repeat.perPayer)} покупки на платившего`)}
      ${tile('До первой покупки', span(m.firstPay.medianMs), 'медиана от прихода')}
      ${m.ltv.map((l) => tile(`LTV ${l.days} дн`, l.stars === null ? '—' : `${dec(l.stars, 2)} ★`, `на игрока, из ${n(l.players)}`, 'star')).join('')}
    </div>
    <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
      <div><h3>Наборы за период</h3>${rows(m.packs.map((p) => ({ label: `${n(p.stars)} ★`, right: `${n(p.count)} покупок`, share: p.count / packMax, cls: 'star' })))}</div>
      <div><h3>Когда платят впервые</h3>${rows(m.firstPay.buckets.map((b) => ({ label: b.label, right: n(b.players), share: b.players / firstMax, cls: 'star' })))}</div>
      <div><h3>Кристаллы за период: пришло / ушло</h3>${rows(
        m.crystals.map((c) => ({
          label: CRYSTALS[c.reason] ?? c.reason,
          right: `<span class="crystal">+${n(c.gained)} / −${n(c.spent)}</span> · ${n(c.players)} игр.`,
          share: Math.max(c.gained, c.spent) / crystalMax,
        })),
      )}</div>
    </div>
    <h3>Больше всех заплатили (за всё время)</h3>
    ${
      m.top.length === 0
        ? '<p class="empty">Покупок пока нет.</p>'
        : `<div class="scroll"><table><thead><tr><th>Игрок</th><th>№</th><th>★</th><th>Покупок</th><th>Замок</th><th>Был</th></tr></thead><tbody>${m.top
            .map((p) => `<tr><td>${esc(p.name)}</td><td>${p.playerId}</td><td class="star">${n(p.stars)}</td><td>${n(p.purchases)}</td><td>${p.level ?? '—'}</td><td>${ago(p.lastSeenAt, now)}</td></tr>`)
            .join('')}</tbody></table></div>`
    }
  </section>`;

  const sources = `<section class="card">
    <h2>Откуда пришли</h2>
    <p class="dim">Метка <code>src_…</code> в ссылке на игру. Из пришедших за период.</p>
    ${
      data.sources.length === 0
        ? '<p class="empty">Пока никого.</p>'
        : `<div class="scroll"><table><thead><tr><th>Источник</th><th>Игроков</th><th>Замок 3</th><th>Д1</th><th>Д7</th><th>Платили</th><th>★</th></tr></thead><tbody>${data.sources
            .map(
              (r) =>
                `<tr><td>${esc(r.source)}</td><td>${n(r.players)}</td><td>${n(r.castle3)}</td><td>${pct(r.d1)}</td><td>${pct(r.d7)}</td><td>${n(r.payers)}</td><td class="star">${n(r.stars)}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
    }
  </section>`;

  const actionMax = Math.max(1, ...data.actions.map((a) => a.count));
  const actions = `<section class="card">
    <h2>Что делают игроки</h2>
    <p class="dim">Удачные действия за период (журнал хранит 30 дней): сколько раз и сколько игроков.</p>
    ${rows(data.actions.slice(0, 30).map((a) => ({ label: ACTIONS[a.action] ?? esc(a.action), right: `${n(a.count)} · ${n(a.players)} игр.`, share: a.count / actionMax })))}
  </section>`;

  $('main').innerHTML = summary + daily + retention + churn + funnel + money + sources + actions;
  $('main').hidden = false;
  const at = new Date(now);
  $('updated').textContent = `Обновлено ${at.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
}

function showLogin(message: string | null): void {
  $('main').hidden = true;
  $('gifts-main').hidden = true;
  $('controls').hidden = true;
  $('login').hidden = false;
  $('login-error').hidden = message === null;
  $('login-error').textContent = message ?? '';
}

function drawPeriods(): void {
  $('period').innerHTML = PERIODS.map((p) => `<button type="button" role="tab" data-days="${p}" aria-selected="${p === days}">${p} дн</button>`).join('');
}

async function load(): Promise<void> {
  if (!key) return showLogin(null);
  if (loading) return;
  loading = true;
  $('refresh').classList.add('busy');
  $('error').hidden = true;
  try {
    const res = await fetch(`/api/admin/stats?days=${days}`, { headers: { 'x-admin-key': key }, cache: 'no-store' });
    if (res.status === 401) {
      key = null;
      writeStore(KEY_STORE, null);
      return showLogin('Ключ не подошёл. Возьмите свежую ссылку: npm run admin -- panel');
    }
    if (res.status === 404) return showLogin('Панель на этом сервере выключена.');
    if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
    const data = (await res.json()) as Dashboard;
    writeStore(KEY_STORE, key);
    $('login').hidden = true;
    $('controls').hidden = false;
    drawPeriods();
    render(data);
    void loadGifts();
  } catch (error) {
    $('error').hidden = false;
    $('error').textContent = `Не удалось загрузить: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    loading = false;
    $('refresh').classList.remove('busy');
  }
}

// ---- Gifts in the mail (Р-144)

function moment(ms: number): string {
  return new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function drawGifts(gifts: OwnerGiftView[]): void {
  const now = Date.now();
  $('gift-list').innerHTML =
    gifts.length === 0
      ? '<p class="empty">Подарков ещё не рассылали.</p>'
      : `<div class="scroll"><table><thead><tr><th>№</th><th>Когда</th><th>Кому</th><th>Письмо</th><th>Забрали</th><th>Срок</th><th></th></tr></thead><tbody>${gifts
          .map((g) => {
            const open = g.expiresAt === null || g.expiresAt > now;
            const term = g.expiresAt === null ? 'без срока' : open ? `до ${moment(g.expiresAt)}` : 'закрыт';
            return `<tr><td>${g.id}</td><td>${moment(g.at)}</td><td>${g.audience === 'all' ? 'всем' : 'списку'}</td><td>${esc(g.title)}<div class="dim">${esc(g.gift)}</div></td><td>${n(g.claimed)} из ${n(g.letters)}</td><td>${term}</td><td>${
              open ? `<button class="btn" type="button" data-close="${g.id}">Закрыть</button>` : ''
            }</td></tr>`;
          })
          .join('')}</tbody></table></div>`;
}

/** The second key, for sendings: typed into the form, kept only while the page is open, never stored. */
let writeKey = '';

async function giftRequest(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(path, {
    ...init,
    headers: { 'x-admin-key': key ?? '', 'x-admin-write-key': writeKey, 'content-type': 'application/json' },
    cache: 'no-store',
  });
}

/** What a refusal of a sending means, in the owner's words. */
function giftRefusal(status: number, data: { message?: string; error?: string }): string {
  if (status === 401 && data.error === 'write_key') return 'Ключ на запись не подошёл: его печатает npm run admin -- panel на сервере.';
  return data.message ?? `Сервер ответил ${status}`;
}

async function loadGifts(): Promise<void> {
  try {
    const res = await giftRequest('/api/admin/gifts');
    if (!res.ok) return;
    const data = (await res.json()) as { gifts: OwnerGiftView[]; ids: string[] };
    $('gift-ids').textContent = data.ids.join(' · ');
    drawGifts(data.gifts);
    $('gifts-main').hidden = false;
  } catch {
    // The panel without its gifts is still the panel.
  }
}

$('gift-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const { writeKey: typedKey, ...body } = Object.fromEntries(new FormData(form).entries());
  writeKey = String(typedKey ?? '').trim();
  const result = $('gift-result');
  if (String(body.to).trim() === 'all' && !confirm(`Отправить «${String(body.title)}» всем игрокам?`)) return;
  const button = form.querySelector('button')!;
  button.disabled = true;
  result.className = 'dim';
  result.textContent = 'Отправляю…';
  void giftRequest('/api/admin/gifts', { method: 'POST', body: JSON.stringify(body) })
    .then(async (res) => {
      const data = (await res.json()) as { id?: number; players?: number; missing?: number[]; message?: string; error?: string };
      if (!res.ok) {
        result.className = 'alert';
        result.textContent = giftRefusal(res.status, data);
        return;
      }
      result.className = 'ok';
      result.textContent = `Подарок №${data.id} в почте у ${n(data.players ?? 0)} игроков.${data.missing?.length ? ` Таких игроков нет: ${data.missing.join(', ')}.` : ''}`;
      form.reset();
      // The key stays for the next sending while the page is open.
      form.querySelector<HTMLInputElement>('[name=writeKey]')!.value = writeKey;
      await loadGifts();
    })
    .catch((error: unknown) => {
      result.className = 'alert';
      result.textContent = `Не удалось: ${error instanceof Error ? error.message : String(error)}`;
    })
    .finally(() => {
      button.disabled = false;
    });
});

$('gift-list').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-close]');
  if (!button) return;
  const id = Number(button.dataset.close);
  if (!confirm(`Закрыть подарок №${id}? Кто не забрал, уже не заберёт.`)) return;
  if (!writeKey) writeKey = (prompt('Ключ на запись (печатает npm run admin -- panel на сервере):') ?? '').trim();
  const result = $('gift-result');
  void giftRequest('/api/admin/gifts/close', { method: 'POST', body: JSON.stringify({ id }) }).then(async (res) => {
    if (!res.ok) {
      result.className = 'alert';
      result.textContent = giftRefusal(res.status, (await res.json().catch(() => ({}))) as { message?: string; error?: string });
      return;
    }
    await loadGifts();
  });
});

$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  const typed = $<HTMLInputElement>('key').value.trim();
  if (!typed) return;
  key = typed;
  void load();
});
$('refresh').addEventListener('click', () => void load());
$('period').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-days]');
  if (!button) return;
  days = Number(button.dataset.days);
  writeStore(DAYS_STORE, String(days));
  void load();
});
// A tapped or pointed bar is named under its chart.
const nameBar = (event: Event): void => {
  const col = (event.target as HTMLElement).closest<HTMLElement>('[data-chart]');
  if (!col) return;
  const id = col.dataset.chart!;
  const text = captions.get(id)?.[Number(col.dataset.i)];
  if (text === undefined) return;
  for (const other of document.querySelectorAll(`[data-chart="${id}"].on`)) other.classList.remove('on');
  col.classList.add('on');
  $(`cap-${id}`).textContent = text;
};
$('main').addEventListener('click', nameBar);
$('main').addEventListener('pointerover', nameBar);

void load();

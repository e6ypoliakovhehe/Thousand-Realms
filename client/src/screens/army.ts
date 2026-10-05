import { GEAR_SLOTS, HERO_IDS, RESOURCE_IDS, TRAINING_BUILDINGS, TROOP_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId, TrainingBuilding, TroopBag, TroopId, TroopType } from '../../../shared/src/balance/types.ts';
import { advance, buildingLevel } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { counted, formatAmount, formatCompact, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { heroCard, heroUnlocked, nextGear } from '../../../shared/src/heroes.ts';
import { checkHeal, hospitalCapacity, hospitalOccupied } from '../../../shared/src/hospital.ts';
import { monsterOf } from '../../../shared/src/hunt.ts';
import { loadedAt } from '../../../shared/src/march.ts';
import { RESOURCE_NODE_NAMES, STRONGHOLD_NAMES } from '../../../shared/src/map/tiles.ts';
import type { ResourceNodeType } from '../../../shared/src/map/tiles.ts';
import { staminaAt, staminaWaitMs } from '../../../shared/src/stamina.ts';
import type { MarchView, Report, StoredReport } from '../../../shared/src/protocol.ts';
import { affordableBatch, armyPower, armySize, checkTrain, maxBatch, trainCost, trainTimeSec, troopCount } from '../../../shared/src/troops.ts';
import type { TrainCheck } from '../../../shared/src/troops.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import type { GameStore } from '../store.ts';
import { SKILL_NAMES, TYPE_DATIVE, heroLine, heroNames, skillText } from '../heroText.ts';
import { t } from '../../../shared/src/i18n.ts';
import { isAreaExplorer, isExplorer } from '../../../shared/src/siege.ts';
import { areaSquare } from '../../../shared/src/map/route.ts';

/**
 * The army screen: soldiers in the castle, armies on the march, training in the three
 * military buildings, and battle reports. Like the other screens it advances the city
 * locally with the shared rules and sends every action to the server.
 */

export interface ArmyScreenOptions {
  root: HTMLElement;
  balance: Balance;
  api: Api;
  store: GameStore;
  /** Switches to the city tab: military buildings are built there. */
  onOpenCity: () => void;
  /** Switches to the map tab: armies are sent from there. */
  onOpenMap: () => void;
}

export interface ArmyScreen {
  show(): void;
  hide(): void;
  /** Brings a part of the tab into view: the training of a building, the hospital, the heroes. */
  focus(part: TrainingBuilding | 'hospital' | 'heroes'): void;
}

const TYPE_NAMES: Record<TroopType, string> = { infantry: 'пехота', archers: 'лучники', cavalry: 'кавалерия' };
const TYPE_TARGETS: Record<TroopType, string> = { infantry: 'пехоты', archers: 'лучников', cavalry: 'кавалерии' };

const ERROR_TEXT: Record<string, string> = {
  no_building: 'Сначала постройте здание',
  building_level: 'Нужен уровень здания выше',
  research: 'Сначала изучите этот ранг в академии',
  queue_busy: 'Здесь уже идёт обучение',
  no_wounded: 'Лечить некого',
  bad_count: 'Выберите, сколько воинов обучить',
  batch_size: 'Столько воинов за раз здание не обучит',
  resources: 'Не хватает ресурсов',
  no_such_march: 'Этот поход уже завершён',
  already_returning: 'Уже возвращается',
  no_such_guest: 'Этого подкрепления в замке уже нет',
  network: 'Нет связи с сервером',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
  hero_hired: 'Этот герой уже нанят',
  hall_level: 'Нужен зал героев выше',
  gear_max: 'Это снаряжение уже высшего уровня',
  hero_locked: 'Этого героя ещё нет в замке',
};

/** What a piece of gear raises. */
const GEAR_STAT: Record<string, string> = { weapon: 'атаки', armor: 'защиты' };

const KNOWN_REPORTS: readonly string[] = ['hunt', 'attack', 'defense', 'scout', 'scouted', 'reinforce', 'plague', 'boss', 'fort'];
const SOLDIERS = ['воин', 'воина', 'воинов'] as const;
const ROUNDS = ['раунд', 'раунда', 'раундов'] as const;
const PLAYERS = ['игрок', 'игрока', 'игроков'] as const;
/** Reports shown before the player asks for the whole list. */
const REPORTS_FOLDED = 3;

const REPORTS_RETRY_MS = 5000;

/** How many soldiers the − and + buttons change the batch by. */
const STEP = 5;

interface TroopRow {
  row: HTMLElement;
  cost: HTMLElement;
  count: HTMLElement;
  minus: HTMLButtonElement;
  plus: HTMLButtonElement;
  max: HTMLButtonElement;
  button: HTMLButtonElement;
  note: HTMLElement;
}

interface BuildingRefs {
  head: HTMLElement;
  queueCard: HTMLElement;
  queueText: HTMLElement;
  queueFill: HTMLElement;
  hint: HTMLElement;
  rows: Map<TroopId, TroopRow>;
}

function bagText(balance: Balance, bag: Partial<Record<ResourceId, number>>): string {
  return RESOURCE_IDS.filter((id) => (bag[id] ?? 0) > 0)
    .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(bag[id] ?? 0)}`)
    .join(', ');
}

function troopsText(balance: Balance, bag: TroopBag): string {
  return TROOP_IDS.filter((id) => troopCount(bag, id) > 0)
    .map((id) => `${balance.troops[id].name} ${formatCompact(troopCount(bag, id))}`)
    .join(', ');
}

export function createArmyScreen(options: ArmyScreenOptions): ArmyScreen {
  const { root, balance, api, store } = options;
  let city: CityState = store.view().city;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let visible = false;
  /** The batch size the player picked for each troop. Absent = "as many as possible". */
  const picked = new Map<TroopId, number>();

  root.textContent = '';
  root.classList.add('screen-column');
  const scroll = el('main', 'city-scroll');
  const title = el('div', 'city-title');

  const garrison = el('section', 'caravans');
  const garrisonHead = el('div', 'caravans-head');
  const garrisonText = el('div', 'caravans-line');
  const staminaText = el('div', 'caravans-line');
  const mapButton = el('button', 'link-button', t('Открыть карту'));
  mapButton.type = 'button';
  mapButton.addEventListener('click', options.onOpenMap);
  const marchList = el('div', 'caravans-list');
  garrison.append(garrisonHead, garrisonText, staminaText, marchList, mapButton);

  // ---- Soldiers of allies standing in the castle
  const guestsBox = el('section', 'caravans');
  const guestsHead = el('div', 'caravans-head');
  const guestsHint = el('div', 'caravans-line');
  const guestList = el('div', 'caravans-list');
  guestsBox.append(guestsHead, guestsHint, guestList);

  // ---- Heroes
  const heroesBox = el('section', 'caravans');
  const heroesHead = el('div', 'caravans-head', t('Герои'));
  const heroesHint = el('div', 'caravans-line');
  const heroRows = HERO_IDS.map((id) => {
    const row = el('div', 'hero-row');
    const text = el('div', 'caravans-line');
    const track = el('div', 'queue-track');
    const fill = el('div', 'queue-fill');
    track.append(fill);
    // Skill and gear; the forge opens on demand, the list would be long with every hero unfolded.
    const info = el('div', 'caravans-line');
    const gearToggle = el('button', 'link-button', t('Снаряжение'));
    gearToggle.type = 'button';
    const forge = el('div', 'hero-forge');
    forge.hidden = true;
    gearToggle.addEventListener('click', () => {
      forge.hidden = !forge.hidden;
      tick();
    });
    const slots = GEAR_SLOTS.map((slot) => {
      const line = el('div', 'b-action');
      const button = el('button', 'b-button');
      button.type = 'button';
      const note = el('div', 'b-note');
      line.append(button, note);
      forge.append(line);
      button.addEventListener('click', () => void act(() => store.run(() => api.forgeGear(id, slot))));
      return { slot, button, note };
    });
    // A hero for hire: the hall is big enough, he waits for his price.
    const hire = el('div', 'b-action');
    const hireButton = el('button', 'b-button', t('Нанять'));
    hireButton.type = 'button';
    const hireNote = el('div', 'b-note');
    hire.append(hireButton, hireNote);
    hireButton.addEventListener('click', () => void act(() => store.run(() => api.hireHero(id))));
    row.append(text, track, info, hire, gearToggle, forge);
    return { id, row, text, track, fill, info, gearToggle, forge, slots, hire, hireButton, hireNote };
  });
  heroesBox.append(heroesHead, heroesHint, ...heroRows.map((r) => r.row));

  // ---- Hospital
  const hospital = el('section', 'caravans');
  const hospitalHead = el('div', 'caravans-head');
  const hospitalText = el('div', 'caravans-line');
  const healingCard = el('div', 'heal-progress');
  const healingText = el('div', 'caravans-line');
  const healingTrack = el('div', 'queue-track');
  const healingFill = el('div', 'queue-fill');
  healingTrack.append(healingFill);
  healingCard.append(healingText, healingTrack);
  const healButton = el('button', 'b-button', t('Вылечить'));
  healButton.type = 'button';
  const healNote = el('div', 'caravans-line');
  hospital.append(hospitalHead, hospitalText, healingCard, healButton, healNote);
  healButton.addEventListener('click', () => void act(() => store.run(() => api.heal())));

  const buildingsBox = el('section', 'b-list');
  const reportsTitle = el('h2', 'locked-title', t('Отчёты'));
  const reportsBox = el('section', 'b-list');
  const reportsMore = el('button', 'link-button', t('Показать все отчёты'));
  reportsMore.type = 'button';
  let reportsUnfolded = false;
  reportsMore.addEventListener('click', () => {
    reportsUnfolded = true;
    renderReports();
  });
  // Reports come before training: after a battle they are what the player opens this tab for.
  scroll.append(title, garrison, guestsBox, heroesBox, hospital, reportsTitle, reportsBox, reportsMore, buildingsBox);
  const toast = el('div', 'toast');
  toast.hidden = true;
  root.append(scroll, toast);

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3000);
  }

  /** Runs a server action; a refusal is shown as a message and the state is re-read. */
  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    tick();
    try {
      await action();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'network';
      showToast(t(ERROR_TEXT[code] ?? 'Не получилось. Попробуйте ещё раз'));
      await store.refresh();
    } finally {
      busy = false;
      tick();
    }
  }

  // ---- Training: one block per military building
  const buildings = new Map<TrainingBuilding, BuildingRefs>();
  for (const building of TRAINING_BUILDINGS) {
    const block = el('div', 'army-block');
    const head = el('h2', 'army-head');
    const hint = el('div', 'locked-row');
    const queueCard = el('section', 'queue');
    const queueText = el('div', 'queue-text');
    const queueTrack = el('div', 'queue-track');
    const queueFill = el('div', 'queue-fill');
    queueTrack.append(queueFill);
    queueCard.append(queueText, queueTrack);
    block.append(head, hint, queueCard);

    const rows = new Map<TroopId, TroopRow>();
    for (const id of TROOP_IDS) {
      const def = balance.troops[id];
      if (def.building !== building) continue;
      const row = el('article', 'b-row');
      const rowHead = el('div', 'b-head');
      rowHead.append(el('h3', '', def.name), el('span', 'b-level', t(TYPE_NAMES[def.type])));
      const strong = t(TYPE_TARGETS[balance.battle.strongAgainst[def.type]]);
      const stats = el(
        'p',
        'b-effect',
        t`Атака ${def.attack} · защита ${def.defense} · здоровье ${def.health} · сильнее против ${strong}`,
      );
      const cost = el('div', 'b-cost');
      const stepper = el('div', 'stepper');
      const minus = el('button', 'step-button', '−');
      const count = el('span', 'step-count', '0');
      const plus = el('button', 'step-button', '+');
      const max = el('button', 'step-button step-max', t('макс'));
      for (const control of [minus, plus, max]) control.type = 'button';
      stepper.append(minus, count, plus, max);
      const action = el('div', 'b-action');
      const button = el('button', 'b-button');
      button.type = 'button';
      const note = el('span', 'b-note');
      action.append(button, note);
      row.append(rowHead, stats, cost, stepper, action);
      block.append(row);

      // The buttons walk over round numbers: 13 goes down to 10 and up to 15.
      const change = (up: boolean): void => {
        const view = advance(city, balance, api.now());
        const limit = maxBatch(view, balance, building);
        const now = batchFor(id, view);
        const next = up ? now - (now % STEP) + STEP : now % STEP === 0 ? now - STEP : now - (now % STEP);
        picked.set(id, Math.min(limit, Math.max(1, next)));
        tick();
      };
      minus.addEventListener('click', () => change(false));
      plus.addEventListener('click', () => change(true));
      max.addEventListener('click', () => {
        picked.delete(id);
        tick();
      });
      button.addEventListener('click', () => {
        const amount = batchFor(id, advance(city, balance, api.now()));
        void act(() => store.run(() => api.train(id, amount)));
      });
      rows.set(id, { row, cost, count, minus, plus, max, button, note });
    }
    buildingsBox.append(block);
    buildings.set(building, { head, queueCard, queueText, queueFill, hint, rows });
  }

  /** The batch the row offers: what the player picked, or as many as the city can train and pay for. */
  function batchFor(id: TroopId, view: CityState): number {
    const limit = maxBatch(view, balance, balance.troops[id].building);
    const wanted = picked.get(id);
    if (wanted !== undefined) return Math.min(Math.max(1, wanted), Math.max(1, limit));
    return Math.max(1, affordableBatch(view, balance, id));
  }

  function noteFor(check: TrainCheck, building: TrainingBuilding): string {
    if (check.ok) return '';
    switch (check.reason) {
      case 'queue_busy':
        return t`${balance.buildings[building].name} занята`;
      case 'resources':
        return t('Не хватает ресурсов');
      case 'batch_size':
        return t`Не больше ${check.maxCount} за раз`;
      case 'research':
        return check.needResearch ? t`Изучите «${balance.research[check.needResearch].name}» в академии` : '';
      default:
        return '';
    }
  }

  function renderCost(row: TroopRow, id: TroopId, amount: number, view: CityState): void {
    const cost = trainCost(balance, id, amount);
    const time = formatDuration(trainTimeSec(view, balance, id, amount) * 1000);
    const parts = RESOURCE_IDS.filter((res) => (cost[res] ?? 0) > 0);
    const signature = `${parts.map((res) => `${res}:${cost[res]}`).join(',')}|${time}`;
    if (row.cost.dataset.signature !== signature) {
      row.cost.dataset.signature = signature;
      row.cost.textContent = '';
      for (const res of parts) {
        const chip = el('span', `chip chip-${res}`, `${balance.resources[res].name.toLowerCase()} ${formatCompact(cost[res] ?? 0)}`);
        chip.dataset.res = res;
        chip.dataset.amount = String(cost[res] ?? 0);
        row.cost.append(chip);
      }
      row.cost.append(el('span', 'chip chip-time', time));
    }
    for (const chip of row.cost.children as HTMLCollectionOf<HTMLElement>) {
      const res = chip.dataset.res as ResourceId | undefined;
      if (res) chip.classList.toggle('chip-lack', view.resources[res] < Number(chip.dataset.amount));
    }
  }

  // ---- Armies on the march
  function marchLine(march: MarchView, now: number): string {
    const left = formatDuration(Math.max(0, march.nextEventAt - now));
    if (isAreaExplorer(march)) {
      const square = areaSquare(march.toX, march.toY, balance.fog.areaSide);
      return t`Разведчик прочёсывает квадрат ${formatCoords(square.x0, square.y0)} – ${formatCoords(square.x1, square.y1)}, ещё ${left}`;
    }
    if (isExplorer(march)) {
      return march.state === 'going'
        ? t`Разведчик → туман у ${formatCoords(march.toX, march.toY)}, ещё ${left}`
        : t`Разведчик возвращается, ещё ${left}`;
    }
    if (march.kind === 'scout') {
      return march.state === 'going'
        ? t`Разведчик → замок игрока ${march.targetName ?? ''} ${formatCoords(march.toX, march.toY)}, ещё ${left}`
        : t`Разведчик возвращается, ещё ${left}`;
    }
    if (march.kind === 'gather') {
      // A caravan: it was shown in the city before the city took the whole screen (Р-107).
      const place = `${t(RESOURCE_NODE_NAMES[march.resource as ResourceNodeType])} ${formatCoords(march.toX, march.toY)}`;
      const resource = balance.resources[march.resource].name.toLowerCase();
      if (march.state === 'going') return t`${place} — в пути, ещё ${left}`;
      if (march.state === 'gathering') {
        const loaded = formatCompact(loadedAt(balance, march, now));
        return t`${place} — погрузка: ${resource} ${loaded} из ${formatCompact(march.amount)}, ещё ${left}`;
      }
      return march.amount > 0 ? t`Везёт домой: ${`${resource} ${formatCompact(march.amount)}`}, ещё ${left}` : t`Возвращается пустым, ещё ${left}`;
    }
    const soldiers = counted(armySize(march.troops ?? {}), SOLDIERS);
    if (march.kind === 'rally' && march.state !== 'returning') {
      const castle = march.targetBoss
        ? t`босса ${t(march.targetName ?? '')} ${formatCoords(march.rallyX ?? march.toX, march.rallyY ?? march.toY)}`
        : march.targetFort
          ? `${t(march.targetName ?? '')} ${formatCoords(march.rallyX ?? march.toX, march.rallyY ?? march.toY)}`
          : t`замок игрока ${march.targetName ?? ''} ${formatCoords(march.rallyX ?? march.toX, march.rallyY ?? march.toY)}`;
      // An ally's army rides with the rally and has no event of its own: the battle comes at the arrival.
      const strike = formatDuration(Math.max(0, march.arriveAt - now));
      if (march.state === 'waiting') return t`Ваш сбор на ${castle}: ${soldiers} ждут союзников, выступление через ${left}`;
      if (march.rallyLeader === undefined) return t`Сбор → ${castle} — ${soldiers} в пути, удар через ${left}`;
      if (march.state === 'stationed') return t`В сборе игрока ${march.rallyLeader} на ${castle}: ${soldiers} ждут выступления`;
      return march.toX === march.rallyX && march.toY === march.rallyY
        ? t`Сбор игрока ${march.rallyLeader} → ${castle} — ${soldiers} в пути, удар через ${strike}`
        : t`К сбору игрока ${march.rallyLeader} на ${castle}: ${soldiers} в пути, ещё ${left}`;
    }
    if (march.kind === 'forage') {
      // An army that gathers: where, what, and how much is on board.
      const resource = balance.resources[march.resource].name.toLowerCase();
      const place = t`${resource} ${formatCoords(march.toX, march.toY)}`;
      if (march.state === 'going') return t`Сборщики → ${place} — ${soldiers} в пути, ещё ${left}`;
      if (march.state === 'gathering') {
        const loaded = formatCompact(loadedAt(balance, march, now));
        return t`Сборщики на точке ${place}: ${loaded} из ${formatCompact(march.amount)}, ещё ${left}`;
      }
      return march.amount > 0
        ? t`Домой: ${soldiers}, ${resource} ${formatCompact(march.amount)}, ещё ${left}`
        : t`Домой: ${soldiers}, ещё ${left}`;
    }
    if (march.kind === 'reinforce' && march.state !== 'returning') {
      const castle = march.targetFort
        ? `${t(march.targetName ?? '')} ${formatCoords(march.toX, march.toY)}`
        : t`замок игрока ${march.targetName ?? ''} ${formatCoords(march.toX, march.toY)}`;
      return march.state === 'stationed' ? t`На страже: ${castle} — ${soldiers}` : t`Подкрепление → ${castle} — ${soldiers} в пути, ещё ${left}`;
    }
    if (march.state === 'going') {
      const target =
        march.kind === 'attack'
          ? t`Замок игрока ${march.targetName ?? ''} ${formatCoords(march.toX, march.toY)}`
          : t`${march.targetName ? t(march.targetName) : monsterOf(balance, march.nodeLevel).name}, ур. ${march.nodeLevel}`;
      const leader = march.hero ? t`, во главе ${balance.heroes.list[march.hero.id]?.name ?? t('герой')}` : '';
      return t`${target} — ${soldiers} в пути${leader}, ещё ${left}`;
    }
    const loot = march.loot ? bagText(balance, march.loot) : '';
    return loot ? t`Домой: ${soldiers}, добыча: ${loot}, ещё ${left}` : t`Домой: ${soldiers}, ещё ${left}`;
  }

  function renderMarches(now: number): void {
    const marches = store.view().marches;
    while (marchList.childElementCount > marches.length) marchList.lastElementChild!.remove();
    while (marchList.childElementCount < marches.length) {
      const line = el('div', 'caravans-line');
      const recall = el('button', 'link-button caravans-recall', t('Вернуть'));
      recall.type = 'button';
      recall.addEventListener('click', () => {
        const id = Number(recall.dataset.march);
        if (id > 0) void act(() => store.run(() => api.recall(id)));
      });
      line.append(el('span'), recall);
      marchList.append(line);
    }
    marches.forEach((march, i) => {
      const node = marchList.children[i]!;
      const recall = node.lastElementChild as HTMLButtonElement;
      setText(node.firstElementChild!, marchLine(march, now));
      // An army on the road turns around; one that stands guard in an ally's castle is called out of it.
      // A rally is called off before it sets out; on its way to the battle nobody turns back.
      const riding = march.kind === 'rally' && march.state === 'going' && (march.rallyLeader === undefined || (march.toX === march.rallyX && march.toY === march.rallyY));
      // Gatherers leave the node with what they have loaded, as a caravan does.
      const recallable = march.state === 'going' || march.state === 'stationed' || march.state === 'waiting' || march.state === 'gathering';
      recall.hidden = riding || !recallable;
      setText(recall, march.state === 'waiting' ? t('Отменить сбор') : t('Вернуть'));
      recall.disabled = busy;
      recall.dataset.march = String(march.id);
    });
    marchList.hidden = marches.length === 0;
  }

  // ---- Soldiers of allies in the castle
  let guestsSignature = '';
  function renderGuests(now: number): void {
    const { guests, guestRoom, alliance } = store.view();
    guestsBox.hidden = alliance === null && guests.length === 0;
    if (guestsBox.hidden) return;
    const standing = guests.reduce((sum, guest) => sum + armySize(guest.troops), 0);
    setText(guestsHead, t`Подкрепления союзников: ${standing} из ${guestRoom}`);
    guestsHint.hidden = guests.length > 0;
    setText(
      guestsHint,
      guestRoom > 0
        ? t('Союзники могут поставить войско в вашем замке: оно бьётся за него вместе с вашими воинами. Сколько воинов войдёт, решает уровень посольства.')
        : t('Постройте посольство, чтобы союзники могли прислать войско на защиту замка.'),
    );
    // The list is rebuilt only when somebody came or left: a press must not land on a button that just moved.
    const signature = guests.map((guest) => `${guest.id}:${guest.arrived}:${armySize(guest.troops)}`).join();
    if (signature !== guestsSignature) {
      guestsSignature = signature;
      guestList.textContent = '';
      for (const guest of guests) {
        const line = el('div', 'caravans-line');
        const text = el('span');
        text.dataset.arrive = guest.arrived ? '' : String(guest.arriveAt);
        text.dataset.text = `${guest.ownerName}: ${troopsText(balance, guest.troops)}`;
        const away = el('button', 'link-button caravans-recall', t('Отправить домой'));
        away.type = 'button';
        away.addEventListener('click', () => void act(() => store.run(() => api.dismissGuest(guest.id))));
        line.append(text, away);
        guestList.append(line);
      }
    }
    for (const line of guestList.children) {
      const text = line.firstElementChild as HTMLElement;
      const arriveAt = Number(text.dataset.arrive);
      setText(text, arriveAt > 0 ? t`${text.dataset.text} — в пути, ещё ${formatDuration(Math.max(0, arriveAt - now))}` : t`${text.dataset.text} — на страже`);
      (line.lastElementChild as HTMLButtonElement).disabled = busy;
    }
    guestList.hidden = guests.length === 0;
  }

  // ---- Heroes
  function renderHeroes(view: CityState): void {
    const hall = buildingLevel(view, 'heroHall');
    const def = balance.buildings.heroHall;
    heroesHint.hidden = hall > 0;
    if (hall === 0) {
      setText(
        heroesHint,
        buildingLevel(view, 'castle') >= def.unlockCastleLevel
          ? t('Постройте в городе зал героев: герой ведёт войско в поход и усиливает своих воинов, а дома — оборону.')
          : t`Зал героев откроется на ${def.unlockCastleLevel} уровне замка: герой ведёт войско и усиливает своих воинов.`,
      );
    }
    for (const row of heroRows) {
      const hero = balance.heroes.list[row.id];
      const card = heroCard(view, balance, row.id);
      row.row.hidden = hall === 0;
      const forHire = card.hireCost !== null && hall >= hero.hallLevel;
      // Dimmed while out of reach; a hero waiting to be hired is not.
      row.row.classList.toggle('hero-locked', !card.unlocked && !forHire);
      row.track.hidden = !card.unlocked || card.nextLevelXp === null;
      row.info.hidden = !card.unlocked;
      row.gearToggle.hidden = !card.unlocked;
      if (!card.unlocked) row.forge.hidden = true;
      row.hire.hidden = !forHire;
      if (!card.unlocked) {
        if (card.hireCost === null) setText(row.text, t`${hero.name} — придёт на ${hero.hallLevel} уровне зала героев`);
        else if (!forHire) setText(row.text, t`${hero.name} — можно нанять на ${hero.hallLevel} уровне зала героев`);
        else setText(row.text, t`${hero.name} готов служить в вашем замке. Навык: ${t(SKILL_NAMES[hero.skill])}`);
        if (forHire && card.hireCost) {
          const short = RESOURCE_IDS.some((res) => view.resources[res] < (card.hireCost![res] ?? 0));
          row.hireButton.disabled = busy || short;
          setText(row.hireNote, short ? t`Не хватает ресурсов: ${bagText(balance, card.hireCost)}` : t`Цена: ${bagText(balance, card.hireCost)}`);
        }
        continue;
      }
      const skill =
        card.skillBonus > 0
          ? skillText(card.skill, Math.round(card.skillBonus * 100))
          : t`Навык «${t(SKILL_NAMES[card.skill])}» откроется на ${balance.heroes.skillFromLevel} ур. героя`;
      const worn = GEAR_SLOTS.map((slot) => {
        const level = card.gear[slot];
        const pct = level > 0 ? balance.heroes.gear.levels[level - 1]!.pct : 0;
        return level > 0 ? t`${balance.heroes.gear.slots[slot].name} ${level} ур. (+${pct} % ${t(GEAR_STAT[slot]!)})` : t`${balance.heroes.gear.slots[slot].name}: нет`;
      });
      setText(row.info, `${skill} · ${worn.join(' · ')}`);
      for (const line of row.slots) {
        const next = nextGear(balance, view.heroes?.[row.id]?.gear, line.slot);
        const name = balance.heroes.gear.slots[line.slot].name;
        if (!next) {
          line.button.disabled = true;
          setText(line.button, name);
          setText(line.note, t('Высший уровень'));
          continue;
        }
        setText(line.button, t`${name} → ${next.level}`);
        const short = RESOURCE_IDS.some((res) => view.resources[res] < (next.cost[res] ?? 0));
        line.button.disabled = busy || hall < next.hallLevel || short || !heroUnlocked(view, balance, row.id);
        setText(
          line.note,
          hall < next.hallLevel
            ? t`Нужен зал героев ${next.hallLevel} ур.`
            : t`+${next.pct} % ${t(GEAR_STAT[line.slot]!)} · ${short ? t`не хватает: ${bagText(balance, next.cost)}` : bagText(balance, next.cost)}`,
        );
      }
      const where = card.away ? t('в походе') : t('дома');
      const next =
        card.nextLevelXp === null
          ? t('высший уровень')
          : card.heldBack
            ? t`опыта хватает на большее: улучшите зал героев до ${card.level + 1} ур.`
            : t`опыт ${formatCompact(card.xp)} из ${formatCompact(card.nextLevelXp)}`;
      setText(row.text, t`${hero.name}, ур. ${card.level} · +${Math.round(card.bonus * 100)} % ${t(TYPE_DATIVE[hero.type])} · ${next} · ${where}`);
      if (card.nextLevelXp !== null) {
        const from = balance.heroes.xpByLevel[card.level - 1] ?? 0;
        row.fill.style.width = `${Math.min(100, Math.max(0, ((card.xp - from) / Math.max(1, card.nextLevelXp - from)) * 100))}%`;
      }
    }
  }

  // ---- Hospital
  function renderHospital(view: CityState, now: number): void {
    const capacity = hospitalCapacity(view, balance);
    const def = balance.buildings.hospital;
    const waiting = view.wounded ?? {};
    const order = view.healing;
    if (capacity === 0) {
      setText(hospitalHead, t('Лазарет не построен'));
      setText(
        hospitalText,
        buildingLevel(view, 'castle') >= def.unlockCastleLevel
          ? t('Без лазарета все потери в бою — убитые. Постройте его в городе: часть потерь станет ранеными.')
          : t`Без лазарета все потери в бою — убитые. Он откроется на ${def.unlockCastleLevel} уровне замка.`,
      );
    } else {
      setText(hospitalHead, t`Лазарет, ур. ${buildingLevel(view, 'hospital')} · занято ${hospitalOccupied(view)} из ${capacity}`);
      setText(
        hospitalText,
        armySize(waiting) > 0
          ? t`Ждут лечения: ${troopsText(balance, waiting)}`
          : t`Раненых нет. В бою ${balance.hospital.woundedPct} % потерь попадают сюда, пока есть места.`,
      );
    }
    healingCard.hidden = !order;
    if (order) {
      const total = Math.max(1, order.finishAt - order.startedAt);
      const left = Math.max(0, order.finishAt - now);
      setText(healingText, t`Лечатся: ${troopsText(balance, order.troops)} · осталось ${formatDuration(left)}`);
      healingFill.style.width = `${Math.min(100, ((total - left) / total) * 100).toFixed(1)}%`;
    }
    const check = checkHeal(view, balance);
    const canShow = armySize(waiting) > 0;
    healButton.hidden = !canShow;
    healNote.hidden = !canShow;
    if (canShow) {
      healButton.disabled = busy || !check.ok;
      setText(healButton, t`Вылечить ${counted(armySize(waiting), SOLDIERS)}`);
      if (check.ok) setText(healNote, t`Цена: ${bagText(balance, check.cost) || t('бесплатно')} · ${formatDuration(check.timeSec * 1000)}`);
      else setText(healNote, check.reason === 'queue_busy' ? t('Лазарет занят: дождитесь конца лечения') : t('Не хватает ресурсов'));
    }
  }

  // ---- Reports
  let reports: StoredReport[] = [];
  let loadedReportId = -1;
  let loadingReports = false;
  let reportsFailedAt = -Infinity;

  async function loadReports(): Promise<void> {
    // After a failure the next try waits: the screen ticks twice a second.
    if (loadingReports || performance.now() - reportsFailedAt < REPORTS_RETRY_MS) return;
    loadingReports = true;
    const upTo = store.view().lastReportId;
    try {
      reports = await api.reports();
      loadedReportId = upTo;
      renderReports();
    } catch {
      reportsFailedAt = performance.now();
    } finally {
      loadingReports = false;
    }
  }

  /** "Потери: убито — ...; ранено — ..." for one side of a battle. */
  function lossesText(lost: TroopBag, wounded: TroopBag | undefined, label = t('Потери')): string {
    // Of the lost, some are in the hospital; the rest are dead.
    const dead: TroopBag = {};
    for (const id of TROOP_IDS) {
      const count = troopCount(lost, id) - troopCount(wounded, id);
      if (count > 0) dead[id] = count;
    }
    const parts: string[] = [];
    if (armySize(dead) > 0) parts.push(t`убито — ${troopsText(balance, dead)}`);
    if (armySize(wounded) > 0) parts.push(t`ранено — ${troopsText(balance, wounded ?? {})}`);
    return parts.length > 0 ? `${label}: ${parts.join('; ')}` : t`${label}: нет`;
  }

  const sideSize = (side: { before: number }[]): number => side.reduce((sum, group) => sum + group.before, 0);
  const sideLost = (side: { before: number; after: number }[]): number =>
    side.reduce((sum, group) => sum + group.before - group.after, 0);

  /** What a report says about heroes: who led, who defended, what they learnt. */
  function heroLines(report: Report): string[] {
    const lines: string[] = [];
    if ((report.kind === 'hunt' || report.kind === 'attack') && report.hero) {
      lines.push(t`Во главе войска: ${heroLine(balance, report.hero)}. Опыт +${formatCompact(report.hero.xp)}.`);
    }
    if ((report.kind === 'hunt' || report.kind === 'attack') && report.spared && armySize(report.spared) > 0) {
      lines.push(t`Герой вернул домой павших: ${troopsText(balance, report.spared)}.`);
    }
    if (report.kind === 'attack' && report.defenderHeroes && report.defenderHeroes.length > 0) {
      lines.push(t`Во главе обороны: ${heroNames(balance, report.defenderHeroes)}.`);
    }
    if (report.kind === 'defense') {
      if (report.attackerHero) lines.push(t`Во главе нападавших: ${heroLine(balance, report.attackerHero)}.`);
      const own = report.heroes ?? [];
      if (own.length > 0) {
        // Only the heroes whose soldiers stood on the wall learnt something.
        const learnt = own.filter((hero) => hero.xp > 0).map((hero) => `${balance.heroes.list[hero.id]?.name ?? t('герой')} +${formatCompact(hero.xp)}`);
        lines.push(t`Во главе обороны: ${heroNames(balance, own)}.${learnt.length > 0 ? t` Опыт: ${learnt.join(', ')}.` : ''}`);
      }
    }
    if (report.kind === 'scout' && report.heroes && report.heroes.length > 0) {
      lines.push(t`Герои дома: ${heroNames(balance, report.heroes)}.`);
    }
    return lines;
  }

  /** A report in words: a title, a tone for the card border, and the lines under the title. */
  function describe(report: Report): { title: string; tone: 'good' | 'bad' | 'plain'; lines: string[] } {
    const told = describeBattle(report);
    // The heroes go before the last line, which says where it happened.
    const lines = [...told.lines];
    lines.splice(Math.max(0, lines.length - 1), 0, ...heroLines(report));
    return { ...told, lines };
  }

  function describeBattle(report: Report): { title: string; tone: 'good' | 'bad' | 'plain'; lines: string[] } {
    // A report of a kind this version of the game does not know yet: the server is newer than the page.
    if (!KNOWN_REPORTS.includes(report.kind)) {
      return { title: t('Новый отчёт'), tone: 'plain', lines: [t('Обновите игру, чтобы прочитать его.')] };
    }
    if (report.kind === 'hunt') {
      // The name comes with the report as the server's tables have it, in Russian.
      const target = t`${t(report.monsterName)}, ур. ${report.monsterLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (!report.battle) {
        return { title: t`Лагерь уже был разбит: ${target}`, tone: 'plain', lines: [t('Войско вернулось без боя и без потерь.'), place] };
      }
      const rounds = t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.`;
      const fight = t`В бою: ${counted(sideSize(report.battle.attacker), SOLDIERS)}. ${lossesText(report.lost, report.wounded)}.`;
      if (report.outcome === 'won') {
        return { title: t`Победа: ${target}`, tone: 'good', lines: [fight, t`Добыча: ${bagText(balance, report.loot) || t('унести было нечего')}. ${rounds}`, place] };
      }
      if (report.outcome === 'draw') {
        return { title: t`Пали все: ${target}`, tone: 'bad', lines: [fight, t`Лагерь разбит, но нести добычу некому. ${rounds}`, place] };
      }
      return { title: t`Поражение: ${target}`, tone: 'bad', lines: [fight, t`Лагерь устоял. ${rounds}`, place] };
    }

    if (report.kind === 'attack') {
      const target = t`${report.defenderName}, замок ур. ${report.defenderLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (!report.battle) {
        if (report.outcome === 'allied') {
          return { title: t`Теперь союзник: ${target}`, tone: 'plain', lines: [t('Пока войско шло, вы стали союзниками. Оно вернулось без боя.'), place] };
        }
        if (report.outcome === 'cooldown') {
          const why = report.rally
            ? t('Замок недавно разграбил участник сбора. Войско вернулось без боя.')
            : t('Вы недавно разграбили этот замок другим войском. Это вернулось без боя.');
          return { title: t`Уже разграблен: ${target}`, tone: 'plain', lines: [why, place] };
        }
        return report.outcome === 'shielded'
          ? { title: t`Под щитом: ${target}`, tone: 'plain', lines: [t('Замок оказался под щитом. Войско вернулось без боя.'), place] }
          : { title: t('Замка на месте нет'), tone: 'plain', lines: [t('Войско вернулось без боя.'), place] };
      }
      const defenders = sideSize(report.battle.defender);
      const rounds = defenders > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
      if (report.rally) {
        // A rally: the battle is everybody's, the losses and the loot in this report are the reader's own.
        const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
        const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
        const field = defenders > 0 ? t`Защитников: ${defenders}, из них пало ${sideLost(report.battle.defender)}.` : t('Замок никто не защищал.');
        const lines = [together, `${field} ${own}`];
        if (report.outcome === 'won') {
          return { title: t`Замок взят сбором: ${target}`, tone: 'good', lines: [...lines, t`Ваша доля добычи: ${bagText(balance, report.loot) || t('ничего')}. ${rounds}`, place] };
        }
        if (report.outcome === 'draw') {
          return { title: t`Пали все: ${target}`, tone: 'bad', lines: [...lines, t`Защита уничтожена, но нести добычу некому. ${rounds}`, place] };
        }
        return { title: t`Сбор отбит: ${target}`, tone: 'bad', lines: [...lines, t`Защитники устояли. ${rounds}`, place] };
      }
      const fight =
        defenders > 0
          ? t`Ваших в бою: ${counted(sideSize(report.battle.attacker), SOLDIERS)}, защитников: ${defenders}, из них пало ${sideLost(report.battle.defender)}. ${lossesText(report.lost, report.wounded)}.`
          : t`Замок никто не защищал. Пришло ${counted(sideSize(report.battle.attacker), SOLDIERS)}.`;
      if (report.outcome === 'won') {
        return { title: t`Замок взят: ${target}`, tone: 'good', lines: [fight, t`Добыча: ${bagText(balance, report.loot) || t('склад врага защитил всё')}. ${rounds}`, place] };
      }
      if (report.outcome === 'draw') {
        return { title: t`Пали все: ${target}`, tone: 'bad', lines: [fight, t`Защита уничтожена, но нести добычу некому. ${rounds}`, place] };
      }
      return { title: t`Штурм отбит: ${target}`, tone: 'bad', lines: [fight, t`Защитники устояли. ${rounds}`, place] };
    }

    if (report.kind === 'scout') {
      const target = t`${report.defenderName}, замок ур. ${report.defenderLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      if (report.outcome === 'gone') {
        return { title: t('Разведка: замка на месте нет'), tone: 'plain', lines: [t('Разведчик вернулся ни с чем.'), place] };
      }
      if (report.outcome === 'allied') {
        return { title: t`Разведка: ${target}`, tone: 'plain', lines: [t('Пока разведчик ехал, вы стали союзниками. Он повернул у ворот.'), place] };
      }
      if (report.outcome === 'shielded' || !report.resources) {
        return { title: t`Разведка: ${target}`, tone: 'plain', lines: [t('Замок под щитом: разведчик ничего не увидел.'), place] };
      }
      const wallPct = report.wallLevel > 0 ? (balance.pvp.wallDefensePctByLevel[report.wallLevel - 1] ?? 0) : 0;
      const home = armySize(report.troops);
      return {
        title: t`Разведка: ${target}`,
        tone: 'plain',
        lines: [
          home > 0
            ? t`Воинов в замке: ${home}, сила ${formatCompact(armyPower(balance, report.troops))} — ${troopsText(balance, report.troops)}.`
            : t('Воинов в замке нет. Те, что в походе, разведчику не видны.'),
          report.wallLevel > 0 ? t`Стена ур. ${report.wallLevel}: защитники крепче на ${wallPct} %.` : t('Стены нет.'),
          t`На складах: ${bagText(balance, report.resources) || t('пусто')}.`,
          t`Можно унести: ${bagText(balance, report.lootable) || t('ничего — склад защищает всё')}.`,
          place,
        ],
      };
    }

    if (report.kind === 'scouted') {
      return {
        title: t`Вас разведали: игрок ${report.attackerName}`,
        tone: 'bad',
        lines: [
          t('Сторожевая башня заметила разведчика. Он видел ваши склады, стену и воинов в замке.'),
          t`Замок разведчика: ${formatCoords(report.fromX, report.fromY)}`,
        ],
      };
    }

    if (report.kind === 'reinforce') {
      const castle = t`замок игрока ${report.hostName}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      const stood = t`На страже стояло ${counted(armySize(report.troops), SOLDIERS)}. Напал игрок ${report.attackerName}.`;
      const losses = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const wiped = armySize(report.lost) >= armySize(report.troops);
      if (report.outcome === 'held' && !wiped) {
        return { title: t`Подкрепление отстояло ${castle}`, tone: 'good', lines: [stood, t`${losses} Уцелевшие остались на страже.`, place] };
      }
      if (report.outcome === 'held') {
        return { title: t`Устоял ${castle}, подкрепление пало`, tone: 'bad', lines: [stood, t`${losses} Из подкрепления не уцелел никто.`, place] };
      }
      return {
        title: report.outcome === 'draw' ? t`Пали все: ${castle}` : t`Оборона пала: ${castle}`,
        tone: 'bad',
        lines: [stood, t`${losses} Из подкрепления не уцелел никто.`, place],
      };
    }

    if (report.kind === 'plague') {
      return {
        title: t('Чума'),
        tone: 'bad',
        lines: [t`Чума пришла без предупреждения и унесла ${counted(armySize(report.lost), SOLDIERS)} — ${troopsText(balance, report.lost)}.`, t('Учившиеся в казармах и герои не пострадали.')],
      };
    }

    if (report.kind === 'boss') {
      const target = t`${t(report.bossName)}, ур. ${report.bossLevel}`;
      const place = t`Клетка ${formatCoords(report.x, report.y)}`;
      const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
      if (!report.battle || report.outcome === 'gone') {
        return { title: t`Босса уже убили: ${target}`, tone: 'plain', lines: [t('Его убили до прихода сбора. Войско вернулось без боя.'), place] };
      }
      const rounds = t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.`;
      const field = t`Бойцов босса: ${report.bossBefore} из ${report.bossCount}, осталось ${report.bossAfter}.`;
      const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const lines = [together, `${field} ${own}`];
      if (report.outcome === 'won' || report.outcome === 'draw') {
        const loot = report.outcome === 'won' ? t`Ваша доля добычи: ${bagText(balance, report.loot) || t('ничего')}.` : t('Нести добычу некому.');
        return {
          title: t`Босс повержен: ${target}`,
          tone: report.outcome === 'won' ? 'good' : 'bad',
          lines: [...lines, `${loot} ${t`Трофеев альянсу: ${report.trophies}.`} ${rounds}`, place],
        };
      }
      return { title: t`Босс устоял: ${target}`, tone: 'bad', lines: [...lines, t`Раны босса заживут, если его не добить. ${rounds}`, place] };
    }

    if (report.kind === 'fort') {
      const target = `${t(STRONGHOLD_NAMES[report.fortType])} ${formatCoords(report.x, report.y)}`;
      const together = t`Сбор игрока ${report.rally.leaderName}: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
      const own = `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`;
      const rounds = report.battle && report.battle.rounds.length > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
      if (report.side === 'defence') {
        const enemy = t`Напал сбор альянса [${report.attackerTag}]: ${counted(report.rally.members, PLAYERS)}, ${counted(report.rally.soldiers, SOLDIERS)}.`;
        const stood = t`В гарнизоне было ваших: ${counted(armySize(report.troops), SOLDIERS)}.`;
        if (report.outcome === 'won') return { title: t`Гарнизон выстоял: ${target}`, tone: 'good', lines: [enemy, `${stood} ${own}`, rounds].filter(Boolean) };
        if (report.outcome === 'draw') {
          return { title: t`Пали все: ${target}`, tone: 'bad', lines: [enemy, `${stood} ${own}`, t('Место осталось за вашим альянсом.')] };
        }
        return { title: t`Потеряно: ${target}`, tone: 'bad', lines: [enemy, `${stood} ${own}`, t`Теперь место держит альянс [${report.attackerTag}].`] };
      }
      if (!report.battle || report.outcome === 'gone') {
        return { title: t`Без боя: ${target}`, tone: 'plain', lines: [t('Сбору не с кем было биться: место уже за вашим альянсом или под миром нового хозяина. Войско вернулось.')] };
      }
      const holder = report.holderTag ? t`Место держал альянс [${report.holderTag}].` : t('Место сторожил гарнизон чудовищ.');
      const lines = [together, holder, `${own} ${rounds}`.trim()];
      if (report.outcome === 'won') {
        return { title: t`Взято: ${target}`, tone: 'good', lines: [...lines, t('Теперь место за вашим альянсом: добыча всех участников растёт. Пришлите воинов в гарнизон.')] };
      }
      if (report.outcome === 'draw') return { title: t`Пали все: ${target}`, tone: 'bad', lines: [...lines, t('Захвата нет: некому войти в ворота.')] };
      return {
        title: t`Не взято: ${target}`,
        tone: 'bad',
        lines: [...lines, report.holderTag ? t('Защитники выстояли.') : t('Гарнизон поредел и не восстанавливается: следующий сбор добьёт остаток.')],
      };
    }

    if (report.kind === 'event') {
      const name = balance.events.list[report.event]?.name ?? report.event;
      return {
        title: t`${name}: ${report.place} место`,
        tone: 'good',
        lines: [t`Очков: ${formatAmount(report.points)}.`, t`Награда за место: ${bagText(balance, report.reward) || t('ничего')}.`],
      };
    }

    const enemy = report.rally
      ? t`сбор игрока ${report.attackerName}: ${counted(report.rally.members, PLAYERS)}`
      : t`напал игрок ${report.attackerName}`;
    const from = t`Замок нападавшего: ${formatCoords(report.fromX, report.fromY)}`;
    const garrison = sideSize(report.battle.defender);
    const rounds = garrison > 0 ? t`Бой шёл ${counted(report.battle.rounds.length, ROUNDS)}.` : '';
    const fight =
      garrison > 0
        ? t`Нападало ${counted(sideSize(report.battle.attacker), SOLDIERS)}, из них пало ${sideLost(report.battle.attacker)}. ` +
          t`Защищало ${garrison}${report.allies ? t`, из них ${counted(report.allies.soldiers, SOLDIERS)} союзников (пало ${report.allies.lost})` : ''}. ` +
          `${lossesText(report.lost, report.wounded, t('Ваши потери'))}.`
        : t`Пришло ${counted(sideSize(report.battle.attacker), SOLDIERS)}. В замке не было ни одного воина.`;
    if (report.outcome === 'held') {
      return { title: t`Замок устоял: ${enemy}`, tone: 'good', lines: [fight, rounds, from].filter(Boolean) };
    }
    if (report.outcome === 'draw') {
      return { title: t`Пали все: ${enemy}`, tone: 'bad', lines: [fight, t`Враг не унёс ничего. ${rounds}`, from] };
    }
    const shield = balance.pvp.repeatAttackCooldownSec > 0
      ? t` Этот игрок не сможет напасть снова ${formatDuration(balance.pvp.repeatAttackCooldownSec * 1000)}.`
      : '';
    return {
      title: t`Замок разграблен: ${enemy}`,
      tone: 'bad',
      lines: [fight, t`Унесли: ${bagText(balance, report.loot) || t('ничего — склад защитил всё')}.${shield} ${rounds}`, from],
    };
  }

  function renderReports(): void {
    reportsBox.textContent = '';
    reportsMore.hidden = reportsUnfolded || reports.length <= REPORTS_FOLDED;
    if (reports.length === 0) {
      reportsBox.append(el('div', 'locked-row', t('Боёв ещё не было. Отправьте войско на лагерь чудовищ с карты.')));
      return;
    }
    const now = store.now();
    for (const { at, report } of reportsUnfolded ? reports : reports.slice(0, REPORTS_FOLDED)) {
      const text = describe(report);
      const card = el('article', `b-row report report-${text.tone}`);
      const head = el('div', 'b-head');
      const age = el('span', 'b-level report-age', t`${formatDuration(Math.max(0, now - at))} назад`);
      age.dataset.at = String(at);
      head.append(el('h3', '', text.title), age);
      card.append(head);
      for (const line of text.lines) card.append(el('p', 'b-effect', line));
      reportsBox.append(card);
    }
  }

  // ---- Tick
  function tick(): void {
    const now = api.now();
    const view = advance(city, balance, now);
    const finished =
      (city.buildQueue && !view.buildQueue) ||
      (city.researchQueue && !view.researchQueue) ||
      (city.healing && !view.healing) ||
      Object.keys(city.training ?? {}).length !== Object.keys(view.training ?? {}).length;
    if (finished) {
      // Something finished on the local clock: show it now, then confirm with the server.
      city = view;
      void store.refresh();
    }

    const home = view.troops ?? {};
    const soldiers = armySize(home);
    setText(title, t('Войско обучают казарма, стрельбище и конюшня. В поход оно уходит с карты.'));
    setText(garrisonHead, t`В замке ${counted(soldiers, SOLDIERS)} · сила ${formatCompact(armyPower(balance, home))}`);
    setText(garrisonText, soldiers > 0 ? troopsText(balance, home) : t('Воинов в замке нет.'));
    const points = staminaAt(view, balance, now);
    const { max, huntCost, regenPerHour } = balance.stamina;
    setText(
      staminaText,
      points >= max
        ? t`Очки действий: ${max} из ${max}. Поход на чудовищ стоит ${huntCost}`
        : t`Очки действий: ${Math.floor(points)} из ${max} · +${regenPerHour} в час. Поход на чудовищ стоит ${huntCost}` +
            (points < huntCost ? t` — хватит через ${formatDuration(staminaWaitMs(view, balance, huntCost, now))}` : ''),
    );
    renderMarches(now);
    renderGuests(now);
    renderHeroes(view);
    renderHospital(view, now);

    for (const [building, refs] of buildings) {
      const def = balance.buildings[building];
      const level = buildingLevel(view, building);
      const built = level > 0;
      setText(
        refs.head,
        built ? t`${def.name}, ур. ${level} · отряд до ${maxBatch(view, balance, building)}` : def.name,
      );
      refs.hint.hidden = built;
      if (!built) {
        setText(
          refs.hint,
          buildingLevel(view, 'castle') >= def.unlockCastleLevel
            ? t('Постройте это здание в городе, чтобы обучать воинов.')
            : t`Откроется на ${def.unlockCastleLevel} уровне замка.`,
        );
      }

      const order = view.training?.[building];
      refs.queueCard.hidden = !built;
      if (order) {
        const total = Math.max(1, order.finishAt - order.startedAt);
        const left = Math.max(0, order.finishAt - now);
        setText(refs.queueText, t`Обучается: ${balance.troops[order.troop].name} × ${order.count} · осталось ${formatDuration(left)}`);
        refs.queueFill.style.width = `${Math.min(100, ((total - left) / total) * 100).toFixed(1)}%`;
        refs.queueCard.classList.add('queue-busy');
      } else {
        setText(refs.queueText, t('Никто не обучается'));
        refs.queueFill.style.width = '0%';
        refs.queueCard.classList.remove('queue-busy');
      }

      for (const [id, row] of refs.rows) {
        const troop = balance.troops[id];
        const open = built && level >= troop.buildingLevel;
        // A locked troop is shown only when it is the next one to open.
        const next = built && !open && [...refs.rows.keys()].find((other) => balance.troops[other].buildingLevel > level) === id;
        row.row.hidden = !open && !next;
        if (row.row.hidden) continue;
        row.row.classList.toggle('row-locked', !open);
        const amount = open ? batchFor(id, view) : 1;
        renderCost(row, id, amount, view);
        setText(row.count, String(amount));
        const check = checkTrain(view, balance, id, amount);
        const limit = maxBatch(view, balance, building);
        for (const control of [row.minus, row.plus, row.max]) control.hidden = !open;
        row.count.hidden = !open;
        row.minus.disabled = amount <= 1;
        row.plus.disabled = amount >= limit;
        row.button.hidden = !open;
        row.button.disabled = busy || !check.ok;
        setText(row.button, t`Обучить ${amount}`);
        setText(row.note, open ? noteFor(check, building) : t`Нужна ${def.name.toLowerCase()} ${troop.buildingLevel} уровня`);
      }
    }

    for (const age of reportsBox.querySelectorAll<HTMLElement>('.report-age')) {
      setText(age, t`${formatDuration(Math.max(0, now - Number(age.dataset.at)))} назад`);
    }
    if (visible && store.view().lastReportId !== loadedReportId) void loadReports();
    store.poll();
  }

  store.subscribe(() => {
    city = store.view().city;
  });

  return {
    show() {
      visible = true;
      root.hidden = false;
      tick();
      void store.refresh().then(tick);
      void loadReports();
      if (!timer) timer = setInterval(tick, 500);
    },
    focus(part) {
      const target = part === 'hospital' ? hospital : part === 'heroes' ? heroesBox : buildings.get(part)?.head;
      target?.scrollIntoView({ block: 'start' });
    },
    hide() {
      visible = false;
      root.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

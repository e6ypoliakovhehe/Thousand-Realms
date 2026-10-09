import { GEAR_SLOTS, HERO_IDS, RESOURCE_IDS, TRAINING_BUILDINGS, TROOP_IDS } from '../../../shared/src/balance/types.ts';
import type { Balance, ResourceId, TrainingBuilding, TroopId, TroopType } from '../../../shared/src/balance/types.ts';
import { advance, buildOrders, buildingLevel, researchOrders } from '../../../shared/src/city.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { counted, formatCompact, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { heroCard, heroUnlocked, nextGear } from '../../../shared/src/heroes.ts';
import { checkHeal, hospitalCapacity, hospitalOccupied } from '../../../shared/src/hospital.ts';
import { monsterOf } from '../../../shared/src/hunt.ts';
import { loadedAt } from '../../../shared/src/march.ts';
import { RESOURCE_NODE_NAMES } from '../../../shared/src/map/tiles.ts';
import type { ResourceNodeType } from '../../../shared/src/map/tiles.ts';
import { staminaAt, staminaWaitMs } from '../../../shared/src/stamina.ts';
import type { MarchView } from '../../../shared/src/protocol.ts';
import { affordableBatch, armyPower, armySize, checkTrain, maxBatch, trainCost, trainTimeSec } from '../../../shared/src/troops.ts';
import type { TrainCheck } from '../../../shared/src/troops.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { el, setText } from '../dom.ts';
import type { GameStore } from '../store.ts';
import { SKILL_NAMES, TYPE_DATIVE, skillText } from '../heroText.ts';
import { t } from '../../../shared/src/i18n.ts';
import { bagText, troopsText } from '../reportText.ts';
import { isAreaExplorer, isExplorer } from '../../../shared/src/siege.ts';
import { areaSquare } from '../../../shared/src/map/route.ts';

/**
 * The army screen: soldiers in the castle, armies on the march, training in the three
 * military buildings. Battle reports are in the mail. Like the other screens it advances the city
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
  focus(part?: TrainingBuilding | 'hospital' | 'heroes'): void;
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
  hall_level: 'Нужна таверна выше',
  gear_max: 'Это снаряжение уже высшего уровня',
  hero_locked: 'Этого героя ещё нет в замке',
};

/** What a piece of gear raises. */
const GEAR_STAT: Record<string, string> = { weapon: 'атаки', armor: 'защиты' };

const SOLDIERS = ['воин', 'воина', 'воинов'] as const;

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

export function createArmyScreen(options: ArmyScreenOptions): ArmyScreen {
  const { root, balance, api, store } = options;
  let city: CityState = store.view().city;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** The batch size the player picked for each troop. Absent = "as many as possible". */
  const picked = new Map<TroopId, number>();
  /** Opened from the tavern: only the heroes, no soldiers. */
  let heroesOnly = false;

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
  scroll.append(title, garrison, guestsBox, heroesBox, hospital, buildingsBox);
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
    if (march.kind === 'ship') {
      // A caravan from the market to an ally (Р-150): it brings the cargo there, or back when it could not.
      const cargo = bagText(balance, march.loot ?? {});
      if (march.state === 'going') return t`Обоз → замок игрока ${march.targetName ?? ''} ${formatCoords(march.toX, march.toY)}: ${cargo}, ещё ${left}`;
      return cargo ? t`Обоз везёт назад: ${cargo}, ещё ${left}` : t`Обоз возвращается пустым, ещё ${left}`;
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
          ? t('Постройте в городе таверну: герой ведёт войско в поход и усиливает своих воинов, а дома — оборону.')
          : t`Таверна откроется на ${def.unlockCastleLevel} уровне замка: герой ведёт войско и усиливает своих воинов.`,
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
        if (card.hireCost === null) setText(row.text, t`${hero.name} — придёт на ${hero.hallLevel} уровне таверны`);
        else if (!forHire) setText(row.text, t`${hero.name} — можно нанять на ${hero.hallLevel} уровне таверны`);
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
            ? t`Нужна таверна ${next.hallLevel} ур.`
            : t`+${next.pct} % ${t(GEAR_STAT[line.slot]!)} · ${short ? t`не хватает: ${bagText(balance, next.cost)}` : bagText(balance, next.cost)}`,
        );
      }
      const where = card.away ? t('в походе') : t('дома');
      const next =
        card.nextLevelXp === null
          ? t('высший уровень')
          : card.heldBack
            ? t`опыта хватает на большее: улучшите таверну до ${card.level + 1} ур.`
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

  // ---- Tick
  function tick(): void {
    const now = api.now();
    const view = advance(city, balance, now);
    const finished =
      buildOrders(view).length < buildOrders(city).length ||
      researchOrders(view).length < researchOrders(city).length ||
      (city.healing && !view.healing) ||
      Object.keys(city.training ?? {}).length !== Object.keys(view.training ?? {}).length;
    if (finished) {
      // Something finished on the local clock: show it now, then confirm with the server.
      city = view;
      void store.refresh();
    }

    const home = view.troops ?? {};
    const soldiers = armySize(home);
    setText(
      title,
      heroesOnly
        ? t('Таверна: герой ведёт войско в поход и усиливает своих воинов, а дома — оборону.')
        : t('Войско обучают казарма, стрельбище и конюшня. В поход оно уходит с карты.'),
    );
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

    // The tavern shows its heroes; soldiers live in the castle's «Войско» and the training buildings.
    for (const box of [garrison, hospital, buildingsBox]) box.hidden = heroesOnly;
    if (heroesOnly) guestsBox.hidden = true;

    store.poll();
  }

  store.subscribe(() => {
    city = store.view().city;
  });

  return {
    show() {
      root.hidden = false;
      heroesOnly = false;
      tick();
      void store.refresh().then(tick);
      if (!timer) timer = setInterval(tick, 500);
    },
    focus(part) {
      heroesOnly = part === 'heroes';
      tick();
      if (!part || heroesOnly) return void (scroll.scrollTop = 0);
      const target = part === 'hospital' ? hospital : part === 'heroes' ? heroesBox : buildings.get(part)?.head;
      target?.scrollIntoView({ block: 'start' });
    },
    hide() {
      root.hidden = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

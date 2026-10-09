import type { Balance } from '../../../shared/src/balance/types.ts';
import { advance, castleLevel } from '../../../shared/src/city.ts';
import { counted, formatCompact, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { MAP_SIZE } from '../../../shared/src/map/constants.ts';
import { OBJECT, RESOURCE_NODE_TYPES, STRONGHOLD_TYPES, describeTile, isBuildable, tileLevel, tileObject, tileSubtype } from '../../../shared/src/map/tiles.ts';
import { canManage } from '../../../shared/src/alliance.ts';
import { flagReady } from '../../../shared/src/territory.ts';
import { itemCount, teleportItems } from '../../../shared/src/items.ts';
import { teleportTileBlock } from '../../../shared/src/teleport.ts';
import { TELEPORT_REFUSALS } from '../items.ts';
import type { FlagOnMap } from '../../../shared/src/protocol.ts';
import { ZONES, inBounds, zoneAt } from '../../../shared/src/map/zones.ts';
import { armyTravelMs, forecastBattle, forecastHunt, monsterOf, monsterPower } from '../../../shared/src/hunt.ts';
import { bossOf } from '../../../shared/src/boss.ts';
import { monsterGroups, troopGroups } from '../../../shared/src/battle.ts';
import type { BattleGroup } from '../../../shared/src/battle.ts';
import { caravanSlots, cityCaravanCapacity, cityTravelMs, gatherRate, isArmyMarch, isCaravanMarch, nodeCapacity, tileDistance } from '../../../shared/src/march.ts';
import { FORT_NAMES, GATE_TYPES, isGateType } from '../../../shared/src/forts.ts';
import type { FortType } from '../../../shared/src/forts.ts';
import { gateNear } from '../../../shared/src/map/borders.ts';
import { roadBetween } from '../road.ts';
import { forageCapacity } from '../../../shared/src/forage.ts';
import { gatherProgressKey, gatherProgressLines, ownGatherAt } from '../gatherProgress.ts';
import { armyBoost, armyLoadBonus, scoutSlots } from '../../../shared/src/bonus.ts';
import type { LiveMapChange, PublicMarch } from '../../../shared/src/protocol.ts';
import type { ScoutReport } from '../../../shared/src/siege.ts';
import { forecastSiege, isShielded, raidCooldownLeftMs, revealRidden, scoutRoad, scoutTravelMs, shieldLeftMs } from '../../../shared/src/siege.ts';
import { rallyCapacity } from '../../../shared/src/rally.ts';
import { staminaAt, staminaWaitMs } from '../../../shared/src/stamina.ts';
import { marchSizeOf, armyMarchSlots, armyPower, armySize, clampArmy, pickArmy, troopCount } from '../../../shared/src/troops.ts';
import { RESOURCE_IDS, TROOP_IDS } from '../../../shared/src/balance/types.ts';
import type { HeroId, TroopBag, TroopId, TroopType } from '../../../shared/src/balance/types.ts';
import type { CityState } from '../../../shared/src/city.ts';
import { heroesAtHome, suggestHero } from '../../../shared/src/heroes.ts';
import type { BattleHero } from '../../../shared/src/heroes.ts';
import { heroLine, heroNames } from '../heroText.ts';
import { el } from '../dom.ts';
import { avatarEl, isUploaded, paintAvatar } from '../avatars.ts';
import { icon } from '../icons.ts';
import { ApiError } from '../api.ts';
import type { Api } from '../api.ts';
import { clampCamera, minZoom, screenToWorld } from '../camera.ts';
import type { Camera } from '../camera.ts';
import type { ChunkSource } from '../chunkSource.ts';
import { attachInput } from '../input.ts';
import { createMapRenderer } from '../render/mapRenderer.ts';
import { fakeCastleAt } from '../render/sprites.ts';
import type { GameStore } from '../store.ts';
import { STRESS_DURATION_MS, stressCameraAt, summarize } from '../stressTest.ts';
import { t } from '../../../shared/src/i18n.ts';
import { decodeFog } from '../../../shared/src/fog.ts';
import { areaRoute, areaSquare, scoutRoute } from '../../../shared/src/map/route.ts';
import type { Fog } from '../../../shared/src/fog.ts';

/** The world map screen: pan, zoom, tap a tile, send a caravan, find your castle. */

export interface MapScreenOptions {
  /** Element that holds #map, #hud, #info and the map buttons. */
  root: HTMLElement;
  source: ChunkSource;
  seed: number;
  /** Shown in the readout: where the chunks come from. */
  mode: string;
  /** The game behind the map. Without it the screen is the bare map probe. */
  game?: { balance: Balance; api: Api; store: GameStore };
  /** Start with the 150 000 placeholder castles of the density test. */
  showDensity?: boolean;
  /** Told twice a second which tile is in the middle of the screen: the HUD shows it. */
  onView?: (x: number, y: number, zone: string) => void;
  /** The player wants to write to the owner of the castle on the tile (Р-142). */
  onWrite?: (x: number, y: number) => void;
}

export interface MapScreen {
  show(): void;
  hide(): void;
  /** The player is to pick the tile of a teleport (Р-146): the map says how, around the castle. */
  pickTeleport(): void;
}

/** How often the fog behind a riding scout is redrawn. */
const FOG_STEP_MS = 1000;
const HOME_ZOOM = 28;
const SOLDIERS = ['воин', 'воина', 'воинов'] as const;
/** How many soldiers the − and + buttons of the army picker change a troop by. */
const PICK_STEP = 5;
/** How often the map asks again for castles and node states while it is open. */
const STATE_REFRESH_MS = 20_000;
/** Other players' marches are asked for this often while the map is open, and less often after a failure. */
const OTHERS_REFRESH_MS = 5000;
const OTHERS_RETRY_MS = 20_000;
/**
 * With the live channel open the server says which chunks and marches changed (Р-091): the map
 * looks again on its own only this rarely, in case a word was lost. Marches are asked for when
 * told, and when the view leaves the area asked for last, each no more often than its gap.
 */
const LIVE_STATE_REFRESH_MS = 120_000;
const LIVE_OTHERS_REFRESH_MS = 60_000;
const LIVE_OTHERS_GAP_MS = 1000;
/** Told that marches nearby changed, the map asks no more often than this: a busy area costs what polling did, a quiet one nothing. */
const LIVE_OTHERS_TOLD_GAP_MS = 5000;
/** Tiles around the view added to the area of other players' marches asked for. */
const OTHERS_MARGIN = 20;
/** The widest area of other players' marches the server gives in one answer, tiles per side. */
const OTHERS_MAX_SPAN = 149;
/** After a failure the scouts' reports are asked for again no sooner than this. */
const SCOUTS_RETRY_MS = 15_000;

const GATHER_ERRORS: Record<string, string> = {
  fogged: 'Там туман войны: сначала пошлите разведчика',
  not_a_node: 'Здесь нечего собирать',
  resource_locked: 'Этот ресурс откроется с ростом замка',
  no_free_caravan: 'Все обозы в пути',
  already_sent: 'Ваш обоз уже идёт к этой точке',
  node_busy: 'На этой точке уже стоит другой обоз',
  node_depleted: 'Точка исчерпана. Она восстановится позже',
  not_a_monster: 'Здесь некого атаковать',
  no_troops: 'В замке нет войска. Обучите воинов на вкладке «Войско»',
  no_free_march: 'Войско уже в походе',
  bad_army: 'Не получилось отправить такой состав',
  march_size: 'Столько воинов в один поход не уходит',
  no_stamina: 'Не хватает очков действий',
  not_a_castle: 'Здесь нет замка',
  own_castle: 'Это ваш замок',
  shielded: 'Замок под щитом: напасть нельзя',
  cooldown: 'Вы недавно разграбили этот замок: дайте ему передышку',
  ally: 'Это ваш союзник: на своих не нападают',
  not_ally: 'Подкрепление можно послать только союзнику',
  no_room: 'В замке союзника нет места для вашего войска: сколько воинов он примет, решает его посольство',
  already_there: 'Ваше войско уже стоит в этом замке или идёт к нему',
  no_free_scout: 'Все разведчики в пути',
  unreachable: 'Горы и вода закрывают дорогу к этому замку',
  hero_away: 'Этот герой уже в походе. Выберите другого или отправьте войско без героя',
  hero_locked: 'Этот герой ещё не пришёл в таверну',
  unknown_hero: 'Такого героя нет',
  monster_dead: 'Лагерь уже разбит. Он вернётся позже',
  boss_rally_only: 'На босса идут только сбором альянса',
  boss_dead: 'Босс уже повержен. Он вернётся позже',
  fort_ours: 'Этот форт уже за вашим альянсом',
  fort_peace: 'Форт только что взяли: на нём мир, пока хозяин приводит гарнизон',
  fort_far: 'Форт слишком далеко от земли альянса: поставьте знамя ближе',
  gates_shut: 'Все дороги туда закрыты: ворота на пути держит другой альянс',
  network: 'Нет связи с сервером',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
  not_in_alliance: 'Сбор объявляют вместе с альянсом: вступите в альянс',
  no_embassy: 'Сбор объявляют из посольства: постройте его',
  bad_wait: 'Такого времени сбора нет',
};

/** Who the monsters fight as, and who beats them by the triangle of types. */
const COUNTER_HINT: Record<TroopType, string> = {
  infantry: 'Бойцы: пехота. Её сильнее всего бьют лучники',
  archers: 'Бойцы: лучники. Их сильнее всего бьёт кавалерия',
  cavalry: 'Бойцы: кавалерия. Её сильнее всего бьёт пехота',
};

/** Why a banner was not put up or pulled down (Р-087). */
const FLAG_ERRORS: Record<string, string> = {
  not_in_alliance: 'Знамёна ставит альянс: вступите в альянс',
  no_rights: 'Знамёна ставят и сносят глава и офицеры',
  bad_tile: 'Здесь знамя не поставить: нужна ровная пустая клетка вне Тронных земель',
  occupied: 'Клетка уже занята',
  foreign_land: 'Это земля другого альянса',
  too_far: 'Новое знамя должно касаться земли вашего альянса',
  too_many: 'У альянса уже столько знамён, сколько позволяет число участников',
  not_enough_resources: 'Не хватает ресурсов на знамя',
  no_such_flag: 'Этого знамени уже нет',
  fogged: 'Там туман войны: сначала пошлите разведчика',
  network: 'Нет связи с сервером',
  rate_limited: 'Слишком часто. Подождите секунду и повторите',
};

interface InfoAction {
  label: string;
  enabled: boolean;
  run: () => void;
}

export function createMapScreen(options: MapScreenOptions): MapScreen {
  const find = <T extends HTMLElement>(selector: string): T => options.root.querySelector(selector) as T;
  const canvas = find<HTMLCanvasElement>('#map');
  const hud = find<HTMLDivElement>('#hud');
  const info = find<HTMLDivElement>('#info');
  const infoText = find<HTMLDivElement>('#info-text');
  const infoAction = find<HTMLButtonElement>('#info-action');
  const homeButton = find<HTMLButtonElement>('#btn-home');
  const densityButton = find<HTMLButtonElement>('#btn-density');
  const testButton = find<HTMLButtonElement>('#btn-test');

  const game = options.game;
  // A teleport moves the castle (Р-146): the object is kept and its tile rewritten, the renderer shares it.
  const home = game ? { ...game.store.view().position } : null;
  const start = home ?? { x: 80, y: 80 };
  const cam: Camera = { x: start.x + 0.5, y: start.y + 0.5, zoom: home ? HOME_ZOOM : 24, viewW: 1, viewH: 1 };
  let dirty = true;
  let active = false;
  let showDensity = options.showDensity ?? false;
  const requestDraw = (): void => {
    dirty = true;
  };

  /** What the player's scouts saw last: "x:y" of the castle -> the report and its time. */
  const scouted = new Map<string, { at: number; report: ScoutReport }>();
  /** The newest report already looked through; -1 before the first look. */
  let scoutsSeenId = -1;
  let scoutsBusy = false;
  let nextScoutsAt = 0;

  /** Marches of other players around the visible part of the map. */
  let others: PublicMarch[] = [];
  let othersBusy = false;
  let nextOthersAt = 0;
  /** The area other players' marches were last asked for, and when. */
  let othersArea = { x0: 0, y0: 0, x1: -1, y1: -1 };
  let othersAskedAt = -Infinity;

  const renderer = createMapRenderer(canvas, options.source, {
    seed: options.seed,
    onNeedsRedraw: requestDraw,
    state: game ? (cx, cy) => game.api.mapState(cx, cy) : undefined,
    marches: game ? () => ({ list: game.store.view().marches, now: game.store.now() }) : undefined,
    incoming: game ? () => game.store.view().incoming : undefined,
    others: game ? () => others : undefined,
    home: home ?? undefined,
    showDensity,
    balance: game?.balance,
  });

  // The live channel: the chunks and marches the server says changed are asked for again; a
  // reopened channel may have missed something, so everything is.
  game?.store.live.on('map', (data) => {
    const chunks = (data as Partial<LiveMapChange> | null)?.chunks;
    if (Array.isArray(chunks)) renderer.refreshChunks(chunks.filter((key) => Number.isInteger(key)));
  });
  game?.store.live.on('marches', () => {
    nextOthersAt = Math.min(nextOthersAt, othersAskedAt + LIVE_OTHERS_TOLD_GAP_MS);
  });
  game?.store.live.on('open', () => {
    renderer.refreshState();
    nextOthersAt = 0;
    loadFog();
  });

  // ---- The fog of war (Р-106): the server says what the player and his allies have seen.
  let fogBusy = false;
  let fogAgain = false;
  /** The fog as the server last told it; the player's own scouts on the road open more of it meanwhile. */
  let serverFog: Fog | null = null;
  /**
   * What the page has shown open. A scout who arrived turns home before the server's new fog comes
   * in: without this the road he opened would close for that moment. Forgotten when the alliance
   * changes, the one time the fog may really close.
   */
  let shownFog: Fog | null = null;
  let fogShownAt = -Infinity;
  /** Shows the server's fog with the road the player's scouts have ridden since: it clears as they go. */
  function showFogNow(): void {
    if (!game || !serverFog) return;
    const fog = serverFog.slice();
    if (shownFog) for (let i = 0; i < fog.length; i++) fog[i]! |= shownFog[i]!;
    const now = game.store.now();
    for (const march of game.store.view().marches) {
      if (march.kind === 'scout') revealRidden(fog, game.balance, march, now, scoutRoad(options.seed, game.balance, march));
    }
    renderer.setFog(fog);
    shownFog = fog;
    fogShownAt = performance.now();
  }
  function loadFog(): void {
    if (!game) return;
    if (fogBusy) {
      fogAgain = true;
      return;
    }
    fogBusy = true;
    game.api
      .fog()
      .then((answer) => {
        serverFog = decodeFog(answer.cells);
        showFogNow();
        // A tapped tile may have come out of the fog, or gone under it with an ally who left.
        requestDraw();
      })
      .catch((error: unknown) => console.warn('fog load failed', error))
      .finally(() => {
        fogBusy = false;
        if (fogAgain) {
          fogAgain = false;
          loadFog();
        }
      });
  }
  loadFog();
  // A scout opened the fog, or allies came or went: they share what they see.
  game?.store.live.on('fog', loadFog);
  game?.store.live.on('alliance', () => {
    shownFog = null;
    loadFog();
  });

  // A caravan that arrived or came home changes nodes on the map: load them again. With the live
  // channel open the server names the chunks itself.
  let knownMarches = '';
  game?.store.subscribe(() => {
    const at = game.store.view().position;
    if (home && (at.x !== home.x || at.y !== home.y)) {
      home.x = at.x;
      home.y = at.y;
      renderer.refreshState();
      loadFog();
      if (active) jump(home.x + 0.5, home.y + 0.5, Math.max(cam.zoom, HOME_ZOOM));
    }
    const signature = game.store
      .view()
      .marches.map((m) => `${m.id}:${m.state}`)
      .join(',');
    if (signature !== knownMarches) {
      knownMarches = signature;
      if (!game.store.live.connected()) {
        renderer.refreshState();
        // A scout of the player's arrived: without the live channel nobody else says the fog changed.
        loadFog();
      }
    }
  });

  const fit = (): void => {
    if (!active) return;
    cam.viewW = canvas.clientWidth;
    cam.viewH = canvas.clientHeight;
    clampCamera(cam);
    renderer.resize(cam);
    requestDraw();
  };
  window.addEventListener('resize', fit);

  let stressStartedAt: number | null = null;
  let stressIntervals: number[] = [];

  // ---- Info panel: what is on the tapped tile, and the action it offers
  let pendingAction: (() => void) | null = null;
  /** The resource node whose panel is open: it is redrawn when its state changes. */
  let tappedNode: { x: number; y: number; tile: number; castle?: boolean } | null = null;
  let tappedSignature = '';
  infoAction.addEventListener('click', () => pendingAction?.());
  /** A second, quieter action under the main one: scouting a castle. */
  let pendingSecond: (() => void) | null = null;
  const infoSecond = el('button', 'info-second');
  infoSecond.type = 'button';
  infoSecond.hidden = true;
  info.append(infoSecond);
  infoSecond.addEventListener('click', () => pendingSecond?.());
  /** Another player's castle: a private message to its owner (Р-142), in the corner of the panel. */
  let writeTarget: { x: number; y: number } | null = null;
  const infoWrite = el('button', 'info-write');
  infoWrite.type = 'button';
  infoWrite.hidden = true;
  infoWrite.append(icon('i-chat'), el('span', '', t('Написать')));
  info.append(infoWrite);
  infoWrite.addEventListener('click', () => {
    if (writeTarget) options.onWrite?.(writeTarget.x, writeTarget.y);
  });
  /** The owner of the tapped castle: his avatar beside the words (Р-147), and a complaint about a picture of his own. */
  let face: { x: number; y: number; avatar: string | undefined; name: string; mine: boolean } | null = null;
  const infoHead = el('div', 'info-head');
  const infoFace = avatarEl(undefined, '', 'ava-m');
  infoHead.append(infoFace);
  info.insertBefore(infoHead, infoText);
  infoHead.append(infoText);
  const infoReport = el('button', 'link-button info-report', t('Пожаловаться на аватар'));
  infoReport.type = 'button';
  infoReport.hidden = true;
  info.insertBefore(infoReport, infoAction);
  infoReport.addEventListener('click', () => {
    if (!face || !game) return;
    infoReport.disabled = true;
    game.api
      .reportAvatar({ x: face.x, y: face.y })
      .then(() => {
        infoReport.textContent = t('Жалоба отправлена. Спасибо!');
      })
      .catch(() => {
        infoReport.disabled = false;
        infoReport.textContent = t('Не получилось отправить');
      });
  });

  // ---- The army picker: which soldiers go on the march. Lives inside the info panel.
  const pickerToggle = el('button', 'link-button', t('Состав войска'));
  pickerToggle.type = 'button';
  const pickerBox = el('div', 'picker');
  // The quiet buttons of the panel stand in one row: who goes, and who leads.
  const infoLinks = el('div', 'info-links');
  infoLinks.append(pickerToggle);
  info.insertBefore(infoLinks, infoAction);
  info.insertBefore(pickerBox, infoAction);
  /** The army the player picked for the open camp panel. Null = the strongest soldiers, as the server would pick. */
  let pickedArmy: TroopBag | null = null;
  let pickerOpen = false;
  /** Rebuilds the open camp panel after the pick changed. */
  let repaintCamp: (() => void) | null = null;
  pickerToggle.addEventListener('click', () => {
    pickerOpen = !pickerOpen;
    repaintCamp?.();
  });

  // ---- The hero who leads the army. Undefined = the one the game suggests; null = nobody.
  let pickedHero: HeroId | null | undefined = undefined;
  const heroToggle = el('button', 'link-button', t('Сменить героя'));
  heroToggle.type = 'button';
  heroToggle.hidden = true;
  infoLinks.append(heroToggle);
  /** What the next press of the button picks: the heroes at home in turn, then nobody. */
  let nextHero: HeroId | null = null;
  heroToggle.addEventListener('click', () => {
    pickedHero = nextHero;
    repaintCamp?.();
  });

  // ---- A rally instead of an attack: the army waits for the allies, then all march together.
  let rallyMode = false;
  /** How many minutes the rally waits: an index into the balance table's choices. */
  let rallyWaitIndex = 1;
  const rallyToggle = el('button', 'link-button', t('Сбор альянса'));
  rallyToggle.type = 'button';
  rallyToggle.hidden = true;
  const waitToggle = el('button', 'link-button');
  waitToggle.type = 'button';
  waitToggle.hidden = true;
  infoLinks.append(rallyToggle, waitToggle);
  rallyToggle.addEventListener('click', () => {
    rallyMode = !rallyMode;
    repaintCamp?.();
  });
  waitToggle.addEventListener('click', () => {
    rallyWaitIndex++;
    repaintCamp?.();
  });

  /** The hero who would lead this army right now, and what the button offers instead. */
  function leaderOf(balance: Balance, city: CityState, army: TroopBag): { led: BattleHero | null; home: BattleHero[] } {
    const home = heroesAtHome(city, balance);
    const wanted = pickedHero === undefined || (pickedHero !== null && !home.some((h) => h.id === pickedHero)) ? suggestHero(city, balance, army) : pickedHero;
    const led = home.find((h) => h.id === wanted) ?? null;
    const options: (HeroId | null)[] = [...home.map((h) => h.id), null];
    nextHero = options[(options.indexOf(led ? led.id : null) + 1) % options.length] ?? null;
    // The button says what a press does.
    heroToggle.textContent = !led ? t('Взять героя') : nextHero === null ? t('Идти без героя') : t('Другой герой');
    return { led, home };
  }

  /** Fills the picker with one row per troop in the castle. `army` is what goes right now. */
  function renderPicker(balance: Balance, available: TroopBag, army: TroopBag, marchSize: number): void {
    pickerBox.textContent = '';
    const room = marchSize - armySize(army);
    for (const id of TROOP_IDS) {
      const have = troopCount(available, id);
      if (have <= 0) continue;
      const going = troopCount(army, id);
      const row = el('div', 'picker-row');
      const minus = el('button', 'step-button', '−');
      const plus = el('button', 'step-button', '+');
      minus.type = 'button';
      plus.type = 'button';
      minus.disabled = going <= 0;
      plus.disabled = going >= have || room <= 0;
      // The buttons walk over round numbers and stop at what the castle has and the march holds.
      const set = (id: TroopId, count: number): void => {
        pickedArmy = { ...army, [id]: Math.max(0, Math.min(count, have, going + room)) };
        repaintCamp?.();
      };
      minus.addEventListener('click', () => set(id, going % PICK_STEP === 0 ? going - PICK_STEP : going - (going % PICK_STEP)));
      plus.addEventListener('click', () => set(id, going - (going % PICK_STEP) + PICK_STEP));
      row.append(el('span', 'picker-name', balance.troops[id].name), minus, el('span', 'picker-count', t`${going} из ${have}`), plus);
      pickerBox.append(row);
    }
    const reset = el('button', 'link-button', t('Сильнейшие'));
    reset.type = 'button';
    reset.addEventListener('click', () => {
      pickedArmy = null;
      repaintCamp?.();
    });
    pickerBox.append(reset);
  }

  function showInfo(text: string, action?: InfoAction, second?: InfoAction): void {
    infoFace.hidden = !face;
    if (face) paintAvatar(infoFace, face.avatar, face.name);
    infoReport.hidden = !face || face.mine || !game || !isUploaded(face.avatar);
    infoWrite.hidden = !writeTarget || !options.onWrite;
    info.classList.toggle('info-has-write', !infoWrite.hidden);
    infoSecond.hidden = !second;
    pendingSecond = second ? second.run : null;
    if (second) {
      infoSecond.textContent = second.label;
      infoSecond.disabled = !second.enabled;
    }
    pickerToggle.hidden = true;
    pickerBox.hidden = true;
    heroToggle.hidden = true;
    rallyToggle.hidden = true;
    waitToggle.hidden = true;
    repaintCamp = null;
    infoText.textContent = text;
    infoAction.hidden = !action;
    if (action) {
      infoAction.textContent = action.label;
      infoAction.disabled = !action.enabled;
      pendingAction = action.run;
    } else {
      pendingAction = null;
    }
    info.hidden = false;
  }

  /** Everything the node panel depends on; a change means the panel is out of date. */
  function nodeSignature(x: number, y: number): string {
    const state = renderer.nodeAt(x, y);
    const view = game?.store.view();
    const marches = view ? view.marches.map((m) => `${m.id}${m.state}`).join() : '';
    // The army that would march right now: it changes when a training ends or soldiers come home.
    const city = view
      ? JSON.stringify([
          view.city.buildings.castle,
          view.city.research,
          pickArmy(advance(view.city, game!.balance, game!.store.now()), game!.balance),
          view.city.buildings.heroHall,
          view.city.heroes,
        ])
      : '';
    const dead = renderer.isMonsterDead(x, y);
    const boss = renderer.bossAt(x, y);
    const bossState = boss ? `${boss.left}:${boss.backAt === null ? '' : Math.ceil((boss.backAt - (game?.store.now() ?? 0)) / 60_000)}` : 'whole';
    const fort = renderer.fortAt(x, y);
    const fortState = fort ? `${fort.tag}:${fort.guards}:${fort.room ?? ''}:${fort.peaceUntil === null ? '' : Math.ceil((fort.peaceUntil - (game?.store.now() ?? 0)) / 60_000)}` : '';
    // Whole action points and whole minutes of waiting: the camp panel shows both.
    let rested = '';
    if (view) {
      const { balance, store } = game!;
      const now = store.now();
      const points = Math.floor(staminaAt(view.city, balance, now));
      const wait = Math.ceil(staminaWaitMs(view.city, balance, balance.stamina.huntCost, now) / 60_000);
      rested = `${points}:${wait}:${JSON.stringify(advance(view.city, balance, now).troops)}`;
    }
    const castle = renderer.castleAt(x, y);
    const siege = castle
      ? [
          castle.level,
          castle.shielded,
          castle.tag,
          castle.ally,
          castle.guardRoom,
          view ? Math.ceil(shieldLeftMs(view.city, game!.balance, game!.store.now()) / 60_000) : 0,
          view ? Math.ceil(raidCooldownLeftMs(view.city, x, y, game!.store.now()) / 60_000) : 0,
          // The alarm in the panel of one's own castle counts down by the second.
          view && castle.mine ? view.incoming.map((a) => Math.ceil((a.arriveAt - game!.store.now()) / 1000)).join() : '',
          // What the scout saw, and how many minutes ago.
          scouted.has(`${x}:${y}`) ? Math.floor((game!.store.now() - scouted.get(`${x}:${y}`)!.at) / 60_000) : 'unseen',
        ].join(':')
      : '';
    const alliance = view?.alliance ? `${view.alliance.centerLevel}` : 'none';
    // The own caravan or army on the node: its load and time left change by the second.
    const gathering = view ? gatherProgressKey(game!.balance, ownGatherAt(view.marches, x, y), game!.store.now()) : '';
    return `${state ? `${state.remaining}:${state.busy}:${state.depleted}` : 'full'}|${dead}|${bossState}|${fortState}|${alliance}|${marches}|${city}|${rested}|${siege}|${gathering}`;
  }

  /** The panel for a resource node: what a caravan would bring and how long the trip takes. */
  function showNode(x: number, y: number, tile: number): void {
    if (!game || !home) return;
    const resource = RESOURCE_NODE_TYPES[tileSubtype(tile)] ?? 'food';
    const level = tileLevel(tile);
    const { balance, store, api } = game;
    const view = store.view();
    // The city as it is right now: a castle level or a research may have finished since the last answer.
    const city = advance(view.city, balance, store.now());
    const castle = castleLevel(city);
    const state = renderer.nodeAt(x, y);
    const remaining = state ? state.remaining : nodeCapacity(balance, level);
    const travel = cityTravelMs(balance, city, wayTo(x, y));
    const load = Math.min(cityCaravanCapacity(balance, city), remaining);
    const resourceName = balance.resources[resource].name.toLowerCase();
    const freeCaravans = caravanSlots(balance, castle) - view.marches.filter(isCaravanMarch).length;

    tappedSignature = nodeSignature(x, y);
    const lines = [
      `${describeTile(tile)} · ${formatCoords(x, y)}`,
      state?.depleted
        ? t('Точка исчерпана и восстановится позже')
        : t`Запас ${formatCompact(remaining)} · дорога ${formatDuration(travel)} в одну сторону`,
    ];
    // The player's own caravan or army here: whose it is, how much is loaded and how long is left.
    const own = ownGatherAt(view.marches, x, y);
    if (own) lines.push(...gatherProgressLines(balance, own, store.now()));
    else if (state?.busy) lines.push(t('Здесь собирает другой игрок'));
    let label = t`Отправить обоз: ${resourceName} +${formatCompact(load)}`;
    let enabled = true;
    const unlockAt = balance.resources[resource].unlockCastleLevel;
    const ownOnTheWay = view.marches.some((m) => m.toX === x && m.toY === y && m.state !== 'returning');
    if (castle < unlockAt) {
      label = t`Нужен замок ${unlockAt} уровня`;
      enabled = false;
    } else if (ownOnTheWay) {
      label = t('Ваш обоз или войско уже здесь или в пути сюда');
      enabled = false;
    } else if (state?.depleted) {
      label = t('Точка исчерпана');
      enabled = false;
    } else if (state?.busy) {
      label = t('Точка занята');
      enabled = false;
    } else if (freeCaravans <= 0) {
      label = t('Все обозы в пути');
      enabled = false;
    }

    // The second way (А-10): an army gathers too, slower than a caravan, in an army slot.
    const open = castle >= unlockAt && !ownOnTheWay && !state?.depleted && !state?.busy;
    const center = view.alliance?.centerLevel ?? 0;
    const marchSize = marchSizeOf(city, balance, center);
    const army = pickedArmy ? clampArmy(balance, pickedArmy, city.troops, marchSize) : pickArmy(city, balance, center);
    const soldiers = armySize(army);
    let forage: InfoAction | undefined;
    let canPick = false;
    let heroesHome = 0;
    let leading: HeroId | undefined;
    if (open) {
      let forageLabel = '';
      let forageEnabled = false;
      if (armySize(city.troops) === 0) {
        forageLabel = view.marches.some(isArmyMarch) ? t('Войско в походе') : t('Нет войска: обучите воинов');
      } else if (view.marches.filter(isArmyMarch).length >= armyMarchSlots(balance, city)) {
        forageLabel = t('Войско уже в походе');
      } else if (soldiers === 0) {
        canPick = true;
        forageLabel = t('Выберите воинов');
      } else {
        canPick = true;
        const leader = leaderOf(balance, city, army);
        heroesHome = leader.home.length;
        leading = leader.led?.id;
        const carry = Math.min(forageCapacity(balance, army, leader.led, armyLoadBonus(city, balance)), remaining);
        const walk = armyTravelMs(balance, city, army, wayTo(x, y), leader.led);
        lines.push(
          t`Войском: ${counted(soldiers, SOLDIERS)} унесут ${formatCompact(carry)} · дорога ${formatDuration(walk)} · грузят ${formatCompact(gatherRate(balance, 'forage', level))} в час`,
        );
        if (heroesHome > 0) lines.push(leader.led ? t`Во главе: ${heroLine(balance, leader.led)}` : t('Войско идёт без героя'));
        lines.push(t`Обоз грузит ${formatCompact(gatherRate(balance, 'gather', level))} в час: он выгоднее, войско — когда обозы заняты`);
        forageLabel = t`Собрать войском: +${formatCompact(carry)}`;
        forageEnabled = true;
      }
      const sending = pickedArmy ? army : undefined;
      forage = {
        label: forageLabel,
        enabled: forageEnabled,
        run: () => {
          tappedNode = null;
          infoSecond.disabled = true;
          store
            .run(() => api.forage(x, y, sending, leading))
            .then(() => {
              showInfo(t`Войско вышло к точке ${formatCoords(x, y)}. Следите за ним на вкладке «Войско».`);
              renderer.setSelected(null);
            })
            .catch((error: unknown) => {
              const code = error instanceof ApiError ? error.code : 'network';
              showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить войско'));
              void store.refresh();
              renderer.refreshStateAt(x, y);
            })
            .finally(requestDraw);
        },
      };
    }

    // The own caravan or army can be called home right from its node.
    if (own) {
      showInfo(lines.join('\n'), {
        label: t('Вернуть домой'),
        enabled: true,
        run: () => {
          infoAction.disabled = true;
          store
            .run(() => api.recall(own.id))
            .catch(() => showInfo(t('Не получилось вернуть: попробуйте ещё раз')))
            .finally(requestDraw);
        },
      });
      return;
    }
    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => api.gather(x, y))
          .then(() => {
            showInfo(t`Обоз вышел к точке ${formatCoords(x, y)}. Следите за ним в городе, в разделе «Обозы».`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить обоз'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    }, forage);
    // showInfo hides the picker; the node panel brings it back for the army that would gather.
    if (canPick) {
      repaintCamp = () => showNode(x, y, tile);
      heroToggle.hidden = heroesHome === 0;
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  /** The cost of a banner as the panel writes it: "дерево 50K, камень 50K". */
  function flagPrice(balance: Balance): string {
    return RESOURCE_IDS.filter((id) => (balance.territory.flagCost[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(balance.territory.flagCost[id] ?? 0)}`)
      .join(', ');
  }

  /** Runs a banner action of the alliance; the land is drawn again from the server's answer. */
  function flagAction(action: string, body: Record<string, unknown>, done: string, x: number, y: number): void {
    if (!game) return;
    infoAction.disabled = true;
    game.api
      .allianceAct(action, body)
      .then(() => {
        showInfo(done);
        void game.store.refresh();
      })
      .catch((error: unknown) => {
        const code = error instanceof ApiError ? error.code : 'network';
        showInfo(t(FLAG_ERRORS[code] ?? 'Не получилось'));
      })
      .finally(() => {
        // A banner paints the chunks around it too.
        renderer.refreshState();
        renderer.setSelected({ x, y });
        requestDraw();
      });
  }

  /** The panel for a banner of an alliance: whose it is, whether it is built, and the officer's button to pull it down. */
  function showFlag(x: number, y: number, flag: FlagOnMap): void {
    const lines = [t`Знамя альянса [${flag.tag}] · ${formatCoords(x, y)}`];
    const now = game ? game.store.now() : Date.now();
    if (!flagReady(flag, now)) lines.push(t`Строится: ещё ${formatDuration(flag.readyAt - now)}. Пока оно не закрашивает землю.`);
    const mine = game?.store.view().alliance ?? null;
    if (flag.ours && game) {
      lines.push(t`Земля вашего альянса: марши по ней на ${game.balance.territory.speedBonusPct} % быстрее.`);
    }
    if (!flag.ours || !mine || !canManage(mine.rank)) return showInfo(lines.join('\n'));
    // Pulling down cannot be undone: the button asks once more.
    showInfo(lines.join('\n'), {
      label: t('Снести знамя'),
      enabled: true,
      run: () =>
        showInfo(lines.join('\n'), {
          label: t('Точно снести?'),
          enabled: true,
          run: () => flagAction('flag/remove', { id: flag.id }, t('Знамя снесено'), x, y),
        }),
    });
  }

  /** The panel for an empty tile: whose land it is, and the officer's button to put up a banner. */
  function showGround(x: number, y: number, tile: number): void {
    const zone = zoneAt(x, y);
    const lines = [`${describeTile(tile)} · ${formatCoords(x, y)} · ${t(ZONES[zone].name)}`];
    const land = renderer.landAt(x, y);
    if (land) lines.push(land.ours ? t`Земля вашего альянса [${land.tag}]` : t`Земля альянса [${land.tag}]`);
    const mine = game?.store.view().alliance ?? null;
    const teleport = teleportAction(x, y, tile, lines);
    if (!game || !mine || !canManage(mine.rank) || zone === 'throne' || !isBuildable(tile) || (land && !land.ours)) {
      return showInfo(lines.join('\n'), teleport);
    }
    const balance = game.balance;
    lines.push(
      t`Знамя: ${flagPrice(balance)}, строится ${formatDuration(balance.territory.flagBuildSec * 1000)}. Закрашивает землю ${2 * balance.territory.flagRadius + 1}×${2 * balance.territory.flagRadius + 1} клеток вокруг себя.`,
    );
    const city = advance(game.store.view().city, balance, game.store.now());
    const enough = RESOURCE_IDS.every((id) => city.resources[id] >= (balance.territory.flagCost[id] ?? 0));
    showInfo(lines.join('\n'), {
      label: enough ? t('Поставить знамя') : t('Не хватает ресурсов'),
      enabled: enough,
      run: () => flagAction('flag', { x, y }, t`Знамя ставится на ${formatCoords(x, y)}`, x, y),
    }, teleport);
  }

  /**
   * The button that moves the castle to an empty tile with a teleport (Р-146), when the player has one
   * and the tile can take a castle; why not, in a line, when the tile cannot. Asks once more: the move is
   * the item. The server checks it all again.
   */
  function teleportAction(x: number, y: number, tile: number, lines: string[]): InfoAction | undefined {
    if (!game || !home) return undefined;
    const { balance, store, api } = game;
    const item = teleportItems(balance).find((entry) => entry.teleport === 'target');
    if (!item || itemCount(store.view().city, item.id) === 0 || !isBuildable(tile)) return undefined;
    const land = renderer.landAt(x, y);
    const block = teleportTileBlock({
      x,
      y,
      from: home,
      tile,
      occupied: false,
      landOwner: land && !land.ours ? -1 : null,
      allianceId: store.view().alliance?.id ?? null,
      // A tile of the castle's own zone is open to it, whatever its level asks there.
      castleLevel: zoneAt(x, y) === zoneAt(home.x, home.y) ? Number.MAX_SAFE_INTEGER : castleLevel(store.view().city),
      reachable: roadTo(x, y) !== null,
    });
    if (block) {
      lines.push(t(TELEPORT_REFUSALS[block] ?? 'Сюда замок не перенести.'));
      return undefined;
    }
    const move = (): void => {
      infoAction.disabled = true;
      infoSecond.disabled = true;
      store
        .run(() => api.teleport(item.id, x, y))
        .then(() => showInfo(t`Замок перенесён на ${formatCoords(x, y)}.`))
        .catch((error: unknown) => {
          const code = error instanceof ApiError ? error.code : '';
          showInfo(t(TELEPORT_REFUSALS[code] ?? 'Не получилось. Попробуйте ещё раз.'));
        });
    };
    const label = t('Перенести замок сюда');
    return {
      label,
      enabled: true,
      run: () => showInfo(`${lines.join('\n')}\n${t('Замок переедет вместе со всем, что в нём. Перенести?')}`, { label: t('Точно перенести?'), enabled: true, run: move }),
    };
  }

  /** The panel for a monster camp: how strong it is, what it gives, and what the player's army looks like next to it. */
  function showMonster(x: number, y: number, tile: number): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const city = advance(view.city, balance, store.now());
    const level = tileLevel(tile);
    const monster = monsterOf(balance, level, tileSubtype(tile));
    const center = view.alliance?.centerLevel ?? 0;
    const marchSize = marchSizeOf(city, balance, center);
    const army = pickedArmy ? clampArmy(balance, pickedArmy, city.troops, marchSize) : pickArmy(city, balance, center);
    const soldiers = armySize(army);
    const inCastle = armySize(city.troops);
    const cost = balance.stamina.huntCost;
    const points = staminaAt(city, balance, store.now());
    const dead = renderer.isMonsterDead(x, y);
    const onTheWay = view.marches.filter(isArmyMarch);
    const reward = RESOURCE_IDS.filter((id) => (monster.reward[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(monster.reward[id] ?? 0)}`)
      .join(', ');
    tappedSignature = nodeSignature(x, y);

    const lines = [t`${monster.name}, ур. ${level} · ${formatCoords(x, y)}`];
    if (dead) {
      lines.push(t('Лагерь разбит и вернётся позже'));
      return showInfo(lines.join('\n'));
    }
    lines.push(t`Сила лагеря ${formatCompact(monsterPower(balance, monster))} · награда: ${reward}`);
    lines.push(t(COUNTER_HINT[monster.type]));
    let label = '';
    let enabled = false;
    let canPick = false;
    let led: BattleHero | null = null;
    let heroesHome = 0;
    if (inCastle === 0) {
      label = onTheWay.length > 0 ? t('Войско в походе') : t('Нет войска: обучите воинов');
    } else if (onTheWay.length >= armyMarchSlots(balance, city)) {
      label = t('Войско уже в походе');
    } else if (points < cost) {
      const wait = formatDuration(staminaWaitMs(city, balance, cost, store.now()));
      lines.push(t`Очки действий: ${Math.floor(points)} из ${balance.stamina.max}, поход стоит ${cost}. Хватит через ${wait}`);
      label = t('Не хватает очков действий');
    } else if (soldiers === 0) {
      canPick = true;
      lines.push(t('В поход никто не выбран'));
      label = t('Выберите воинов');
    } else {
      canPick = true;
      const leader = leaderOf(balance, city, army);
      led = leader.led;
      // A hero with the speed skill shortens the way.
      const travel = armyTravelMs(balance, city, army, wayTo(x, y), led);
      const power = armyPower(balance, army);
      lines.push(t`Ваше войско: ${counted(soldiers, SOLDIERS)}, сила ${formatCompact(power)} · дорога ${formatDuration(travel)}`);
      heroesHome = leader.home.length;
      if (heroesHome > 0) lines.push(led ? t`Во главе: ${heroLine(balance, led)}` : t('Войско идёт без героя'));
      // The forecast plays the real battle rules, so it knows that archers cut infantry down.
      const forecast = forecastHunt(balance, army, monster, led, armyBoost(city, balance).troops);
      if (forecast.verdict === 'win') {
        lines.push(forecast.losses > 0 ? t`Прогноз: победа, потери около ${forecast.losses}` : t('Прогноз: победа без потерь'));
      } else if (forecast.verdict === 'risky') {
        lines.push(t`Прогноз: исход неясен, потери около ${forecast.losses}`);
      } else {
        lines.push(t('Прогноз: поражение. Этот лагерь вашему войску не по силам'));
      }
      lines.push(t`Очки действий: ${Math.floor(points)} из ${balance.stamina.max}, поход стоит ${cost}`);
      label = t`Атаковать: ${counted(soldiers, SOLDIERS)}`;
      enabled = true;
    }
    const sending = pickedArmy ? army : undefined;
    const leading = led?.id;

    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => api.hunt(x, y, sending, leading))
          .then(() => {
            showInfo(t`Войско вышло к лагерю ${formatCoords(x, y)}. Отчёт о бое появится на вкладке «Войско».`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить войско'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    });
    // showInfo hides the picker; the camp panel brings it back when there is something to pick from.
    if (canPick) {
      repaintCamp = () => showMonster(x, y, tile);
      heroToggle.hidden = heroesHome === 0;
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  /**
   * The panel for a boss: how much of it is left, what it gives, and a rally of the alliance on it.
   * Nobody goes against a boss alone.
   */
  function showBoss(x: number, y: number, tile: number): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const now = store.now();
    const city = advance(view.city, balance, now);
    const level = tileLevel(tile);
    const boss = bossOf(balance, level);
    const state = renderer.bossAt(x, y);
    const left = state ? state.left : boss.count;
    tappedSignature = nodeSignature(x, y);

    const lines = [t`Босс «${boss.name}», ур. ${level} · ${formatCoords(x, y)}`];
    if (state && state.left <= 0) {
      lines.push(state.backAt ? t`Босс повержен и вернётся через ${formatDuration(Math.max(0, state.backAt - now))}` : t('Босс повержен и вернётся позже'));
      return showInfo(lines.join('\n'));
    }
    const reward = RESOURCE_IDS.filter((id) => (boss.reward[id] ?? 0) > 0)
      .map((id) => `${balance.resources[id].name.toLowerCase()} ${formatCompact(boss.reward[id] ?? 0)}`)
      .join(', ');
    const wounded = { ...boss, count: left };
    lines.push(
      left < boss.count
        ? t`Ранен: осталось ${formatCompact(left)} из ${formatCompact(boss.count)} бойцов, сила ${formatCompact(monsterPower(balance, wounded))}. Без новых ударов исцелится`
        : t`Сила босса ${formatCompact(monsterPower(balance, boss))} · бойцов ${formatCompact(boss.count)}`,
    );
    lines.push(t(COUNTER_HINT[boss.type]));
    lines.push(t`Добыча: ${reward}. Трофеи альянсу: ${boss.trophies}`);
    lines.push(t('На босса идут только сбором альянса. Урон остаётся: следующий сбор бьёт то, что осталось'));

    offerRally(x, y, lines, monsterGroups(wounded), t`Сбор на босса «${boss.name}» объявлен: союзники увидят его на вкладке «Альянс».`, () => showBoss(x, y, tile));
  }

  /**
   * The rally part of a panel: the army that goes, its hero, the forecast against `enemy` (none when
   * the defenders are not known) and the button that calls the rally. `called` is said once it is.
   */
  function offerRally(x: number, y: number, lines: string[], enemy: BattleGroup[] | null, called: string, repaint: () => void): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const city = advance(view.city, balance, store.now());
    const gathers = view.alliance ? rallyCapacity(balance, city) : 0;
    const center = view.alliance?.centerLevel ?? 0;
    const waits = balance.alliance.rallyWaitMinutes;
    const wait = waits[rallyWaitIndex % waits.length]!;
    const marchSize = Math.min(gathers, marchSizeOf(city, balance, center));
    const army = clampArmy(balance, pickedArmy ?? pickArmy(city, balance, center), city.troops, marchSize);
    const soldiers = armySize(army);
    const onTheWay = view.marches.filter(isArmyMarch);
    let label = '';
    let enabled = false;
    let canPick = false;
    let led: BattleHero | null = null;
    let heroesHome = 0;
    if (!view.alliance) {
      label = t('Сбор объявляют вместе с альянсом');
    } else if (gathers <= 0) {
      label = t('Сбор объявляют из посольства: постройте его');
    } else if (armySize(city.troops) === 0) {
      label = onTheWay.length > 0 ? t('Войско в походе') : t('Нет войска: обучите воинов');
    } else if (onTheWay.length >= armyMarchSlots(balance, city)) {
      label = t('Войско уже в походе');
    } else if (soldiers === 0) {
      canPick = true;
      lines.push(t('В поход никто не выбран'));
      label = t('Выберите воинов');
    } else {
      canPick = true;
      const travel = armyTravelMs(balance, city, army, wayTo(x, y));
      lines.push(t`Ваше войско: ${counted(soldiers, SOLDIERS)}, сила ${formatCompact(armyPower(balance, army))} · дорога ${formatDuration(travel)}`);
      const leader = leaderOf(balance, city, army);
      led = leader.led;
      heroesHome = leader.home.length;
      if (heroesHome > 0) lines.push(led ? t`Во главе сбора: ${heroLine(balance, led)}` : t('Сбор идёт без героя'));
      // The forecast is for the caller's own army: every ally who joins makes the rally stronger.
      const forecast = enemy ? forecastBattle(balance, army, enemy, led, armyBoost(city, balance).troops) : null;
      if (forecast?.verdict === 'win') lines.push(t('Прогноз: ваше войско справится и одно'));
      else if (forecast?.verdict === 'risky') lines.push(t('Прогноз: одному войску исход неясен, позовите союзников'));
      else if (forecast) lines.push(t('Прогноз: одному войску не одолеть. Союзники присоединятся на вкладке «Альянс»'));
      lines.push(t`Сбор: союзники присоединятся за ${wait} мин. Сбор вместит до ${counted(gathers, SOLDIERS)}`);
      label = t`Объявить сбор: ${counted(soldiers, SOLDIERS)}`;
      enabled = true;
    }
    const leading = led?.id;
    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => api.callRally(x, y, wait, army, leading))
          .then(() => {
            showInfo(`${called} ${t`Выступление через ${wait} мин.`}`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось объявить сбор'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    });
    if (canPick) {
      repaintCamp = repaint;
      heroToggle.hidden = heroesHome === 0;
      waitToggle.hidden = false;
      waitToggle.textContent = t`Ждать: ${wait} мин`;
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  /**
   * The length of the road from the castle to (x, y) through the gates open to the player (Р-128);
   * null when every way passes a gate another alliance holds.
   */
  function roadTo(x: number, y: number): number | null {
    if (!game || !home) return null;
    return roadBetween(home, { x, y }, game.store.view().shutGates);
  }

  /** How long the way there is for the panels: by the road, or straight when every road is shut (the panel says so first). */
  function wayTo(x: number, y: number): number {
    return roadTo(x, y) ?? (home ? tileDistance(home.x, home.y, x, y) : 0);
  }

  /** Every road to the tile passes a gate another alliance holds: the panel says so and offers nothing. */
  function closedOff(x: number, y: number): boolean {
    if (!game || !home || (home.x === x && home.y === y) || roadTo(x, y) !== null) return false;
    showInfo(`${formatCoords(x, y)}\n${t('Все дороги туда закрыты: ворота на пути держит другой альянс. Возьмите их сбором своего альянса')}`);
    return true;
  }

  /** The fort, fortress or gate a tile belongs to: a gate is known by any tile of it (Р-128). Null for a stronghold of the seasons. */
  function fortPlace(x: number, y: number, tile: number): { x: number; y: number; type: FortType } | null {
    if (tileObject(tile) === OBJECT.gate) {
      const gate = gateNear(x, y);
      return gate ? { x: gate.x, y: gate.y, type: GATE_TYPES[gate.zone] } : null;
    }
    const type = STRONGHOLD_TYPES[tileSubtype(tile)];
    return tileObject(tile) === OBJECT.stronghold && (type === 'fort' || type === 'fortress') ? { x, y, type } : null;
  }

  /**
   * The panel for a fort, a fortress (Р-088) or a gate (Р-128): who holds it, what it gives, and a
   * rally on it, or guards for it when the player's alliance holds it. False for a stronghold of the seasons.
   */
  function showFort(tx: number, ty: number, tile: number): boolean {
    const place = fortPlace(tx, ty, tile);
    if (!game || !home || !place) return false;
    const { x, y, type } = place;
    const { balance, store } = game;
    const now = store.now();
    const def = balance.forts[type];
    const state = renderer.fortAt(x, y);
    const name = t(FORT_NAMES[type]);
    const gate = isGateType(type);
    tappedSignature = nodeSignature(x, y);
    const side = def.radius * 2 + 1;
    const lines = [`${name} · ${formatCoords(x, y)}`];
    if (gate) {
      lines.push(t('Через ворота идут войска и обозы: хребет между землями иначе не перейти'));
      lines.push(t`Ворота, которые держит альянс, закрыты для войск и обозов других альянсов, а земля вокруг — ${side}×${side} клеток — становится землёй альянса`);
    } else {
      lines.push(t`Пока альянс держит это место, добыча всех участников растёт на ${def.productionPct} % (от всех фортов не больше ${balance.forts.productionCapPct} %), а земля вокруг — ${side}×${side} клеток — становится землёй альянса`);
    }
    if (state?.peaceUntil) lines.push(t`Мир после захвата: напасть можно через ${formatDuration(Math.max(0, state.peaceUntil - now))}`);
    if (state?.ours) {
      lines.push(gate ? t('Держит ваш альянс: ворота открыты только для своих') : t('Держит ваш альянс'));
      showFortGuard(x, y, tile, type, name, state.room ?? 0, lines);
      return true;
    }
    let enemy: BattleGroup[] | null = null;
    if (state?.tag) {
      if (gate) lines.push(t`Ворота закрыты: их держит альянс [${state.tag}]`);
      lines.push(t`Держит альянс [${state.tag}]. Сколько воинов в гарнизоне, знают только они`);
    } else {
      const whole = armySize(def.guards);
      const guards = state ? state.guards : whole;
      // The garrison thins out evenly: its strength is told by the share that is left.
      lines.push(
        guards < whole
          ? t`Ничей. Гарнизон чудовищ поредел: ${formatCompact(guards)} из ${formatCompact(whole)} воинов, и он не восстанавливается`
          : t`Ничей. Гарнизон чудовищ: ${formatCompact(whole)} воинов, сила ${formatCompact(armyPower(balance, def.guards))}`,
      );
      if (guards > 0) {
        const scaled: TroopBag = {};
        for (const id of TROOP_IDS) {
          const count = Math.round((troopCount(def.guards, id) * guards) / whole);
          if (count > 0) scaled[id] = count;
        }
        enemy = troopGroups(balance, scaled);
      }
    }
    lines.push(
      gate
        ? t`Ворота берут сбором альянса с подступов: не дальше ${balance.forts.reachTiles} клеток от земли альянса`
        : t`Форты берут сбором альянса с подступов: не дальше ${balance.forts.reachTiles} клеток от земли альянса`,
    );
    if (state?.peaceUntil) return (showInfo(lines.join('\n')), true);
    offerRally(x, y, lines, enemy, t`Сбор объявлен: ${name} ${formatCoords(x, y)}. Союзники увидят его на вкладке «Альянс».`, () => showFort(tx, ty, tile));
    return true;
  }

  /** The guards of a fort the player's alliance holds: an army may go there to stand in it. */
  function showFortGuard(x: number, y: number, tile: number, type: FortType, name: string, room: number, lines: string[]): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const city = advance(view.city, balance, store.now());
    const mine = view.marches.find((m) => m.kind === 'reinforce' && m.toX === x && m.toY === y && m.state !== 'returning');
    if (mine) {
      const guard = counted(armySize(mine.troops ?? {}), SOLDIERS);
      lines.push(
        mine.state === 'stationed'
          ? t`Ваши воины стоят в гарнизоне: ${guard}. Вернуть их можно на вкладке «Войско»`
          : t`Ваши воины идут в гарнизон: ${guard}, ещё ${formatDuration(Math.max(0, mine.arriveAt - store.now()))}`,
      );
      return showInfo(lines.join('\n'));
    }
    if (room <= 0) {
      lines.push(t`Гарнизон полон: в нём ${counted(balance.forts[type].capacity, SOLDIERS)}`);
      return showInfo(lines.join('\n'));
    }
    const center = view.alliance?.centerLevel ?? 0;
    const marchSize = Math.min(marchSizeOf(city, balance, center), room);
    const army = clampArmy(balance, pickedArmy ?? pickArmy(city, balance, center), city.troops, marchSize);
    const soldiers = armySize(army);
    const onTheWay = view.marches.filter(isArmyMarch);
    let label = '';
    let enabled = false;
    let canPick = false;
    lines.push(t`В гарнизоне есть место: ещё ${counted(room, SOLDIERS)}`);
    if (armySize(city.troops) === 0) {
      label = onTheWay.length > 0 ? t('Войско в походе') : t('Нет войска: обучите воинов');
    } else if (onTheWay.length >= armyMarchSlots(balance, city)) {
      label = t('Войско уже в походе');
    } else if (soldiers === 0) {
      canPick = true;
      lines.push(t('В гарнизон никто не выбран'));
      label = t('Выберите воинов');
    } else {
      canPick = true;
      const travel = armyTravelMs(balance, city, army, wayTo(x, y));
      lines.push(t`В гарнизон: ${counted(soldiers, SOLDIERS)}, сила ${formatCompact(armyPower(balance, army))} · дорога ${formatDuration(travel)}`);
      lines.push(
        isGateType(type)
          ? t('Воины встанут в воротах и будут биться за них с чужими сборами. Поход занят, пока вы не вернёте войско')
          : t('Воины встанут в форте и будут биться за него с чужими сборами. Поход занят, пока вы не вернёте войско'),
      );
      label = t`Отправить в гарнизон: ${counted(soldiers, SOLDIERS)}`;
      enabled = true;
    }
    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => api.reinforce(x, y, army))
          .then(() => {
            showInfo(t`Воины идут в гарнизон: ${name} ${formatCoords(x, y)}. Вернуть их можно на вкладке «Войско».`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить войско'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    });
    if (canPick) {
      repaintCamp = () => showFort(x, y, tile);
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  /** The panel for the castle of an ally: an army may go there to stand guard. */
  function showAlly(x: number, y: number, tile: number, name: string, room: number, lines: string[]): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const city = advance(view.city, balance, store.now());
    lines.push(t('Ваш союзник: на своих не нападают и разведчиков к ним не шлют'));
    const mine = view.marches.find((m) => m.kind === 'reinforce' && m.toX === x && m.toY === y && m.state !== 'returning');
    if (mine) {
      const guard = counted(armySize(mine.troops ?? {}), SOLDIERS);
      lines.push(
        mine.state === 'stationed'
          ? t`Ваше подкрепление стоит в этом замке: ${guard}. Вернуть его можно на вкладке «Войско»`
          : t`Ваше подкрепление идёт сюда: ${guard}, ещё ${formatDuration(Math.max(0, mine.arriveAt - store.now()))}`,
      );
      return showInfo(lines.join('\n'));
    }
    // No more soldiers go than the march holds and than the castle of the ally takes in.
    const center = view.alliance?.centerLevel ?? 0;
    const marchSize = Math.min(marchSizeOf(city, balance, center), room);
    const army = clampArmy(balance, pickedArmy ?? pickArmy(city, balance, center), city.troops, marchSize);
    const soldiers = armySize(army);
    const onTheWay = view.marches.filter(isArmyMarch);
    let label = '';
    let enabled = false;
    let canPick = false;
    if (room <= 0) {
      lines.push(t('В его замке нет места для подкреплений: сколько воинов союзников войдёт, решает уровень его посольства'));
      return showInfo(lines.join('\n'));
    }
    lines.push(t`Замок примет подкрепление: до ${counted(room, SOLDIERS)}`);
    if (armySize(city.troops) === 0) {
      label = onTheWay.length > 0 ? t('Войско в походе') : t('Нет войска: обучите воинов');
    } else if (onTheWay.length >= armyMarchSlots(balance, city)) {
      label = t('Войско уже в походе');
    } else if (soldiers === 0) {
      canPick = true;
      lines.push(t('В подкрепление никто не выбран'));
      label = t('Выберите воинов');
    } else {
      canPick = true;
      const travel = armyTravelMs(balance, city, army, wayTo(x, y));
      lines.push(t`Подкрепление: ${counted(soldiers, SOLDIERS)}, сила ${formatCompact(armyPower(balance, army))} · дорога ${formatDuration(travel)}`);
      lines.push(t('Войско встанет в замке союзника и будет биться за него вместе с гарнизоном. Поход занят, пока вы не вернёте войско'));
      if (isShielded(city, balance, store.now())) lines.push(t('Отправка подкрепления снимет щит с вашего замка'));
      label = t`Послать подкрепление: ${counted(soldiers, SOLDIERS)}`;
      enabled = true;
    }
    // The army is always named: what the server would pick by itself may be more than the castle takes in.
    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => api.reinforce(x, y, army))
          .then(() => {
            showInfo(t`Подкрепление вышло к замку игрока ${name}. Вернуть его можно на вкладке «Войско».`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(GATHER_ERRORS[code] ?? t('Не получилось отправить подкрепление'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    });
    if (canPick) {
      repaintCamp = () => showCastle(x, y, tile);
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  /** The panel for a tile under the fog of war: a scout goes to look (Р-106). */
  function showFog(x: number, y: number): void {
    if (!game || !home) return;
    const { balance, store, api } = game;
    const view = store.view();
    const city = advance(view.city, balance, store.now());
    const lines = [t`Туман войны · ${formatCoords(x, y)} · ${t(ZONES[zoneAt(x, y)].name)}`];
    lines.push(t('Что здесь, неизвестно. Разведчик откроет землю по дороге и вокруг места, куда приедет.'));
    // He rides round mountains and water; where no way leads, only as near as he can (Р-106).
    const route = scoutRoute(options.seed, home.x, home.y, x, y);
    if (!route.reached) {
      const end = route.points.slice(-2) as [number, number];
      lines.push(t`Дороги туда нет: горы и вода. Разведчик доедет до ${formatCoords(end[0], end[1])} и осмотрится оттуда.`);
    }
    const side = balance.fog.areaSide;
    renderer.setArea({ ...areaSquare(x, y, side), side });
    // Or he combs the whole square around the tile, lane by lane, and comes home.
    const sweep = areaRoute(options.seed, home.x, home.y, x, y, side, balance.fog.areaLaneGap);
    const square = areaSquare(x, y, side);
    lines.push(
      t`Квадрат ${formatCoords(square.x0, square.y0)} – ${formatCoords(square.x1, square.y1)}: разведчик прочешет его полосами, обходя горы и воду, и вернётся домой.`,
    );
    const busy = view.marches.filter((m) => m.kind === 'scout').length >= scoutSlots(view.city, balance);
    const send = (area: boolean) => (): void => {
      infoAction.disabled = true;
      infoSecond.disabled = true;
      store
        .run(() => api.explore(x, y, area))
        .then(() => {
          showInfo(
            area
              ? t`Разведчик выехал прочесать квадрат ${formatCoords(square.x0, square.y0)} – ${formatCoords(square.x1, square.y1)}. Туман рассеивается по его пути.`
              : t`Разведчик выехал к ${formatCoords(x, y)}. Туман рассеивается по его пути.`,
          );
          renderer.setSelected(null);
        })
        .catch((error: unknown) => {
          const code = error instanceof ApiError ? error.code : 'network';
          showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить разведчика'));
          void store.refresh();
        })
        .finally(requestDraw);
    };
    showInfo(
      lines.join('\n'),
      {
        label: busy ? t('Все разведчики в пути') : t`Разведать точку · дорога ${formatDuration(scoutTravelMs(balance, city, route.length))}`,
        enabled: !busy,
        run: send(false),
      },
      {
        label: busy ? t('Все разведчики в пути') : t`Квадрат ${side}×${side} · ${formatDuration(scoutTravelMs(balance, city, sweep.length))}`,
        enabled: !busy,
        run: send(true),
      },
    );
  }

  /** The panel for a castle: one's own shield, or an attack on someone else's. */
  function showCastle(x: number, y: number, tile: number): void {
    const castle = renderer.castleAt(x, y);
    writeTarget = castle && !castle.mine && game ? { x, y } : null;
    face = castle ? { x, y, avatar: castle.avatar, name: castle.name, mine: castle.mine } : null;
    if (!castle) return showInfo(t`Свободная земля · ${formatCoords(x, y)}`);
    const zone = t(ZONES[zoneAt(x, y)].name);
    if (!game || !home) return showInfo(t`Замок игрока ${castle.name}, ур. ${castle.level} · ${formatCoords(x, y)} · ${zone}`);
    const { balance, store, api } = game;
    const view = store.view();
    const now = store.now();
    const city = advance(view.city, balance, now);
    tappedSignature = nodeSignature(x, y);

    if (castle.mine) {
      const left = shieldLeftMs(city, balance, now);
      const lines = [t`Ваш замок, ур. ${castle.level} · ${formatCoords(x, y)} · ${zone}`];
      lines.push(left > 0 ? t`Под щитом ещё ${formatDuration(left)}: на вас не могут напасть` : t('Щита нет: на замок могут напасть'));
      for (const threat of view.incoming) {
        const what = threat.kind === 'scout' ? t('Едет разведчик') : threat.rally ? t('Идёт сбор') : t('Идёт войско');
        lines.push(t`${what} игрока ${threat.attackerName}: будет через ${formatDuration(Math.max(0, threat.arriveAt - now))}`);
      }
      return showInfo(lines.join('\n'));
    }

    const owner = castle.tag ? `[${castle.tag}] ${castle.name}` : castle.name;
    const lines = [t`Замок игрока ${owner}, ур. ${castle.level} · ${formatCoords(x, y)} · ${zone}`];
    if (castle.ally) return showAlly(x, y, tile, castle.name, castle.guardRoom ?? 0, lines);
    if (castle.shielded) {
      lines.push(t('Под щитом: напасть нельзя'));
      return showInfo(lines.join('\n'));
    }
    // A scout rides alone and fast; he may go even when the army may not.
    const scoutBusy = view.marches.filter((m) => m.kind === 'scout').length >= scoutSlots(view.city, balance);
    const road = scoutRoute(options.seed, home.x, home.y, x, y);
    const scout: InfoAction = {
      label: scoutBusy
        ? t('Все разведчики в пути')
        : !road.reached
          ? t('Разведчику не проехать: горы и вода')
          : t`Разведать · дорога ${formatDuration(scoutTravelMs(balance, city, road.length))}`,
      enabled: !scoutBusy && road.reached,
      run: () => {
        tappedNode = null;
        infoSecond.disabled = true;
        infoAction.disabled = true;
        store
          .run(() => api.scout(x, y))
          .then(() => {
            showInfo(t`Разведчик выехал к замку игрока ${castle.name}. Отчёт появится на вкладке «Войско».`);
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(code === 'shielded' ? t('Замок под щитом: разведчик ничего не увидит') : (t(GATHER_ERRORS[code] ?? 'Не получилось отправить разведчика')));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    };
    const rest = raidCooldownLeftMs(city, x, y, now);
    if (rest > 0) {
      lines.push(t`Вы недавно разграбили этот замок. Снова напасть можно через ${formatDuration(rest)}`);
      return showInfo(lines.join('\n'), undefined, scout);
    }
    // A rally is called by a member of an alliance from his embassy; it gathers as many as the embassy holds.
    const gathers = view.alliance ? rallyCapacity(balance, city) : 0;
    const rally = rallyMode && gathers > 0;
    const waits = balance.alliance.rallyWaitMinutes;
    const wait = waits[rallyWaitIndex % waits.length]!;
    const center = view.alliance?.centerLevel ?? 0;
    const ownSize = marchSizeOf(city, balance, center);
    const marchSize = rally ? Math.min(gathers, ownSize) : ownSize;
    const army = clampArmy(balance, pickedArmy ?? pickArmy(city, balance, center), city.troops, marchSize);
    const soldiers = armySize(army);
    const onTheWay = view.marches.filter(isArmyMarch);
    let label = '';
    let enabled = false;
    let canPick = false;
    let led: BattleHero | null = null;
    let heroesHome = 0;
    if (armySize(city.troops) === 0) {
      label = onTheWay.length > 0 ? t('Войско в походе') : t('Нет войска: обучите воинов');
    } else if (onTheWay.length >= armyMarchSlots(balance, city)) {
      label = t('Войско уже в походе');
    } else if (soldiers === 0) {
      canPick = true;
      lines.push(t('В поход никто не выбран'));
      label = t('Выберите воинов');
    } else {
      canPick = true;
      const leader = leaderOf(balance, city, army);
      led = leader.led;
      const travel = armyTravelMs(balance, city, army, wayTo(x, y), led);
      lines.push(t`Ваше войско: ${counted(soldiers, SOLDIERS)}, сила ${formatCompact(armyPower(balance, army))} · дорога ${formatDuration(travel)}`);
      heroesHome = leader.home.length;
      if (heroesHome > 0) lines.push(led ? t`Во главе: ${heroLine(balance, led)}` : t('Войско идёт без героя'));
      const seen = scouted.get(`${x}:${y}`);
      if (seen) {
        // The forecast plays the real battle rules against what the scout saw. Since then the castle may have changed.
        const home = armySize(seen.report.troops);
        const ago = formatDuration(Math.max(0, now - seen.at));
        const wall = seen.report.wallLevel > 0 ? t`, стена ур. ${seen.report.wallLevel}` : t(', стены нет');
        lines.push(
          home > 0
            ? t`Разведка ${ago} назад: в замке ${counted(home, SOLDIERS)}, сила ${formatCompact(armyPower(balance, seen.report.troops))}${wall}`
            : t`Разведка ${ago} назад: воинов в замке не было${wall}`,
        );
        const defenders = seen.report.heroes ?? [];
        if (defenders.length > 0) lines.push(t`Во главе обороны: ${heroNames(balance, defenders)}`);
        // The research of the castle is not seen by a scout: the forecast counts only the attacker's.
        const forecast = forecastSiege(balance, army, seen.report.troops, seen.report.wallLevel, led, defenders, armyBoost(city, balance).troops);
        if (forecast.verdict === 'win') {
          lines.push(forecast.losses > 0 ? t`Прогноз по разведке: победа, потери около ${forecast.losses}` : t('Прогноз по разведке: победа без потерь'));
        } else if (forecast.verdict === 'risky') {
          lines.push(t`Прогноз по разведке: исход неясен, потери около ${forecast.losses}`);
        } else {
          lines.push(t('Прогноз по разведке: поражение'));
        }
      } else {
        lines.push(t('Силы защитника покажет разведка. Склад защищает часть его ресурсов'));
      }
      if (isShielded(city, balance, now)) lines.push(t('Нападение снимет щит с вашего замка'));
      label = t`Напасть: ${counted(soldiers, SOLDIERS)}`;
      enabled = true;
      if (rally) {
        lines.push(t`Сбор: союзники присоединятся на вкладке «Альянс» за ${wait} мин, потом все выступят вместе со скоростью самого медленного. Сбор вместит до ${counted(gathers, SOLDIERS)}`);
        label = t`Объявить сбор: ${counted(soldiers, SOLDIERS)}`;
      }
    }
    // The pick is sent as it is shown: the server would pick by the march, not by the rally.
    const sending = pickedArmy || rally ? army : undefined;
    const leading = led?.id;

    showInfo(lines.join('\n'), {
      label,
      enabled,
      run: () => {
        tappedNode = null;
        infoAction.disabled = true;
        store
          .run(() => (rally ? api.callRally(x, y, wait, sending, leading) : api.attack(x, y, sending, leading)))
          .then(() => {
            showInfo(
              rally
                ? t`Сбор на замок игрока ${castle.name} объявлен: союзники увидят его на вкладке «Альянс». Выступление через ${wait} мин.`
                : t`Войско вышло к замку игрока ${castle.name}. Отчёт о бое появится на вкладке «Войско».`,
            );
            renderer.setSelected(null);
          })
          .catch((error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'network';
            showInfo(t(GATHER_ERRORS[code] ?? 'Не получилось отправить войско'));
            void store.refresh();
            renderer.refreshStateAt(x, y);
          })
          .finally(requestDraw);
      },
    }, scout);
    if (canPick) {
      repaintCamp = () => showCastle(x, y, tile);
      heroToggle.hidden = heroesHome === 0;
      rallyToggle.hidden = gathers <= 0;
      rallyToggle.textContent = rally ? t('Обычное нападение') : t('Сбор альянса');
      waitToggle.hidden = !rally;
      waitToggle.textContent = t`Ждать: ${wait} мин`;
      pickerToggle.hidden = false;
      pickerToggle.textContent = pickerOpen ? t('Скрыть состав') : t('Состав войска');
      pickerBox.hidden = !pickerOpen;
      if (pickerOpen) renderPicker(balance, city.troops ?? {}, army, marchSize);
    }
  }

  attachInput(canvas, cam, {
    onChange: requestDraw,
    onTap(sx, sy) {
      if (stressStartedAt !== null) return;
      const world = screenToWorld(cam, sx, sy);
      const x = Math.floor(world.x);
      const y = Math.floor(world.y);
      if (!inBounds(x, y)) return;
      // Another tile: the pick made for the previous camp does not carry over.
      if (!tappedNode || tappedNode.x !== x || tappedNode.y !== y) {
        pickedArmy = null;
        pickerOpen = false;
        pickedHero = undefined;
        rallyMode = false;
      }
      tappedNode = null;
      writeTarget = null;
      face = null;
      infoReport.disabled = false;
      infoReport.textContent = t('Пожаловаться на аватар');
      const tile = renderer.tileAt(x, y);
      const zone = zoneAt(x, y);
      renderer.setSelected({ x, y });
      requestDraw();

      // Under the fog nothing is known, only that a scout can go and look.
      if (game && renderer.fogged(x, y)) return showFog(x, y);

      if (renderer.castleAt(x, y)) {
        if (closedOff(x, y)) return;
        if (game) {
          // The shield and the level shown may be old; the panel is rebuilt when the fresh state arrives.
          tappedNode = { x, y, tile: tile ?? 0, castle: true };
          renderer.refreshStateAt(x, y);
        }
        return showCastle(x, y, tile ?? 0);
      }
      if (tile === null) return showInfo(t('Загружается…'));
      const object = tileObject(tile);
      if ((object === OBJECT.resource || object === OBJECT.monster || object === OBJECT.boss) && closedOff(x, y)) return;
      if (game && tileObject(tile) === OBJECT.resource) {
        // What is shown may be old; the panel is rebuilt when the fresh node state arrives.
        tappedNode = { x, y, tile };
        renderer.refreshStateAt(x, y);
        return showNode(x, y, tile);
      }
      if (game && tileObject(tile) === OBJECT.monster) {
        tappedNode = { x, y, tile };
        renderer.refreshStateAt(x, y);
        return showMonster(x, y, tile);
      }
      if (game && tileObject(tile) === OBJECT.boss) {
        tappedNode = { x, y, tile };
        renderer.refreshStateAt(x, y);
        return showBoss(x, y, tile);
      }
      if (game && (tileObject(tile) === OBJECT.stronghold || tileObject(tile) === OBJECT.gate) && !closedOff(x, y) && showFort(x, y, tile)) {
        tappedNode = { x, y, tile };
        renderer.refreshStateAt(fortPlace(x, y, tile)?.x ?? x, fortPlace(x, y, tile)?.y ?? y);
        return;
      }
      if (showDensity && fakeCastleAt(x, y, tile, zone)) {
        return showInfo(t`Условный замок (тест плотности) · ${formatCoords(x, y)}`);
      }
      const flag = renderer.flagAt(x, y);
      if (flag) {
        renderer.refreshStateAt(x, y);
        return showFlag(x, y, flag);
      }
      showGround(x, y, tile);
    },
  });

  const jump = (x: number, y: number, zoom: number): void => {
    cam.x = x;
    cam.y = y;
    cam.zoom = zoom;
    clampCamera(cam);
    requestDraw();
  };

  /** A map button's name: its label when it has an icon beside it (the game), else its whole text (the probe). */
  const label = (button: HTMLElement, text: string): void => {
    (button.querySelector('.label') ?? button).textContent = text;
    button.title = text;
  };
  if (home) {
    label(homeButton, t('Мой замок'));
    homeButton.addEventListener('click', () => jump(home.x + 0.5, home.y + 0.5, HOME_ZOOM));
  } else {
    label(homeButton, t('Окраина'));
    homeButton.addEventListener('click', () => jump(80, 80, 24));
  }
  label(find('#btn-center'), t('Трон'));
  label(find('#btn-all'), t('Вся карта'));
  find('#btn-center').addEventListener('click', () => jump(MAP_SIZE / 2, MAP_SIZE / 2, 24));
  find('#btn-all').addEventListener('click', () => jump(MAP_SIZE / 2, MAP_SIZE / 2, minZoom(cam)));


  // The density switch and the smoothness test are tools of the map probe, not of the game.
  const probeMode = !game;
  densityButton.hidden = !probeMode;
  testButton.hidden = !probeMode;
  const densityLabel = (): string => (showDensity ? t('Замки: вкл') : t('Замки: выкл'));
  label(densityButton, densityLabel());
  densityButton.addEventListener('click', () => {
    showDensity = !showDensity;
    renderer.setShowCastles(showDensity);
    label(densityButton, densityLabel());
    requestDraw();
  });

  testButton.addEventListener('click', () => {
    if (stressStartedAt !== null) return;
    stressStartedAt = performance.now();
    stressIntervals = [];
    renderer.setSelected(null);
    testButton.disabled = true;
    showInfo(t('Тест идёт 10 секунд, не трогайте экран…'));
  });

  let lastFrameAt = performance.now();
  let lastStateRefreshAt = lastFrameAt;
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameAt;
  let drawMs = 0;
  let worstDrawMs = 0;

  /** Reads the reports again when a new one has come: a scout may be back. */
  function refreshScouts(nowMs: number): void {
    if (!game || scoutsBusy || nowMs < nextScoutsAt) return;
    const newest = game.store.view().lastReportId;
    if (newest === scoutsSeenId) return;
    scoutsBusy = true;
    game.api
      .reports()
      .then(({ reports: list }) => {
        scouted.clear();
        // Newest first: the first report of a castle is the latest look at it.
        for (const { at, report } of list) {
          if (report.kind !== 'scout' || report.outcome !== 'done') continue;
          const key = `${report.x}:${report.y}`;
          if (!scouted.has(key)) scouted.set(key, { at, report });
        }
        scoutsSeenId = newest;
      })
      .catch(() => {
        nextScoutsAt = performance.now() + SCOUTS_RETRY_MS;
      })
      .finally(() => {
        scoutsBusy = false;
      });
  }

  /** The area of other players' marches for what the screen shows: the view with a margin, within what the server gives. */
  function othersAreaNow(): { x0: number; y0: number; x1: number; y1: number } {
    const a = screenToWorld(cam, 0, 0);
    const b = screenToWorld(cam, cam.viewW, cam.viewH);
    const clamp = (v: number): number => Math.min(MAP_SIZE - 1, Math.max(0, Math.floor(v)));
    let x0 = clamp(a.x);
    let y0 = clamp(a.y);
    let x1 = clamp(b.x);
    let y1 = clamp(b.y);
    // Zoomed far out, only the middle of the screen is asked for: marches are dots there anyway.
    if (x1 - x0 > OTHERS_MAX_SPAN) {
      x0 = clamp(cam.x - OTHERS_MAX_SPAN / 2);
      x1 = Math.min(MAP_SIZE - 1, x0 + OTHERS_MAX_SPAN);
    }
    if (y1 - y0 > OTHERS_MAX_SPAN) {
      y0 = clamp(cam.y - OTHERS_MAX_SPAN / 2);
      y1 = Math.min(MAP_SIZE - 1, y0 + OTHERS_MAX_SPAN);
    }
    // A margin, so that a small pan needs no new question.
    const padX = Math.floor(Math.min(OTHERS_MARGIN, (OTHERS_MAX_SPAN - (x1 - x0)) / 2));
    const padY = Math.floor(Math.min(OTHERS_MARGIN, (OTHERS_MAX_SPAN - (y1 - y0)) / 2));
    return { x0: clamp(x0 - padX), y0: clamp(y0 - padY), x1: clamp(x1 + padX), y1: clamp(y1 + padY) };
  }

  /** The screen shows something outside the area asked for last. */
  function leftOthersArea(): boolean {
    const a = screenToWorld(cam, 0, 0);
    const b = screenToWorld(cam, cam.viewW, cam.viewH);
    const area = othersArea;
    return Math.max(0, a.x) < area.x0 || Math.max(0, a.y) < area.y0 || Math.min(MAP_SIZE - 1, b.x) > area.x1 + 1 || Math.min(MAP_SIZE - 1, b.y) > area.y1 + 1;
  }

  /** Asks for the marches of other players around what the screen shows. */
  function refreshOthers(nowMs: number): void {
    if (!game || !home || othersBusy) return;
    const { x0, y0, x1, y1 } = othersAreaNow();
    othersArea = { x0, y0, x1, y1 };
    othersAskedAt = nowMs;
    othersBusy = true;
    nextOthersAt = nowMs + (game.store.live.connected() ? LIVE_OTHERS_REFRESH_MS : OTHERS_REFRESH_MS);
    game.api
      .mapMarches(x0, y0, x1, y1)
      .then((list) => {
        // An army marching on the viewer's own castle is drawn as an alarm already.
        others = list.filter((m) => !(m.kind === 'attack' && m.state === 'going' && m.toX === home.x && m.toY === home.y));
        requestDraw();
      })
      .catch(() => {
        nextOthersAt = performance.now() + OTHERS_RETRY_MS;
      })
      .finally(() => {
        othersBusy = false;
      });
  }

  const frame = (nowMs: number): void => {
    if (!active) return;
    const interval = nowMs - lastFrameAt;
    lastFrameAt = nowMs;

    if (stressStartedAt !== null) {
      const elapsed = nowMs - stressStartedAt;
      if (elapsed > 0) stressIntervals.push(interval);
      stressCameraAt(cam, elapsed);
      dirty = true;
      if (elapsed >= STRESS_DURATION_MS) {
        const result = summarize(stressIntervals.slice(1));
        stressStartedAt = null;
        testButton.disabled = false;
        const verdict = { good: t('Хорошо: карта плавная'), ok: t('Приемлемо: заметны рывки'), bad: t('Плохо: карта тормозит') }[result.verdict];
        showInfo(
          t`${verdict}. В среднем ${result.avgFps.toFixed(0)} кадров/с, ` +
            t`95 % кадров быстрее ${result.p95Ms.toFixed(0)} мс, худший ${result.worstMs.toFixed(0)} мс. ` +
            t`Экран ${cam.viewW}×${cam.viewH}, плотность ${window.devicePixelRatio}.`,
        );
        (globalThis as { THEGAME_STRESS_RESULT?: unknown }).THEGAME_STRESS_RESULT = result;
      }
    }

    if (game) {
      game.store.poll();
      // A scout on the road clears the fog behind him: once a second is smooth enough.
      if (nowMs - fogShownAt > FOG_STEP_MS && game.store.view().marches.some((m) => m.kind === 'scout' && m.state === 'going')) showFogNow();
      // Other players empty and free nodes too: look again from time to time.
      if (nowMs - lastStateRefreshAt > (game.store.live.connected() ? LIVE_STATE_REFRESH_MS : STATE_REFRESH_MS)) {
        lastStateRefreshAt = nowMs;
        renderer.refreshState();
      }
      if (tappedNode) {
        if (nodeSignature(tappedNode.x, tappedNode.y) !== tappedSignature) {
          if (tappedNode.castle) showCastle(tappedNode.x, tappedNode.y, tappedNode.tile);
          else if (tileObject(tappedNode.tile) === OBJECT.monster) showMonster(tappedNode.x, tappedNode.y, tappedNode.tile);
          else if (tileObject(tappedNode.tile) === OBJECT.boss) showBoss(tappedNode.x, tappedNode.y, tappedNode.tile);
          else if (tileObject(tappedNode.tile) === OBJECT.stronghold || tileObject(tappedNode.tile) === OBJECT.gate) showFort(tappedNode.x, tappedNode.y, tappedNode.tile);
          else showNode(tappedNode.x, tappedNode.y, tappedNode.tile);
        }
      }
      // Marches move every frame, so the map is redrawn while any is on the road: the player's own or an enemy's.
      // A guard that stands in a castle moves nowhere.
      const moving = game.store.view().marches.some((march) => march.state !== 'stationed');
      if (moving || game.store.view().incoming.length > 0 || others.length > 0) dirty = true;
      if (nowMs >= nextOthersAt || (nowMs - othersAskedAt >= LIVE_OTHERS_GAP_MS && leftOthersArea())) refreshOthers(nowMs);
      refreshScouts(nowMs);
    }

    if (dirty) {
      dirty = false;
      drawMs = renderer.draw(cam);
      worstDrawMs = Math.max(worstDrawMs, drawMs);
    }

    fpsFrames++;
    if (nowMs - fpsWindowStart >= 500) {
      // Marches that have ended are forgotten, so the map rests when nothing moves.
      if (game && others.length > 0) {
        const clock = game.store.now();
        others = others.filter((m) => (m.state === 'going' ? clock < m.arriveAt + 1000 : m.returnAt !== null && clock < m.returnAt));
      }
      const fps = (fpsFrames * 1000) / (nowMs - fpsWindowStart);
      fpsFrames = 0;
      fpsWindowStart = nowMs;
      const cx = Math.floor(cam.x);
      const cy = Math.floor(cam.y);
      const zone = inBounds(cx, cy) ? t(ZONES[zoneAt(cx, cy)].name) : '';
      options.onView?.(cx, cy, zone);
      hud.textContent = probeMode
        ? `${formatCoords(cx, cy)} · ${zone}\n` +
          t`${fps.toFixed(0)} к/с · кадр ${drawMs.toFixed(1)} мс · худший ${worstDrawMs.toFixed(0)} мс\n` +
          t`${cam.zoom.toFixed(1)} px/клетку · карта: ${options.mode}`
        : `${formatCoords(cx, cy)} · ${zone}`;
      worstDrawMs = 0;
    }
    requestAnimationFrame(frame);
  };

  return {
    pickTeleport() {
      if (home) jump(home.x + 0.5, home.y + 0.5, HOME_ZOOM);
      showInfo(t('Нажмите на свободную ровную клетку, которую видно на карте, и выберите «Перенести замок сюда».'));
    },
    show() {
      if (active) return;
      active = true;
      fit();
      renderer.refreshState();
      lastFrameAt = performance.now();
      lastStateRefreshAt = lastFrameAt;
      nextOthersAt = 0;
      fpsWindowStart = lastFrameAt;
      fpsFrames = 0;
      requestAnimationFrame(frame);
    },
    hide() {
      active = false;
    },
  };
}

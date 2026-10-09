import { RESOURCE_IDS } from '../../../shared/src/balance/types.ts';
import type { ResourceBag, ResourceId } from '../../../shared/src/balance/types.ts';
import { counted, formatAmount, formatCoords, formatDuration } from '../../../shared/src/format.ts';
import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';

/**
 * What a player is told while he is not in the game: an army on its way to his castle,
 * how a siege ended, and what has come to its end in his own city and on his own roads.
 */
export type NotifyEvent =
  | { kind: 'incoming'; attackerName: string; arriveAt: number; at: number; rally?: boolean }
  | { kind: 'defense'; attackerName: string; outcome: 'held' | 'broken' | 'draw'; loot: ResourceBag }
  | { kind: 'attack'; defenderName: string; outcome: 'won' | 'lost' | 'draw' | 'shielded' | 'gone' | 'allied' | 'cooldown'; loot: ResourceBag }
  // What has ended in the player's own city and on his own roads. Names come from the balance tables.
  | { kind: 'built'; building: string; level: number }
  | { kind: 'researched'; research: string; level: number }
  | { kind: 'trained'; troop: string; count: number }
  | { kind: 'healed'; count: number }
  | { kind: 'army_home'; soldiers: number; loot: ResourceBag }
  | { kind: 'caravans_home' }
  // What others decided about the player's place in an alliance.
  | { kind: 'alliance_accepted'; alliance: string; tag: string }
  | { kind: 'alliance_kicked'; alliance: string; tag: string }
  // Reinforcements: an ally's army has come to stand in the castle; one's own army fought for an ally, or was sent home.
  | { kind: 'reinforced'; allyName: string; soldiers: number }
  | { kind: 'guard_fought'; hostName: string; outcome: 'held' | 'broken' | 'draw'; lost: number; left: number }
  | { kind: 'guard_sent_home'; hostName: string }
  // An ally's caravan from the market has brought resources (Р-150).
  | { kind: 'shipment'; allyName: string; cargo: ResourceBag }
  // Rallies: a rally the player called or joined will not take his army to the battle. `mine`: he called it.
  | { kind: 'rally_off'; leaderName: string; mine: boolean; reason: RallyOffReason }
  // A rally on a boss has fought it, or found it killed by others. `boss` is its Russian name.
  | { kind: 'boss'; boss: string; outcome: 'won' | 'lost' | 'draw' | 'gone'; loot: ResourceBag; trophies: number }
  // A rally on a fort has fought, as the rally or as the guards in it. `fort` is its Russian name;
  // `tag` is the other side's alliance (empty for a fort nobody held).
  | { kind: 'fort'; fort: string; x: number; y: number; side: 'attack' | 'defence'; outcome: 'won' | 'lost' | 'draw' | 'gone'; tag: string }
  // The plague came unannounced and took `lost` of the player's soldiers.
  | { kind: 'plague_struck'; lost: number }
  // The event has ended and the player took a rewarded place in it; `event` is its Russian name.
  | { kind: 'event_place'; event: string; place: number }
  // A friend who came by the player's invitation has grown his castle: the reward waits in the game.
  | { kind: 'friend_grew'; friendName: string; castle: number }
  // A private message (Р-142): who wrote, never what.
  | { kind: 'letter'; fromName: string };

/**
 * Why a rally goes on without the player's army. `cancelled`: the caller called it off. `left`: the
 * two are no longer in one alliance. `gone`, `shielded`, `allied`: what the target turned out to be when
 * the rally was to set out. `cooldown`: the caller looted that castle not long ago. `late`: the army did
 * not reach the caller's castle in time. `own_cooldown`: the player himself looted it not long ago.
 * `fallen`: the caller's army waiting at home fell defending his castle. `boss_dead`: the boss of a
 * rally was killed by others before it set out. `fort_ours`: the alliance holds the fort of the rally
 * by now. `fort_peace`: the fort was taken by others meanwhile and is under their peace.
 */
export type RallyOffReason =
  | 'cancelled'
  | 'left'
  | 'gone'
  | 'shielded'
  | 'allied'
  | 'cooldown'
  | 'late'
  | 'own_cooldown'
  | 'fallen'
  | 'boss_dead'
  | 'fort_ours'
  | 'fort_peace';

/**
 * The kind of a message and what it is about. A player gets one message with the same key in a
 * while (the notifiers keep the pause). A looted castle is never hidden behind an attack that was
 * beaten off a minute earlier, nor the end of one order behind the end of another: the key names the subject.
 */
export function notifyKey(event: NotifyEvent): string {
  const subject =
    event.kind === 'defense' || event.kind === 'attack' || event.kind === 'boss'
      ? event.outcome
      : event.kind === 'fort'
        ? `${event.side}:${event.outcome}`
      : event.kind === 'built'
        ? event.building
        : event.kind === 'researched'
          ? event.research
          : event.kind === 'trained'
            ? event.troop
            : event.kind === 'reinforced' || event.kind === 'shipment'
              ? event.allyName
              : event.kind === 'guard_fought'
                ? // A guard that fell is never hidden behind one that held a minute earlier.
                  `${event.hostName}:${event.outcome}`
                : event.kind === 'guard_sent_home'
                  ? event.hostName
                  : event.kind === 'letter'
                    ? // One message a while per writer: a lively conversation is not a stream of them.
                      event.fromName
                    : '';
  return `${event.kind}:${subject}`;
}

const RALLY_OFF: Record<'left' | 'gone' | 'shielded' | 'allied' | 'cooldown' | 'boss_dead' | 'fort_ours' | 'fort_peace', string> = {
  left: 'вы больше не в одном альянсе',
  boss_dead: 'босса уже убили',
  fort_ours: 'форт уже за вашим альянсом',
  fort_peace: 'форт только что взяли другие, на нём мир',
  gone: 'замка на месте не оказалось',
  shielded: 'замок под щитом',
  allied: 'цель теперь ваш союзник',
  cooldown: 'вождь недавно грабил этот замок',
};

const SOLDIERS = ['воин', 'воина', 'воинов'] as const;

const RESOURCE_NAMES: Record<ResourceId, string> = {
  food: 'провиант',
  wood: 'дерево',
  stone: 'камень',
  gold: 'золото',
};

function lootText(loot: ResourceBag): string {
  const parts: string[] = [];
  for (const id of RESOURCE_IDS) {
    const amount = Math.floor(loot[id] ?? 0);
    if (amount > 0) parts.push(`${t(RESOURCE_NAMES[id])} ${formatAmount(amount)}`);
  }
  return parts.join(', ');
}

/**
 * A player name as it goes into a message. Telegram turns addresses, @names, #tags and /commands
 * into links even in plain text, and a name is whatever its owner typed: a zero-width space after
 * every character such a link needs keeps the bot from delivering somebody's advertisement.
 */
function nameOf(name: string): string {
  return name ? name.replace(/[.@/:#$_]/g, '$&\u200b') : t('Неизвестный');
}

/**
 * The text of a notification in the player's language. Plain text: player names go in as they
 * are and mean nothing to Telegram.
 */
export function messageFor(event: NotifyEvent, lang: Lang = 'ru'): string {
  return withLang(lang, () => compose(event));
}

function compose(event: NotifyEvent): string {
  if (event.kind === 'incoming') {
    const left = formatDuration(Math.max(0, event.arriveAt - event.at));
    return event.rally
      ? t`⚔️ На ваш замок идёт сбор игрока ${nameOf(event.attackerName)}. До удара: ${left}.`
      : t`⚔️ На ваш замок идёт войско игрока ${nameOf(event.attackerName)}. До удара: ${left}.`;
  }
  if (event.kind === 'defense') {
    const who = nameOf(event.attackerName);
    if (event.outcome === 'held') return t`🛡 Замок выстоял: войско игрока ${who} отбито.`;
    if (event.outcome === 'draw') return t`🛡 Бой у стен: оба войска пали, замок не разграблен. Нападал ${who}.`;
    const loot = lootText(event.loot);
    return loot
      ? t`🔥 Замок разграблен игроком ${who}. Унесли: ${loot}.`
      : t`🔥 Оборона пала перед игроком ${who}, но уносить было нечего.`;
  }
  if (event.kind === 'built') return t`🏗 Строительство завершено: ${t(event.building)}, уровень ${event.level}. Строители свободны.`;
  if (event.kind === 'researched') return t`📜 Исследование завершено: ${t(event.research)}, уровень ${event.level}. Академия свободна.`;
  if (event.kind === 'trained') return t`🎯 Обучение завершено: ${t(event.troop)} — ${formatAmount(event.count)}.`;
  if (event.kind === 'healed') return t`✚ Лазарет: ${counted(event.count, SOLDIERS)} снова в строю.`;
  if (event.kind === 'army_home') {
    const loot = lootText(event.loot);
    const army = t`🏰 Войско вернулось домой: ${counted(event.soldiers, SOLDIERS)}.`;
    return loot ? t`${army} Добыча: ${loot}.` : army;
  }
  if (event.kind === 'caravans_home') return t('🐎 Все обозы дома. Можно отправлять их снова.');
  if (event.kind === 'alliance_accepted') return t`🤝 Вас приняли в альянс [${nameOf(event.tag)}] ${nameOf(event.alliance)}.`;
  if (event.kind === 'reinforced') return t`🛡 Подкрепление в замке: игрок ${nameOf(event.allyName)} прислал ${counted(event.soldiers, SOLDIERS)}.`;
  if (event.kind === 'shipment') return t`🐎 Игрок ${nameOf(event.allyName)} прислал ресурсы: ${lootText(event.cargo)}.`;
  if (event.kind === 'guard_sent_home') return t`↩️ Ваше подкрепление возвращается домой из замка игрока ${nameOf(event.hostName)}.`;
  if (event.kind === 'guard_fought') {
    const who = nameOf(event.hostName);
    const lost = event.lost > 0 ? t`Потеряно: ${counted(event.lost, SOLDIERS)}` : t('Потерь нет');
    if (event.outcome === 'held') {
      return event.left > 0
        ? t`🛡 Ваше подкрепление отстояло замок игрока ${who}. ${lost}, в строю ${formatAmount(event.left)}.`
        : t`🛡 Замок игрока ${who} устоял, но из вашего подкрепления не уцелел никто. ${lost}.`;
    }
    if (event.outcome === 'draw') return t`💀 Бой у замка игрока ${who}: пали все, и нападавшие, и защитники. Ваше подкрепление погибло. ${lost}.`;
    return t`🔥 Замок игрока ${who} пал, ваше подкрепление погибло в бою. ${lost}.`;
  }
  if (event.kind === 'rally_off') return rallyOffText(event.leaderName, event.mine, event.reason);
  if (event.kind === 'boss') return bossText(event.boss, event.outcome, event.loot, event.trophies);
  if (event.kind === 'fort') return fortText(event.fort, formatCoords(event.x, event.y), event.side, event.outcome, event.tag);
  if (event.kind === 'event_place') return t`🏆 Мероприятие «${t(event.event)}» окончено: вы на ${event.place} месте. Награда уже в замке.`;
  if (event.kind === 'friend_grew') {
    return t`🤝 Ваш друг ${nameOf(event.friendName)} отстроил замок ${event.castle} уровня. Награда за приглашение ждёт в игре.`;
  }
  if (event.kind === 'letter') return t`✉️ Игрок ${nameOf(event.fromName)} написал вам личное сообщение. Прочитать можно в чате игры, вкладка «Личные».`;
  if (event.kind === 'plague_struck') {
    return t`☠️ Астрологи ошиблись: пришла неделя чумы. Чума унесла ${counted(event.lost, SOLDIERS)} из вашего войска.`;
  }
  if (event.kind === 'alliance_kicked') return t`🚪 Вас исключили из альянса [${nameOf(event.tag)}] ${nameOf(event.alliance)}.`;
  const who = nameOf(event.defenderName);
  if (event.outcome === 'won') {
    const loot = lootText(event.loot);
    return loot ? t`🏆 Победа над замком игрока ${who}. Добыча: ${loot}.` : t`🏆 Победа над замком игрока ${who}. Добычи нет.`;
  }
  if (event.outcome === 'lost') return t`💀 Штурм замка игрока ${who} отбит.`;
  if (event.outcome === 'draw') return t`💀 Штурм замка игрока ${who}: оба войска пали.`;
  if (event.outcome === 'shielded') return t`🛡 Замок игрока ${who} оказался под щитом: войско возвращается без боя.`;
  if (event.outcome === 'allied') return t`🤝 Игрок ${who} теперь ваш союзник: войско возвращается без боя.`;
  if (event.outcome === 'cooldown') return t`↩️ Вы уже разграбили замок игрока ${who}: войско возвращается без боя.`;
  return t('Замка на месте не оказалось: войско возвращается без боя.');
}

function bossText(boss: string, outcome: 'won' | 'lost' | 'draw' | 'gone', loot: ResourceBag, trophies: number): string {
  const name = t(boss);
  if (outcome === 'gone') return t`↩️ Босса «${name}» убили до прихода сбора: войско возвращается без боя.`;
  if (outcome === 'lost') return t`💀 Сбор не одолел босса «${name}». Он ранен: следующий сбор добьёт остаток, если успеет до его исцеления.`;
  if (outcome === 'draw') return t`💀 Босс «${name}» повержен, но из сбора не уцелел никто. Трофеи альянсу: ${trophies}.`;
  const carried = lootText(loot);
  return carried
    ? t`🏆 Босс «${name}» повержен! Трофеи альянсу: ${trophies}. Ваша добыча: ${carried}.`
    : t`🏆 Босс «${name}» повержен! Трофеи альянсу: ${trophies}.`;
}

function fortText(fort: string, at: string, side: 'attack' | 'defence', outcome: 'won' | 'lost' | 'draw' | 'gone', tag: string): string {
  const place = `${t(fort)} ${at}`;
  if (side === 'defence') {
    if (outcome === 'won') return t`🛡 Ваши воины отбили сбор у стен: ${place} остаётся за вашим альянсом.`;
    if (outcome === 'draw') return t`💀 Бой у стен: ${place}. Пали все, и нападавшие, и защитники; место остаётся за вашим альянсом.`;
    return t`🔥 Потеря: ${place} теперь за альянсом [${nameOf(tag)}]. Ваши воины погибли в бою.`;
  }
  if (outcome === 'won') return t`🏰 Победа: ${place} теперь за вашим альянсом. Пока альянс держит это место, у всех участников растёт добыча. Пришлите воинов в гарнизон.`;
  if (outcome === 'draw') return t`💀 Бой у стен: ${place}. Пали все, и защитники, и сбор; захвата нет.`;
  if (outcome === 'lost') return t`💀 Защитники выстояли: ${place}. Захвата нет.`;
  return t`↩️ Сбору не с кем биться: ${place}. Войско возвращается без боя.`;
}

function rallyOffText(leaderName: string, mine: boolean, reason: RallyOffReason): string {
  const who = nameOf(leaderName);
  if (reason === 'cancelled') return t`↩️ Игрок ${who} отменил сбор: ваше войско возвращается домой.`;
  if (reason === 'fallen') return t`↩️ Войско игрока ${who} пало, защищая свой замок: сбор распущен, ваше войско возвращается домой.`;
  if (reason === 'late') return t`↩️ Ваше войско не успело к выступлению сбора игрока ${who} и возвращается домой.`;
  if (reason === 'own_cooldown') return t`↩️ Сбор игрока ${who} выступил без вашего войска: вы недавно грабили этот замок.`;
  if (mine && reason === 'cooldown') return t('↩️ Ваш сбор не выступил: вы недавно грабили этот замок. Войско вернулось в замок.');
  const why = t(RALLY_OFF[reason]);
  return mine
    ? t`↩️ Ваш сбор не выступил: ${why}. Войско вернулось в замок.`
    : t`↩️ Сбор игрока ${who} не выступил: ${why}. Ваше войско возвращается домой.`;
}

/** The owner's answer to a report sent from the game (Р-109), as the bot writes it to the player. */
export function feedbackAnswerText(question: string, answer: string, lang: Lang = 'ru'): string {
  const quoted = question.length > 200 ? `${question.slice(0, 200)}…` : question;
  return withLang(lang, () => `${t`Ответ на ваше сообщение «${quoted}»:`}\n\n${answer}`);
}

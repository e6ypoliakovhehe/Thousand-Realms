import { BUILDING_IDS, GEAR_SLOTS, HERO_IDS, HERO_SKILLS, RESEARCH_BRANCHES, RESEARCH_IDS, RESOURCE_IDS, TRAINING_BUILDINGS, TROOP_IDS, TROOP_STATS, TROOP_TYPES, WEEK_SCALES, DAILY_COUNTERS, EVENT_COUNTERS, QUEST_COUNTERS, SPEEDUP_KINDS, SHIELD_KINDS, QUEUE_KINDS, TELEPORT_KINDS, isProductionBuilding } from './types.ts';
import type { Balance, BuildingId, ResearchId, ResourceBag, ResourceId, TroopType } from './types.ts';
import { BOSS_LEVELS, MONSTER_KINDS } from '../map/tiles.ts';

/**
 * Checks a parsed balance file and returns it typed.
 * Throws with the path of the first problem, so a broken table never reaches the game.
 */
export function validateBalance(raw: unknown): Balance {
  const root = asObject(raw, 'balance');
  const maxLevel = asInt(root.maxLevel, 'maxLevel', 1);
  asInt(root.version, 'version', 1);
  asInt(root.baseStorage, 'baseStorage', 1);

  const resources = asObject(root.resources, 'resources');
  for (const id of RESOURCE_IDS) {
    const def = asObject(resources[id], `resources.${id}`);
    asString(def.name, `resources.${id}.name`);
    asInt(def.unlockCastleLevel, `resources.${id}.unlockCastleLevel`, 1);
  }

  const start = asObject(root.start, 'start');
  const startResources = asObject(start.resources, 'start.resources');
  for (const id of RESOURCE_IDS) asInt(startResources[id], `start.resources.${id}`, 0);
  checkBuildingLevels(start.buildings, 'start.buildings', maxLevel);

  const buildings = asObject(root.buildings, 'buildings');
  for (const key of Object.keys(buildings)) {
    if (!isBuildingId(key)) throw new Error(`buildings.${key}: unknown building`);
  }
  for (const id of BUILDING_IDS) {
    const path = `buildings.${id}`;
    const def = asObject(buildings[id], path);
    asString(def.name, `${path}.name`);
    asInt(def.unlockCastleLevel, `${path}.unlockCastleLevel`, 1);
    if (def.produces !== undefined && !isResourceId(def.produces)) {
      throw new Error(`${path}.produces: unknown resource`);
    }
    // The yard is built of exactly these: the rules tell a production building by its id.
    if ((def.produces !== undefined) !== isProductionBuilding(id)) {
      throw new Error(`${path}.produces: ${isProductionBuilding(id) ? 'a production building must produce a resource' : 'only production buildings produce'}`);
    }
    if (!Array.isArray(def.levels) || def.levels.length !== maxLevel) {
      throw new Error(`${path}.levels: expected ${maxLevel} levels`);
    }
    def.levels.forEach((levelRaw: unknown, i: number) => {
      const levelPath = `${path}.levels[${i}]`;
      const level = asObject(levelRaw, levelPath);
      checkBag(level.cost, `${levelPath}.cost`);
      asInt(level.timeSec, `${levelPath}.timeSec`, 0);
      checkPower(level.power, `${levelPath}.power`);
      if (def.produces !== undefined) asInt(level.productionPerHour, `${levelPath}.productionPerHour`, 1);
      if (id === 'warehouse') {
        asInt(level.capacity, `${levelPath}.capacity`, 1);
        asInt(level.protectedAmount, `${levelPath}.protectedAmount`, 0);
      }
      if (id === 'market') {
        const fee = asInt(level.feePct, `${levelPath}.feePct`, 0);
        if (fee >= 100) throw new Error(`${levelPath}.feePct: must be below 100`);
        asInt(level.dailyLimit, `${levelPath}.dailyLimit`, 1);
        // A higher level never trades worse than the one below.
        const below = i > 0 ? (def.levels[i - 1] as { feePct: number; dailyLimit: number }) : null;
        if (below && (fee > below.feePct || level.dailyLimit < below.dailyLimit)) throw new Error(`${levelPath}: trades worse than the level below`);
      }
      if (id === 'scoutCamp') {
        asInt(level.scouts, `${levelPath}.scouts`, 1);
        asInt(level.scoutSpeedPct, `${levelPath}.scoutSpeedPct`, 0);
        asInt(level.scoutSight, `${levelPath}.scoutSight`, 0);
      }
      if (id === 'builderHut') {
        const pct = asInt(level.buildSpeedPct, `${levelPath}.buildSpeedPct`, 0);
        if (pct > 100) throw new Error(`${levelPath}.buildSpeedPct: at most 100`);
        // A higher level never builds slower than the one below.
        const below = i > 0 ? (def.levels[i - 1] as { buildSpeedPct: number }) : null;
        if (below && pct < below.buildSpeedPct) throw new Error(`${levelPath}: builds slower than the level below`);
      }
      if (id === 'secretShop') {
        asInt(level.slots, `${levelPath}.slots`, 1);
        const below = i > 0 ? (def.levels[i - 1] as { slots: number }) : null;
        if (below && level.slots < below.slots) throw new Error(`${levelPath}.slots: fewer than the level below`);
      }
    });
  }

  const market = asObject(root.market, 'market');
  const values = asObject(market.value, 'market.value');
  for (const id of RESOURCE_IDS) asPositive(values[id], `market.value.${id}`);

  const plots = asObject(root.plots, 'plots');
  const plotCounts = asIntArray(plots.countByCastleLevel, 'plots.countByCastleLevel', maxLevel, 1);
  plotCounts.forEach((count, i) => {
    if (i > 0 && count < plotCounts[i - 1]!) throw new Error(`plots.countByCastleLevel[${i}]: must not go down`);
  });
  // A production building in the start set would have no plot to stand on.
  for (const id of Object.keys(asObject(start.buildings, 'start.buildings'))) {
    if (isProductionBuilding(id)) throw new Error(`start.buildings.${id}: production buildings are built on plots`);
  }

  const requirements = asObject(root.castleRequirements, 'castleRequirements');
  for (const [level, value] of Object.entries(requirements)) {
    checkLevelKey(level, 'castleRequirements', maxLevel);
    checkBuildingLevels(value, `castleRequirements.${level}`, maxLevel);
  }
  const rewards = asObject(root.castleRewards, 'castleRewards');
  for (const [level, value] of Object.entries(rewards)) {
    checkLevelKey(level, 'castleRewards', maxLevel);
    checkBag(value, `castleRewards.${level}`);
  }

  const march = asObject(root.march, 'march');
  asPositive(march.speedTilesPerMin, 'march.speedTilesPerMin');
  asInt(march.minTravelSec, 'march.minTravelSec', 0);

  const caravan = asObject(root.caravan, 'caravan');
  asIntArray(caravan.slotsByCastleLevel, 'caravan.slotsByCastleLevel', maxLevel, 1);
  asIntArray(caravan.capacityByCastleLevel, 'caravan.capacityByCastleLevel', maxLevel, 1);
  asPositive(caravan.gatherPerHour, 'caravan.gatherPerHour');
  const forage = asObject(root.forage, 'forage');
  asPositive(forage.gatherPct, 'forage.gatherPct');
  if ((forage.gatherPct as number) >= 100) {
    // The owner's decision: caravans stay the more efficient way to gather.
    throw new Error('forage.gatherPct must be below 100');
  }

  const nodes = asObject(root.nodes, 'nodes');
  asIntArray(nodes.capacityByLevel, 'nodes.capacityByLevel', 10, 1);
  asInt(nodes.respawnSec, 'nodes.respawnSec', 0);
  asIntArray(nodes.gatherPctByLevel, 'nodes.gatherPctByLevel', 10, 1);
  (nodes.gatherPctByLevel as number[]).forEach((pct, i, all) => {
    if (i > 0 && pct < all[i - 1]!) throw new Error(`nodes.gatherPctByLevel[${i}]: must not go down`);
  });

  const research = asObject(root.research, 'research');
  for (const key of Object.keys(research)) {
    if (!isResearchId(key)) throw new Error(`research.${key}: unknown research`);
  }
  for (const id of RESEARCH_IDS) {
    const path = `research.${id}`;
    const def = asObject(research[id], path);
    asString(def.name, `${path}.name`);
    asString(def.description, `${path}.description`);
    if (!(RESEARCH_BRANCHES as readonly unknown[]).includes(def.branch)) throw new Error(`${path}.branch: unknown branch`);
    const effect = asObject(def.effect, `${path}.effect`);
    if (effect.kind === 'production') {
      if (!isResourceId(effect.resource)) throw new Error(`${path}.effect.resource: unknown resource`);
    } else if (effect.kind === 'troopStat') {
      if (!isTroopType(effect.troop)) throw new Error(`${path}.effect.troop: unknown troop type`);
      if (!(TROOP_STATS as readonly unknown[]).includes(effect.stat)) throw new Error(`${path}.effect.stat: unknown stat`);
    } else if (effect.kind === 'troopTier') {
      const tier = asInt(effect.tier, `${path}.effect.tier`, 2);
      if (!TROOP_IDS.some((troop) => (root.troops as Record<string, { tier?: unknown }>)?.[troop]?.tier === tier)) {
        throw new Error(`${path}.effect.tier: no troops of this tier`);
      }
      if (!Array.isArray(def.levels) || def.levels.length !== 1) throw new Error(`${path}.levels: a tier opens with one level`);
    } else if (!['buildSpeed', 'caravanCapacity', 'marchSpeed', 'trainSpeed', 'hospitalCapacity', 'marchSize', 'armyLoad', 'researchSpeed'].includes(String(effect.kind))) {
      throw new Error(`${path}.effect.kind: unknown effect`);
    }
    if (!Array.isArray(def.levels) || def.levels.length === 0) throw new Error(`${path}.levels: expected levels`);
    let previousAcademy = 0;
    let previousBonus = 0;
    def.levels.forEach((levelRaw: unknown, i: number) => {
      const levelPath = `${path}.levels[${i}]`;
      const level = asObject(levelRaw, levelPath);
      const academy = asInt(level.academyLevel, `${levelPath}.academyLevel`, 1);
      checkPower(level.power, `${levelPath}.power`);
      if (academy > maxLevel) throw new Error(`${levelPath}.academyLevel: level above maxLevel`);
      if (academy < previousAcademy) throw new Error(`${levelPath}.academyLevel: must not go down`);
      previousAcademy = academy;
      checkBag(level.cost, `${levelPath}.cost`);
      asInt(level.timeSec, `${levelPath}.timeSec`, 0);
      const bonus = asPositive(level.bonusPct, `${levelPath}.bonusPct`);
      if (bonus <= previousBonus) throw new Error(`${levelPath}.bonusPct: must grow with the level`);
      previousBonus = bonus;
    });
  }
  checkResearchTree(research);

  const troops = asObject(root.troops, 'troops');
  for (const key of Object.keys(troops)) {
    if (!(TROOP_IDS as readonly string[]).includes(key)) throw new Error(`troops.${key}: unknown troop`);
  }
  for (const id of TROOP_IDS) {
    const path = `troops.${id}`;
    const def = asObject(troops[id], path);
    asString(def.name, `${path}.name`);
    if (!isTroopType(def.type)) throw new Error(`${path}.type: unknown troop type`);
    asInt(def.tier, `${path}.tier`, 1);
    if (!(TRAINING_BUILDINGS as readonly string[]).includes(def.building)) {
      throw new Error(`${path}.building: not a training building`);
    }
    const needs = asInt(def.buildingLevel, `${path}.buildingLevel`, 1);
    if (needs > maxLevel) throw new Error(`${path}.buildingLevel: level above maxLevel`);
    for (const stat of ['attack', 'defense', 'health', 'speed', 'load'] as const) asPositive(def[stat], `${path}.${stat}`);
    checkBag(def.cost, `${path}.cost`);
    asInt(def.trainSec, `${path}.trainSec`, 1);
  }

  const army = asObject(root.army, 'army');
  asIntArray(army.batchByBuildingLevel, 'army.batchByBuildingLevel', maxLevel, 1);
  asIntArray(army.marchSlotsByCastleLevel, 'army.marchSlotsByCastleLevel', maxLevel, 1);
  asIntArray(army.marchSizeByCastleLevel, 'army.marchSizeByCastleLevel', maxLevel, 1);

  const battle = asObject(root.battle, 'battle');
  asInt(battle.maxRounds, 'battle.maxRounds', 1);
  asPositive(battle.damageScale, 'battle.damageScale');
  for (const key of ['randomPct', 'strongPct', 'weakPct'] as const) {
    const pct = battle[key];
    if (typeof pct !== 'number' || !(pct >= 0 && pct < 100)) throw new Error(`battle.${key}: expected 0..99`);
  }
  const strong = asObject(battle.strongAgainst, 'battle.strongAgainst');
  for (const type of TROOP_TYPES) {
    if (!isTroopType(strong[type]) || strong[type] === type) {
      throw new Error(`battle.strongAgainst.${type}: expected another troop type`);
    }
  }

  const hospital = asObject(root.hospital, 'hospital');
  const beds = asIntArray(hospital.capacityByLevel, 'hospital.capacityByLevel', maxLevel, 1);
  // An upgrade must never leave the hospital with fewer beds than wounded already in it.
  beds.forEach((count, i) => {
    if (i > 0 && count < beds[i - 1]!) throw new Error(`hospital.capacityByLevel[${i}]: must not go down`);
  });
  for (const key of ['woundedPct', 'healCostPct', 'healTimePct'] as const) {
    const pct = hospital[key];
    if (typeof pct !== 'number' || !(pct >= 0 && pct <= 100)) throw new Error(`hospital.${key}: expected 0..100`);
  }

  const pvp = asObject(root.pvp, 'pvp');
  asInt(pvp.newbieShieldSec, 'pvp.newbieShieldSec', 0);
  // At level 1 the shield would end before the newcomer's first minute.
  asInt(pvp.newbieShieldMaxCastle, 'pvp.newbieShieldMaxCastle', 2);
  asInt(pvp.repeatAttackCooldownSec, 'pvp.repeatAttackCooldownSec', 0);
  const openSafe = asInt(pvp.protectedWithoutWarehouse, 'pvp.protectedWithoutWarehouse', 0);
  const wall = asIntArray(pvp.wallDefensePctByLevel, 'pvp.wallDefensePctByLevel', maxLevel, 0);
  wall.forEach((pct, i) => {
    if (pct > 300) throw new Error(`pvp.wallDefensePctByLevel[${i}]: more than 300 % makes a wall unbeatable`);
    if (i > 0 && pct < wall[i - 1]!) throw new Error(`pvp.wallDefensePctByLevel[${i}]: must not go down`);
  });
  // What the warehouse protects: never more than it holds, never less than the level below or than no warehouse at all.
  const warehouseLevels = buildings.warehouse.levels as { capacity: number; protectedAmount: number }[];
  warehouseLevels.forEach((level, i) => {
    const path = `buildings.warehouse.levels[${i}].protectedAmount`;
    if (level.protectedAmount > level.capacity) throw new Error(`${path}: more than the warehouse holds`);
    const below = i > 0 ? warehouseLevels[i - 1]!.protectedAmount : openSafe;
    if (level.protectedAmount < below) throw new Error(`${path}: must not go down`);
  });
  if (typeof pvp.defenderWoundedPct !== 'number' || !(pvp.defenderWoundedPct >= 0 && pvp.defenderWoundedPct <= 100)) {
    throw new Error('pvp.defenderWoundedPct: expected 0..100');
  }

  asPositive(pvp.scoutSpeedTilesPerMin, 'pvp.scoutSpeedTilesPerMin');
  asInt(pvp.scoutSlots, 'pvp.scoutSlots', 1);

  const fog = asObject(root.fog, 'fog');
  asPositive(fog.homeRadius, 'fog.homeRadius');
  asPositive(fog.scoutRadius, 'fog.scoutRadius');
  asPositive(fog.pathRadius, 'fog.pathRadius');
  asPositive(fog.areaSide, 'fog.areaSide');
  asPositive(fog.areaLaneGap, 'fog.areaLaneGap');
  asPositive(fog.areaSightRadius, 'fog.areaSightRadius');

  const crystals = asObject(root.crystals, 'crystals');
  const fund = crystals.fundSharePct;
  if (typeof fund !== 'number' || !Number.isInteger(fund) || fund < 0 || fund > 100) throw new Error('crystals.fundSharePct: expected 0..100');
  asPositive(crystals.speedupPerMinute, 'crystals.speedupPerMinute');
  asInt(crystals.speedupMin, 'crystals.speedupMin', 1);
  if (!Array.isArray(crystals.shields) || crystals.shields.length === 0) throw new Error('crystals.shields: expected at least one shield');
  (crystals.shields as unknown[]).forEach((item, i) => {
    const shield = asObject(item, `crystals.shields[${i}]`);
    const hours = asInt(shield.hours, `crystals.shields[${i}].hours`, 1);
    asInt(shield.price, `crystals.shields[${i}].price`, 1);
    if (i > 0 && hours <= (crystals.shields as { hours: number }[])[i - 1]!.hours) throw new Error(`crystals.shields[${i}].hours: must grow`);
  });
  if (!Array.isArray(crystals.packs) || crystals.packs.length === 0) throw new Error('crystals.packs: expected at least one pack');
  (crystals.packs as unknown[]).forEach((item, i) => {
    const pack = asObject(item, `crystals.packs[${i}]`);
    // Telegram takes from 1 to 10 000 Stars in one payment.
    const stars = asInt(pack.stars, `crystals.packs[${i}].stars`, 1);
    if (stars > 10_000) throw new Error(`crystals.packs[${i}].stars: Telegram takes at most 10000 Stars at once`);
    asInt(pack.crystals, `crystals.packs[${i}].crystals`, 1);
    if (i > 0 && stars <= (crystals.packs as { stars: number }[])[i - 1]!.stars) throw new Error(`crystals.packs[${i}].stars: must grow`);
  });

  const power = asObject(root.power, 'power');
  asPositive(power.resourcesPerPoint, 'power.resourcesPerPoint');
  asInt(power.heroPerLevel, 'power.heroPerLevel', 0);
  const fighter = asObject(power.fighter, 'power.fighter');
  asPositive(fighter.healthWeight, 'power.fighter.healthWeight');
  asPositive(fighter.perPoint, 'power.fighter.perPoint');
  checkVip(root.vip);

  const heroes = asObject(root.heroes, 'heroes');
  asPositive(heroes.xpPerKill, 'heroes.xpPerKill');
  if (!Array.isArray(heroes.xpByLevel) || heroes.xpByLevel.length < 1) throw new Error('heroes.xpByLevel: expected at least one level');
  (heroes.xpByLevel as unknown[]).forEach((xp, i) => {
    const value = asInt(xp, `heroes.xpByLevel[${i}]`, 0);
    if (i === 0 && value !== 0) throw new Error('heroes.xpByLevel[0]: a new hero is at level 1, so the first entry is 0');
    if (i > 0 && value <= (heroes.xpByLevel as number[])[i - 1]!) throw new Error(`heroes.xpByLevel[${i}]: must grow`);
  });
  const heroList = asObject(heroes.list, 'heroes.list');
  for (const id of Object.keys(heroList)) {
    if (!(HERO_IDS as readonly string[]).includes(id)) throw new Error(`heroes.list.${id}: unknown hero`);
  }
  for (const id of HERO_IDS) {
    const path = `heroes.list.${id}`;
    const def = asObject(heroList[id], path);
    asString(def.name, `${path}.name`);
    if (!isTroopType(def.type)) throw new Error(`${path}.type: unknown troop type`);
    const hall = asInt(def.hallLevel, `${path}.hallLevel`, 1);
    if (hall > maxLevel) throw new Error(`${path}.hallLevel: level above maxLevel`);
    const pct = def.bonusPctPerLevel;
    // At the top level the bonus must stay a bonus, not a second army.
    if (typeof pct !== 'number' || !(pct >= 0) || pct * heroes.xpByLevel.length > 200) {
      throw new Error(`${path}.bonusPctPerLevel: expected 0 or more, and no more than 200 % at the top level`);
    }
    if (!(HERO_SKILLS as readonly string[]).includes(def.skill)) throw new Error(`${path}.skill: unknown skill`);
    const skillPct = def.skillPctPerLevel;
    // "Fewer losses" past 100 % would bring back more soldiers than fell.
    if (typeof skillPct !== 'number' || !(skillPct >= 0) || skillPct * heroes.xpByLevel.length > (def.skill === 'losses' ? 80 : 200)) {
      throw new Error(`${path}.skillPctPerLevel: expected 0 or more, and at the top level no more than 200 % (80 % for losses)`);
    }
    if (def.hireCost !== undefined) checkBag(def.hireCost, `${path}.hireCost`);
  }
  asInt(heroes.skillFromLevel, 'heroes.skillFromLevel', 1);
  const gear = asObject(heroes.gear, 'heroes.gear');
  const gearSlots = asObject(gear.slots, 'heroes.gear.slots');
  for (const slot of GEAR_SLOTS) asString(asObject(gearSlots[slot], `heroes.gear.slots.${slot}`).name, `heroes.gear.slots.${slot}.name`);
  if (!Array.isArray(gear.levels) || gear.levels.length < 1) throw new Error('heroes.gear.levels: expected at least one level');
  (gear.levels as unknown[]).forEach((raw, i) => {
    const path = `heroes.gear.levels[${i}]`;
    const level = asObject(raw, path);
    checkBag(level.cost, `${path}.cost`);
    const hall = asInt(level.hallLevel, `${path}.hallLevel`, 1);
    if (hall > maxLevel) throw new Error(`${path}.hallLevel: level above maxLevel`);
    const pct = asPositive(level.pct, `${path}.pct`);
    if (pct > 100) throw new Error(`${path}.pct: no more than 100 %`);
    const before = i > 0 ? (gear.levels as { pct: number; hallLevel: number }[])[i - 1]! : null;
    if (before && (pct <= before.pct || hall < before.hallLevel)) throw new Error(`${path}: the bonus must grow and the hall level must not fall`);
  });

  const alliance = asObject(root.alliance, 'alliance');
  asInt(alliance.maxMembers, 'alliance.maxMembers', 2);
  const founding = asInt(alliance.createEmbassyLevel, 'alliance.createEmbassyLevel', 0);
  if (founding > maxLevel) throw new Error('alliance.createEmbassyLevel: level above maxLevel');
  asInt(alliance.helpBase, 'alliance.helpBase', 0);
  asInt(alliance.helpPerEmbassyLevel, 'alliance.helpPerEmbassyLevel', 0);
  if (typeof alliance.helpCutPct !== 'number' || !(alliance.helpCutPct >= 0 && alliance.helpCutPct <= 50)) {
    throw new Error('alliance.helpCutPct: expected 0..50');
  }
  asInt(alliance.helpCutMinSec, 'alliance.helpCutMinSec', 0);
  asInt(alliance.chatKeep, 'alliance.chatKeep', 1);
  asInt(alliance.kickBanHours, 'alliance.kickBanHours', 0);
  asIntArray(alliance.reinforceCapacityByEmbassyLevel, 'alliance.reinforceCapacityByEmbassyLevel', maxLevel, 0);
  asIntArray(alliance.rallyCapacityByEmbassyLevel, 'alliance.rallyCapacityByEmbassyLevel', maxLevel, 1);
  const waits = alliance.rallyWaitMinutes;
  if (!Array.isArray(waits) || waits.length === 0) throw new Error('alliance.rallyWaitMinutes: expected a list of minutes');
  waits.forEach((item: unknown, i: number) => asInt(item, `alliance.rallyWaitMinutes[${i}]`, 1));
  const centerCosts = alliance.centerTrophies;
  if (!Array.isArray(centerCosts) || centerCosts.length === 0) throw new Error('alliance.centerTrophies: expected a list of prices');
  centerCosts.forEach((item: unknown, i: number) => asInt(item, `alliance.centerTrophies[${i}]`, 1));
  const centerPct = alliance.centerMarchPct;
  if (!Array.isArray(centerPct) || centerPct.length !== centerCosts.length) {
    throw new Error('alliance.centerMarchPct: expected one bonus per level of alliance.centerTrophies');
  }
  centerPct.forEach((item: unknown, i: number) => {
    asInt(item, `alliance.centerMarchPct[${i}]`, 0);
    if (i > 0 && (item as number) < (centerPct[i - 1] as number)) throw new Error('alliance.centerMarchPct: a level never gives less than the one below');
  });

  const territory = asObject(root.territory, 'territory');
  checkBag(territory.flagCost, 'territory.flagCost');
  asInt(territory.flagBuildSec, 'territory.flagBuildSec', 0);
  asInt(territory.flagRadius, 'territory.flagRadius', 0);
  asInt(territory.flagsBase, 'territory.flagsBase', 1);
  asInt(territory.membersPerFlag, 'territory.membersPerFlag', 1);
  asInt(territory.speedBonusPct, 'territory.speedBonusPct', 0);

  const forts = asObject(root.forts, 'forts');
  for (const type of ['fort', 'fortress', 'outerGate', 'innerGate', 'throneGate'] as const) {
    const def = asObject(forts[type], `forts.${type}`);
    const guards = asObject(def.guards, `forts.${type}.guards`);
    for (const [id, count] of Object.entries(guards)) {
      if (!(TROOP_IDS as readonly string[]).includes(id)) throw new Error(`forts.${type}.guards.${id}: unknown troop`);
      asInt(count, `forts.${type}.guards.${id}`, 1);
    }
    asInt(def.capacity, `forts.${type}.capacity`, 1);
    asInt(def.radius, `forts.${type}.radius`, 0);
    asInt(def.productionPct, `forts.${type}.productionPct`, 0);
  }
  asInt(forts.productionCapPct, 'forts.productionCapPct', 0);
  asInt(forts.peaceSec, 'forts.peaceSec', 0);
  asInt(forts.reachTiles, 'forts.reachTiles', 0);

  const stamina = asObject(root.stamina, 'stamina');
  asInt(stamina.max, 'stamina.max', 1);
  asPositive(stamina.regenPerHour, 'stamina.regenPerHour');
  const huntCost = asInt(stamina.huntCost, 'stamina.huntCost', 0);
  if (huntCost > stamina.max) throw new Error('stamina.huntCost: more than stamina.max, no hunt would ever be possible');

  checkWeeks(root.weeks);
  checkDaily(root.daily, root.login);
  const invites = asObject(root.invites, 'invites');
  if (asInt(invites.needCastle, 'invites.needCastle', 2) > maxLevel) throw new Error('invites.needCastle: above the highest castle level');
  checkBag(invites.inviterReward, 'invites.inviterReward');
  asPositive(invites.inviteeHours, 'invites.inviteeHours');
  asInt(invites.maxRewarded, 'invites.maxRewarded', 1);
  asInt(invites.nearTiles, 'invites.nearTiles', 2);
  const asleep: unknown[] = root.asleep;
  if (!Array.isArray(asleep) || asleep.length === 0) throw new Error('asleep: expected at least one row');
  asleep.forEach((row, i) => {
    const entry = asObject(row, `asleep[${i}]`);
    const castle = asInt(entry.castle, `asleep[${i}].castle`, 1);
    asInt(entry.days, `asleep[${i}].days`, 1);
    const before = i === 0 ? 0 : (asleep[i - 1] as { castle: number }).castle;
    if (i === 0 ? castle !== 1 : castle <= before) throw new Error(`asleep[${i}].castle: rows go up from castle 1`);
  });
  checkEvents(root.events);

  const monsters = asObject(root.monsters, 'monsters');
  asInt(monsters.respawnSec, 'monsters.respawnSec', 0);
  asInt(monsters.bandLevels, 'monsters.bandLevels', 1);
  // The kind of a camp is the subtype of its tile: the map generator places this many kinds.
  if (!Array.isArray(monsters.kinds) || monsters.kinds.length !== MONSTER_KINDS) {
    throw new Error(`monsters.kinds: expected ${MONSTER_KINDS} kinds`);
  }
  monsters.kinds.forEach((kindRaw: unknown, i: number) => {
    const path = `monsters.kinds[${i}]`;
    const kind = asObject(kindRaw, path);
    if (!isTroopType(kind.type)) throw new Error(`${path}.type: unknown troop type`);
    if (!Array.isArray(kind.names) || kind.names.length === 0) throw new Error(`${path}.names: expected at least one name`);
    kind.names.forEach((name: unknown, j: number) => asString(name, `${path}.names[${j}]`));
  });
  // The map generator places monsters up to level 30.
  if (!Array.isArray(monsters.levels) || monsters.levels.length < 30) {
    throw new Error('monsters.levels: expected at least 30 levels');
  }
  monsters.levels.forEach((levelRaw: unknown, i: number) => {
    const path = `monsters.levels[${i}]`;
    const def = asObject(levelRaw, path);
    asInt(def.count, `${path}.count`, 1);
    for (const stat of ['attack', 'defense', 'health'] as const) asPositive(def[stat], `${path}.${stat}`);
    checkBag(def.reward, `${path}.reward`);
  });

  const bosses = asObject(root.bosses, 'bosses');
  asInt(bosses.respawnSec, 'bosses.respawnSec', 1);
  asInt(bosses.healSec, 'bosses.healSec', 1);
  if (!Array.isArray(bosses.levels) || bosses.levels.length < BOSS_LEVELS) throw new Error(`bosses.levels: expected at least ${BOSS_LEVELS} levels`);
  bosses.levels.forEach((levelRaw: unknown, i: number) => {
    const path = `bosses.levels[${i}]`;
    const def = asObject(levelRaw, path);
    asString(def.name, `${path}.name`);
    if (!isTroopType(def.type)) throw new Error(`${path}.type: unknown troop type`);
    asInt(def.count, `${path}.count`, 1);
    for (const stat of ['attack', 'defense', 'health'] as const) asPositive(def[stat], `${path}.${stat}`);
    checkBag(def.reward, `${path}.reward`);
    asInt(def.trophies, `${path}.trophies`, 1);
  });

  if (!Array.isArray(root.quests)) throw new Error('quests: expected an array');
  const questIds = new Set<string>();
  root.quests.forEach((questRaw: unknown, i: number) => {
    const path = `quests[${i}]`;
    const quest = asObject(questRaw, path);
    const id = asString(quest.id, `${path}.id`);
    if (questIds.has(id)) throw new Error(`${path}.id: duplicate quest id "${id}"`);
    questIds.add(id);
    asString(quest.title, `${path}.title`);
    checkBag(quest.reward, `${path}.reward`);
    const goal = asObject(quest.goal, `${path}.goal`);
    if ('building' in goal) {
      if (!isBuildingId(goal.building)) throw new Error(`${path}.goal.building: unknown building`);
      const level = asInt(goal.level, `${path}.goal.level`, 1);
      if (level > maxLevel) throw new Error(`${path}.goal.level: level above maxLevel`);
    } else if ('research' in goal) {
      if (!isResearchId(goal.research)) throw new Error(`${path}.goal.research: unknown research`);
      const level = asInt(goal.level, `${path}.goal.level`, 1);
      if (level > research[goal.research].levels.length) throw new Error(`${path}.goal.level: no such research level`);
    } else if ('heroLevel' in goal) {
      const level = asInt(goal.heroLevel, `${path}.goal.heroLevel`, 1);
      if (level > heroes.xpByLevel.length) throw new Error(`${path}.goal.heroLevel: no such hero level`);
    } else {
      const counter = QUEST_COUNTERS.find((key) => key in goal);
      if (!counter || Object.keys(goal).length !== 1) throw new Error(`${path}.goal: unknown kind of goal`);
      asInt(goal[counter], `${path}.goal.${counter}`, 1);
    }
  });
  checkFeats(root.feats);
  checkItems(root);
  checkSecretShop(root);
  checkAllianceShop(root);
  return raw as Balance;
}

/**
 * The secret shop (Р-139): a bundle names resources and what may pay for it, an item lot names known
 * items and a list price in crystals. Crystals never buy resources: no resource or crystal packs for crystals.
 */
function checkSecretShop(root: Record<string, any>): void {
  const shop = asObject(root.secretShop, 'secretShop');
  asInt(shop.refreshHours, 'secretShop.refreshHours', 1);
  if (24 % shop.refreshHours !== 0) throw new Error('secretShop.refreshHours: must divide a day');
  if (!Array.isArray(shop.refreshCrystals)) throw new Error('secretShop.refreshCrystals: expected a list');
  shop.refreshCrystals.forEach((price: unknown, i: number) => asInt(price, `secretShop.refreshCrystals[${i}]`, 1));
  const offers = asObject(shop.offers, 'secretShop.offers');
  const kinds = { bundle: 0, item: 0 };
  for (const [id, raw] of Object.entries(offers)) {
    const path = `secretShop.offers.${id}`;
    const offer = asObject(raw, path);
    asInt(offer.weight, `${path}.weight`, 1);
    if (offer.minCastle !== undefined) asInt(offer.minCastle, `${path}.minCastle`, 1);
    if (!Array.isArray(offer.discountPct) || offer.discountPct.length === 0) throw new Error(`${path}.discountPct: expected a list`);
    offer.discountPct.forEach((pct: unknown, i: number) => {
      if (asInt(pct, `${path}.discountPct[${i}]`, 1) > 90) throw new Error(`${path}.discountPct[${i}]: at most 90`);
    });
    if ('hours' in offer) {
      const hours = asObject(offer.hours, `${path}.hours`);
      if (Object.keys(hours).length === 0) throw new Error(`${path}.hours: expected a resource`);
      for (const [res, h] of Object.entries(hours)) {
        if (!isResourceId(res)) throw new Error(`${path}.hours.${res}: unknown resource`);
        asPositive(h, `${path}.hours.${res}`);
      }
      if (!Array.isArray(offer.pay) || offer.pay.length === 0) throw new Error(`${path}.pay: expected a list`);
      for (const res of offer.pay) {
        if (!isResourceId(res)) throw new Error(`${path}.pay: unknown resource`);
        if (res in hours) throw new Error(`${path}.pay.${res}: a bundle is not paid in its own resource`);
      }
      kinds.bundle++;
    } else if ('items' in offer) {
      const items = asObject(offer.items, `${path}.items`);
      if (Object.keys(items).length === 0) throw new Error(`${path}.items: expected an item`);
      for (const [item, count] of Object.entries(items)) {
        const def = root.items[item];
        if (!def) throw new Error(`${path}.items.${item}: unknown item`);
        if ('resource' in def || 'crystals' in def) throw new Error(`${path}.items.${item}: crystals buy neither resources nor crystals`);
        if ('identity' in def) throw new Error(`${path}.items.${item}: a change of identity is a fixed lot, never a discount`);
        asInt(count, `${path}.items.${item}`, 1);
      }
      asInt(offer.crystals, `${path}.crystals`, 1);
      kinds.item++;
    } else {
      throw new Error(`${path}: neither a bundle nor items`);
    }
  }
  if (kinds.bundle === 0 || kinds.item === 0) throw new Error('secretShop.offers: expected both bundles and items');
  for (const [id, raw] of Object.entries(asObject(shop.fixed, 'secretShop.fixed'))) {
    const path = `secretShop.fixed.${id}`;
    const lot = asObject(raw, path);
    const items = asObject(lot.items, `${path}.items`);
    if (Object.keys(items).length === 0) throw new Error(`${path}.items: expected an item`);
    for (const [item, count] of Object.entries(items)) {
      const def = root.items[item];
      if (!def) throw new Error(`${path}.items.${item}: unknown item`);
      if ('resource' in def || 'crystals' in def) throw new Error(`${path}.items.${item}: crystals buy neither resources nor crystals`);
      asInt(count, `${path}.items.${item}`, 1);
    }
    asInt(lot.crystals, `${path}.crystals`, 1);
  }
  const identity = asObject(root.identity, 'identity');
  asInt(identity.cooldownDays, 'identity.cooldownDays', 1);
  asInt(identity.moveTiles, 'identity.moveTiles', 1);
}

/**
 * Alliance points and the alliance shop (Р-143, Р-153): every source pays a whole number; the shop
 * sells known items and hours of production once each, never crystals and never fixed packs of
 * resources, for a price and with a daily or a weekly limit.
 */
function checkAllianceShop(root: Record<string, any>): void {
  const points = asObject(root.alliance.points, 'alliance.points');
  asInt(points.perTrophy, 'alliance.points.perTrophy', 0);
  const forts = asObject(points.forts, 'alliance.points.forts');
  for (const type of Object.keys(root.forts).filter((key) => typeof root.forts[key] === 'object')) {
    asInt(forts[type], `alliance.points.forts.${type}`, 0);
  }
  if (!Array.isArray(points.eventGoals)) throw new Error('alliance.points.eventGoals: expected a list');
  points.eventGoals.forEach((value: unknown, i: number) => asInt(value, `alliance.points.eventGoals[${i}]`, 0));
  asInt(points.perHelp, 'alliance.points.perHelp', 0);
  asInt(points.helpDailyCap, 'alliance.points.helpDailyCap', 0);
  const shop = root.alliance.shop;
  if (!Array.isArray(shop) || shop.length === 0) throw new Error('alliance.shop: expected a list of lots');
  const seen = new Set<string>();
  shop.forEach((raw: unknown, i: number) => {
    const path = `alliance.shop[${i}]`;
    const lot = asObject(raw, path);
    let id: string;
    if ('resource' in lot) {
      if ('item' in lot) throw new Error(`${path}: an item or a resource, not both`);
      if (!(RESOURCE_IDS as readonly string[]).includes(lot.resource)) throw new Error(`${path}.resource: unknown resource`);
      id = `${lot.resource}_${asPositive(lot.hours, `${path}.hours`)}h`;
    } else {
      const def = typeof lot.item === 'string' && Object.hasOwn(root.items, lot.item) ? root.items[lot.item] : null;
      if (!def) throw new Error(`${path}.item: unknown item`);
      if ('crystals' in def) throw new Error(`${path}.item: the alliance shop sells no crystals`);
      if ('identity' in def) throw new Error(`${path}.item: a change of identity is sold only in the secret shop`);
      // A fixed pack is nothing to a great castle and a fortune to a small one: resources are sold by hours of production.
      if ('resource' in def) throw new Error(`${path}.item: the alliance shop sells resources as hours of production, not as packs`);
      id = lot.item;
    }
    if (seen.has(id)) throw new Error(`${path}: ${id} is sold twice`);
    seen.add(id);
    asInt(lot.price, `${path}.price`, 1);
    if ((lot.daily === undefined) === (lot.weekly === undefined)) throw new Error(`${path}: expected a daily or a weekly limit, one of the two`);
    if (lot.daily !== undefined) asInt(lot.daily, `${path}.daily`, 1);
    else asInt(lot.weekly, `${path}.weekly`, 1);
  });
}

/** The items table, and every bag of items a reward gives names items of it. */
function checkItems(root: Record<string, any>): void {
  const items = asObject(root.items, 'items');
  if (Object.keys(items).length === 0) throw new Error('items: expected at least one item');
  for (const [id, raw] of Object.entries(items)) {
    const path = `items.${id}`;
    const def = asObject(raw, path);
    if ('speedup' in def) {
      if (!(SPEEDUP_KINDS as readonly string[]).includes(def.speedup)) throw new Error(`${path}.speedup: unknown kind`);
      asInt(def.minutes, `${path}.minutes`, 1);
    } else if ('resource' in def) {
      if (!(RESOURCE_IDS as readonly string[]).includes(def.resource)) throw new Error(`${path}.resource: unknown resource`);
      asInt(def.amount, `${path}.amount`, 1);
    } else if ('shield' in def) {
      if (!(SHIELD_KINDS as readonly string[]).includes(def.shield)) throw new Error(`${path}.shield: unknown kind`);
      asInt(def.hours, `${path}.hours`, 1);
    } else if ('queue' in def) {
      if (!(QUEUE_KINDS as readonly string[]).includes(def.queue)) throw new Error(`${path}.queue: unknown kind`);
      asInt(def.hours, `${path}.hours`, 1);
    } else if ('crystals' in def) {
      asInt(def.crystals, `${path}.crystals`, 1);
    } else if ('identity' in def) {
      if (def.identity !== true) throw new Error(`${path}.identity: expected true`);
    } else if ('teleport' in def) {
      if (!(TELEPORT_KINDS as readonly string[]).includes(def.teleport)) throw new Error(`${path}.teleport: unknown kind`);
    } else {
      throw new Error(`${path}: neither a speedup, a resource pack, a shield, a queue, crystals, an identity nor a teleport`);
    }
  }
  // The crystal shop sells items into the inventory (Р-146): never resources or crystals, each item once.
  const sold = root.crystals?.items;
  if (!Array.isArray(sold)) throw new Error('crystals.items: expected a list');
  const soldIds = new Set<string>();
  sold.forEach((raw: unknown, i: number) => {
    const path = `crystals.items[${i}]`;
    const lot = asObject(raw, path);
    const def = typeof lot.item === 'string' && Object.hasOwn(items, lot.item) ? items[lot.item] : null;
    if (!def) throw new Error(`${path}.item: unknown item`);
    if ('resource' in def || 'crystals' in def) throw new Error(`${path}.item: crystals buy neither resources nor crystals`);
    if (soldIds.has(lot.item)) throw new Error(`${path}.item: sold twice`);
    soldIds.add(lot.item);
    asInt(lot.price, `${path}.price`, 1);
  });
  const bag = (value: unknown, path: string): void => {
    if (value === undefined) return;
    for (const [id, count] of Object.entries(asObject(value, path))) {
      if (!(id in items)) throw new Error(`${path}.${id}: unknown item`);
      // A new identity is only bought, for crystals, in the secret shop (Р-148): no reward gives it.
      if ('identity' in items[id]) throw new Error(`${path}.${id}: a change of identity is not a reward`);
      // Crystals come only for money (Р-152): the game prints none, so no reward of the tables gives them.
      if ('crystals' in items[id]) throw new Error(`${path}.${id}: crystals are not a reward`);
      asInt(count, `${path}.${id}`, 1);
    }
  };
  const login = root.login as { hoursByDay: unknown[]; itemsByDay?: unknown };
  if (!Array.isArray(login.itemsByDay) || login.itemsByDay.length !== login.hoursByDay.length) {
    throw new Error('login.itemsByDay: expected one bag for each day of login.hoursByDay');
  }
  login.itemsByDay.forEach((value: unknown, i: number) => bag(value, `login.itemsByDay[${i}]`));
  (root.daily.chests as { items?: unknown }[]).forEach((chest, i) => bag(chest.items, `daily.chests[${i}].items`));
  for (const [id, def] of Object.entries(root.events.list as Record<string, { goals: { items?: unknown }[] }>)) {
    def.goals.forEach((goal, i) => bag(goal.items, `events.list.${id}.goals[${i}].items`));
  }
  (root.events.places as { items?: unknown }[]).forEach((place, i) => bag(place.items, `events.places[${i}].items`));
  (root.bosses.levels as { items?: unknown }[]).forEach((boss, i) => bag(boss.items, `bosses.levels[${i}].items`));
  (root.quests as { items?: unknown }[]).forEach((quest, i) => bag(quest.items, `quests[${i}].items`));
  const drops = root.monsters.drops;
  if (!Array.isArray(drops) || drops.length === 0) throw new Error('monsters.drops: expected a list');
  let from = 0;
  drops.forEach((raw: unknown, i: number) => {
    const row = asObject(raw, `monsters.drops[${i}]`);
    const level = asInt(row.fromLevel, `monsters.drops[${i}].fromLevel`, 1);
    if (level <= from) throw new Error(`monsters.drops[${i}].fromLevel: must grow`);
    from = level;
    bag(row.items, `monsters.drops[${i}].items`);
  });
}

/**
 * The academy's trees (Р-145): every node has its own place in its tab, and what it requires is a
 * level that exists, in the same tab, in a column to the left (so there are no loops), and open at an
 * academy level no higher than the node's own first level: the tree never asks for more academy than the node does.
 */
function checkResearchTree(research: Record<string, any>): void {
  const places = new Set<string>();
  for (const id of RESEARCH_IDS) {
    const path = `research.${id}`;
    const def = research[id];
    const tree = asObject(def.tree, `${path}.tree`);
    const col = asInt(tree.col, `${path}.tree.col`, 0);
    asInt(tree.row, `${path}.tree.row`, 0);
    const place = `${def.branch} ${col} ${tree.row}`;
    if (places.has(place)) throw new Error(`${path}.tree: another research stands there`);
    places.add(place);
    if (def.requires === undefined) continue;
    if (!Array.isArray(def.requires) || def.requires.length === 0) throw new Error(`${path}.requires: expected a list`);
    const firstAcademy = def.levels[0].academyLevel as number;
    def.requires.forEach((raw: unknown, i: number) => {
      const reqPath = `${path}.requires[${i}]`;
      const req = asObject(raw, reqPath);
      if (!isResearchId(req.research)) throw new Error(`${reqPath}.research: unknown research`);
      const other = research[req.research];
      const level = asInt(req.level, `${reqPath}.level`, 1);
      if (level > other.levels.length) throw new Error(`${reqPath}.level: no such research level`);
      if (other.branch !== def.branch) throw new Error(`${reqPath}: must be in the same tab`);
      if (!(other.tree?.col < col)) throw new Error(`${reqPath}: must stand in a column to the left`);
      if (other.levels[level - 1].academyLevel > firstAcademy) throw new Error(`${reqPath}: needs a higher academy than the research itself`);
    });
  }
}

function asPositive(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${path}: expected a positive number`);
  }
  return value;
}

function asIntArray(value: unknown, path: string, length: number, min: number): number[] {
  if (!Array.isArray(value) || value.length !== length) throw new Error(`${path}: expected ${length} numbers`);
  value.forEach((item: unknown, i: number) => asInt(item, `${path}[${i}]`, min));
  return value as number[];
}

function isResourceId(value: unknown): value is ResourceId {
  return typeof value === 'string' && (RESOURCE_IDS as readonly string[]).includes(value);
}

function isTroopType(value: unknown): value is TroopType {
  return typeof value === 'string' && (TROOP_TYPES as readonly string[]).includes(value);
}

function isResearchId(value: unknown): value is ResearchId {
  return typeof value === 'string' && (RESEARCH_IDS as readonly string[]).includes(value);
}

function isBuildingId(value: unknown): value is BuildingId {
  return typeof value === 'string' && (BUILDING_IDS as readonly string[]).includes(value);
}

function asObject(value: unknown, path: string): Record<string, any> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path}: expected an object`);
  }
  return value as Record<string, any>;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${path}: expected a non-empty string`);
  return value;
}

function asInt(value: unknown, path: string, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new Error(`${path}: expected an integer >= ${min}`);
  }
  return value;
}

/** Power of a level: absent, or a number not below zero. */
function checkPower(value: unknown, path: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${path}: expected a number not below zero`);
}

function checkBag(value: unknown, path: string): ResourceBag {
  const bag = asObject(value, path);
  for (const [key, amount] of Object.entries(bag)) {
    if (!isResourceId(key)) throw new Error(`${path}.${key}: unknown resource`);
    asInt(amount, `${path}.${key}`, 0);
  }
  return bag as ResourceBag;
}

function checkBuildingLevels(value: unknown, path: string, maxLevel: number): void {
  const map = asObject(value, path);
  for (const [key, level] of Object.entries(map)) {
    if (!isBuildingId(key)) throw new Error(`${path}.${key}: unknown building`);
    const n = asInt(level, `${path}.${key}`, 1);
    if (n > maxLevel) throw new Error(`${path}.${key}: level above maxLevel`);
  }
}

function checkLevelKey(key: string, path: string, maxLevel: number): void {
  const n = Number(key);
  if (!Number.isInteger(n) || n < 2 || n > maxLevel) {
    throw new Error(`${path}.${key}: key must be a castle level from 2 to ${maxLevel}`);
  }
}

/** The id of the week that comes when no other may: the one a missed or first week gets. */
export const CALM_WEEK = 'calm';

function checkWeeks(raw: unknown): void {
  const weeks = asObject(raw, 'weeks');
  const announce = asInt(weeks.announceHours, 'weeks.announceHours', 0);
  if (announce > 6 * 24) throw new Error('weeks.announceHours: a week must be proclaimed after the previous one has begun');
  const list = asObject(weeks.list, 'weeks.list');
  const calm = asObject(list[CALM_WEEK], `weeks.list.${CALM_WEEK}`);
  if (Array.isArray(calm.effects) && (calm.effects as { kind?: unknown }[]).some((effect) => effect?.kind === 'plague')) {
    throw new Error(`weeks.list.${CALM_WEEK}: the calm week is the safe one, it cannot strike`);
  }
  for (const [id, value] of Object.entries(list)) {
    const path = `weeks.list.${id}`;
    if (!/^[a-z][a-zA-Z0-9]*$/.test(id)) throw new Error(`${path}: bad id`);
    const def = asObject(value, path);
    asString(def.name, `${path}.name`);
    asString(def.description, `${path}.description`);
    asInt(def.weight, `${path}.weight`, 0);
    asInt(def.minGapWeeks, `${path}.minGapWeeks`, 1);
    if (def.notBeforeWeeks !== undefined) asInt(def.notBeforeWeeks, `${path}.notBeforeWeeks`, 0);
    if (!Array.isArray(def.effects)) throw new Error(`${path}.effects: expected a list`);
    const seen = new Set<string>();
    (def.effects as unknown[]).forEach((item, i) => {
      const effect = asObject(item, `${path}.effects[${i}]`);
      const kind = effect.kind;
      if (typeof kind !== 'string' || seen.has(kind)) throw new Error(`${path}.effects[${i}].kind: unknown or repeated`);
      seen.add(kind);
      if (kind === 'plague') {
        const loss = asInt(effect.lossPct, `${path}.effects[${i}].lossPct`, 1);
        if (loss > 100) throw new Error(`${path}.effects[${i}].lossPct: expected 1..100`);
        return;
      }
      if (!(WEEK_SCALES as readonly string[]).includes(kind)) throw new Error(`${path}.effects[${i}].kind: unknown effect`);
      const pct = effect.pct;
      // Nothing may fall to zero: a free build, an instant march or a castle with no protection at all.
      if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= -90 || pct > 400) {
        throw new Error(`${path}.effects[${i}].pct: expected more than -90 and at most 400`);
      }
    });
  }
}

function checkDaily(rawDaily: unknown, rawLogin: unknown): void {
  const daily = asObject(rawDaily, 'daily');
  asInt(daily.minPerHour, 'daily.minPerHour', 0);
  if (!Array.isArray(daily.tasks) || daily.tasks.length === 0) throw new Error('daily.tasks: expected a list');
  const ids = new Set<string>();
  let points = 0;
  (daily.tasks as unknown[]).forEach((raw, i) => {
    const path = `daily.tasks[${i}]`;
    const task = asObject(raw, path);
    const id = asString(task.id, `${path}.id`);
    if (ids.has(id)) throw new Error(`${path}.id: repeated`);
    ids.add(id);
    asString(task.title, `${path}.title`);
    if (!(DAILY_COUNTERS as readonly string[]).includes(task.counter)) throw new Error(`${path}.counter: unknown counter`);
    asInt(task.need, `${path}.need`, 1);
    points += asInt(task.points, `${path}.points`, 1);
  });
  if (!Array.isArray(daily.chests) || daily.chests.length === 0) throw new Error('daily.chests: expected a list');
  let last = 0;
  (daily.chests as unknown[]).forEach((raw, i) => {
    const path = `daily.chests[${i}]`;
    const chest = asObject(raw, path);
    const need = asInt(chest.points, `${path}.points`, 1);
    if (need <= last) throw new Error(`${path}.points: must grow`);
    if (need > points) throw new Error(`${path}.points: more than all the tasks give`);
    last = need;
    asPositive(chest.hours, `${path}.hours`);
  });
  const login = asObject(rawLogin, 'login');
  if (!Array.isArray(login.hoursByDay) || login.hoursByDay.length === 0) throw new Error('login.hoursByDay: expected a list');
  (login.hoursByDay as unknown[]).forEach((hours, i) => asPositive(hours, `login.hoursByDay[${i}]`));
}

function checkFeats(raw: unknown): void {
  if (!Array.isArray(raw)) throw new Error('feats: expected an array');
  const ids = new Set<string>();
  raw.forEach((featRaw: unknown, i: number) => {
    const path = `feats[${i}]`;
    const feat = asObject(featRaw, path);
    const id = asString(feat.id, `${path}.id`);
    if (ids.has(id)) throw new Error(`${path}.id: repeated`);
    ids.add(id);
    asString(feat.title, `${path}.title`);
    if (!(DAILY_COUNTERS as readonly string[]).includes(feat.counter)) throw new Error(`${path}.counter: unknown counter`);
    if (!Array.isArray(feat.steps) || feat.steps.length === 0) throw new Error(`${path}.steps: expected a list`);
    let last = 0;
    (feat.steps as unknown[]).forEach((stepRaw, j) => {
      const stepPath = `${path}.steps[${j}]`;
      const step = asObject(stepRaw, stepPath);
      const need = asInt(step.need, `${stepPath}.need`, 1);
      if (need <= last) throw new Error(`${stepPath}.need: must grow`);
      last = need;
      asPositive(step.hours, `${stepPath}.hours`);
    });
  });
}

function checkEvents(raw: unknown): void {
  const events = asObject(raw, 'events');
  const startDay = asInt(events.startDay, 'events.startDay', 0);
  const days = asInt(events.days, 'events.days', 1);
  if (startDay + days > 7) throw new Error('events: an event must end within its week');
  const list = asObject(events.list, 'events.list');
  for (const [id, rawDef] of Object.entries(list)) {
    const path = `events.list.${id}`;
    const def = asObject(rawDef, path);
    asString(def.name, `${path}.name`);
    asString(def.description, `${path}.description`);
    const points = asObject(def.points, `${path}.points`);
    if (Object.keys(points).length === 0) throw new Error(`${path}.points: counts nothing`);
    for (const [counter, value] of Object.entries(points)) {
      if (!(EVENT_COUNTERS as readonly string[]).includes(counter)) throw new Error(`${path}.points.${counter}: unknown counter`);
      asPositive(value, `${path}.points.${counter}`);
    }
    if (!Array.isArray(def.goals) || def.goals.length === 0) throw new Error(`${path}.goals: expected a list`);
    let last = 0;
    (def.goals as unknown[]).forEach((rawGoal, i) => {
      const goal = asObject(rawGoal, `${path}.goals[${i}]`);
      const need = asInt(goal.points, `${path}.goals[${i}].points`, 1);
      if (need <= last) throw new Error(`${path}.goals[${i}].points: must grow`);
      last = need;
      asPositive(goal.hours, `${path}.goals[${i}].hours`);
    });
  }
  if (!Array.isArray(events.order) || events.order.length === 0) throw new Error('events.order: expected a list');
  (events.order as unknown[]).forEach((id, i) => {
    if (typeof id !== 'string' || !(id in list)) throw new Error(`events.order[${i}]: unknown event`);
  });
  if (!Array.isArray(events.places) || events.places.length === 0) throw new Error('events.places: expected a list');
  let upTo = 0;
  (events.places as unknown[]).forEach((rawPlace, i) => {
    const place = asObject(rawPlace, `events.places[${i}]`);
    const next = asInt(place.upTo, `events.places[${i}].upTo`, 1);
    if (next <= upTo) throw new Error(`events.places[${i}].upTo: must grow`);
    upTo = next;
    asPositive(place.hours, `events.places[${i}].hours`);
  });
}

function checkVip(raw: unknown): void {
  const vip = asObject(raw, 'vip');
  asInt(vip.pointsPerCrystal, 'vip.pointsPerCrystal', 1);
  if (!Array.isArray(vip.offers) || vip.offers.length === 0) throw new Error('vip.offers: expected at least one offer');
  let smaller = 0;
  (vip.offers as unknown[]).forEach((value, i) => {
    const points = asInt(value, `vip.offers[${i}]`, 1);
    if (points <= smaller) throw new Error(`vip.offers[${i}]: must grow`);
    smaller = points;
  });
  if (!Array.isArray(vip.levels) || vip.levels.length === 0) throw new Error('vip.levels: expected at least one level');
  const keys = ['productionPct', 'buildSpeedPct', 'marchSpeedPct', 'caravanCapacityPct', 'freeSpeedupMin', 'power', 'extraBuildQueues', 'extraResearchQueues', 'extraMarches'] as const;
  let before: Record<string, number> | null = null;
  (vip.levels as unknown[]).forEach((item, i) => {
    const path = `vip.levels[${i}]`;
    const level = asObject(item, path);
    const row: Record<string, number> = { points: asInt(level.points, `${path}.points`, 1) };
    for (const key of keys) row[key] = asInt(level[key], `${path}.${key}`, 0);
    if (row.productionPct! > 100 || row.buildSpeedPct! > 100 || row.marchSpeedPct! > 100 || row.caravanCapacityPct! > 100) {
      throw new Error(`${path}: a VIP bonus above 100 % is a mistake`);
    }
    if (row.extraBuildQueues! > 2 || row.extraResearchQueues! > 2) throw new Error(`${path}: a city has at most two extra queues of a kind`);
    // A higher level never takes away what a lower one gave.
    if (before) {
      if (row.points! <= before.points!) throw new Error(`${path}.points: must grow`);
      for (const key of keys) if (row[key]! < before[key]!) throw new Error(`${path}.${key}: must not go down`);
    }
    before = row;
  });
}

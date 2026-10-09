/**
 * Balance lives in data (shared/balance/*.json), not in code.
 * The server loads it as config, so numbers change without a release.
 */

export const RESOURCE_IDS = ['food', 'wood', 'stone', 'gold'] as const;
export type ResourceId = (typeof RESOURCE_IDS)[number];

export type ResourceBag = Partial<Record<ResourceId, number>>;
export type Resources = Record<ResourceId, number>;

export const BUILDING_IDS = [
  'castle',
  'farm',
  'sawmill',
  'quarry',
  'goldMine',
  'warehouse',
  'wall',
  'barracks',
  'range',
  'stable',
  'siegeWorkshop',
  'hospital',
  'watchtower',
  'academy',
  'heroHall',
  'embassy',
  'market',
  'scoutCamp',
  'builderHut',
  'secretShop',
] as const;
export type BuildingId = (typeof BUILDING_IDS)[number];

/**
 * Buildings that give resources. They do not have a place of their own in the castle:
 * the player puts them on the plots of the yard, several of a kind if he likes (see plots.ts).
 */
export const PRODUCTION_BUILDINGS = ['farm', 'sawmill', 'quarry', 'goldMine'] as const;
export type ProductionBuilding = (typeof PRODUCTION_BUILDINGS)[number];

export function isProductionBuilding(id: string): id is ProductionBuilding {
  return (PRODUCTION_BUILDINGS as readonly string[]).includes(id);
}

export interface BuildingLevel {
  /** Price of reaching this level from the previous one. */
  cost: ResourceBag;
  /** Build time in seconds. */
  timeSec: number;
  /** Production buildings: units per hour at this level. */
  productionPerHour?: number;
  /** Warehouse: storage cap per resource at this level. */
  capacity?: number;
  /** Warehouse: amount of each resource that cannot be looted. */
  protectedAmount?: number;
  /** Market: the share of every trade the market keeps, in percent. */
  feePct?: number;
  /** Market: how much the player may give in trades in a day, all resources together. */
  dailyLimit?: number;
  /** Scout camp (Р-137): how many scouts may be out at once. */
  scouts?: number;
  /** Scout camp: how much faster its scouts ride, in percent. */
  scoutSpeedPct?: number;
  /** Scout camp: how many tiles farther its scouts see round the place they rode to. */
  scoutSight?: number;
  /** Builder's hut (Р-138): how much faster everything is built, in percent. */
  buildSpeedPct?: number;
  /** Secret shop: how many lots its assortment holds. */
  slots?: number;
  /**
   * Power this level adds. Kept from the prices before the denomination (Р-103), so power does not
   * shrink with the numbers; without it the level counts by its cost (power.resourcesPerPoint).
   */
  power?: number;
}

export interface BuildingDef {
  name: string;
  /** Castle level at which the building appears. */
  unlockCastleLevel: number;
  /** Resource this building produces, if any. Exactly the PRODUCTION_BUILDINGS have one. */
  produces?: ResourceId;
  /** levels[0] describes level 1. */
  levels: BuildingLevel[];
}

export const RESEARCH_IDS = [
  'farming',
  'forestry',
  'wagons',
  'architecture',
  'roads',
  'masonry',
  'infAttack',
  'infDefense',
  'infHealth',
  'arcAttack',
  'arcDefense',
  'arcHealth',
  'cavAttack',
  'cavDefense',
  'cavHealth',
  'drill',
  'medics',
  'columns',
  'packs',
  'guards',
  'throneGuards',
  'scholarship',
  'mining',
] as const;
export type ResearchId = (typeof RESEARCH_IDS)[number];

/** The two tabs of the academy: the economy and the art of war. */
export const RESEARCH_BRANCHES = ['economy', 'military'] as const;
export type ResearchBranch = (typeof RESEARCH_BRANCHES)[number];

export const TROOP_STATS = ['attack', 'defense', 'health'] as const;
export type TroopStat = (typeof TROOP_STATS)[number];

/**
 * What a research improves. Bonuses of the same kind add up. A `troopTier` research has one level:
 * it opens the troops of that tier for training, on top of the level of their building.
 */
export type ResearchEffect =
  | { kind: 'production'; resource: ResourceId }
  | { kind: 'buildSpeed' }
  | { kind: 'caravanCapacity' }
  | { kind: 'marchSpeed' }
  | { kind: 'troopStat'; troop: TroopType; stat: TroopStat }
  | { kind: 'trainSpeed' }
  | { kind: 'hospitalCapacity' }
  | { kind: 'marchSize' }
  | { kind: 'armyLoad' }
  | { kind: 'researchSpeed' }
  | { kind: 'troopTier'; tier: number };

export interface ResearchLevel {
  /** Academy level needed to start this research level. */
  academyLevel: number;
  cost: ResourceBag;
  timeSec: number;
  /** Total bonus at this level, percent (not the step from the previous level). */
  bonusPct: number;
  /** Power this level adds, as for buildings. */
  power?: number;
}

/** A research that must reach this level before another one can be started at all (Р-145). */
export interface ResearchRequirement {
  research: ResearchId;
  level: number;
}

export interface ResearchDef {
  name: string;
  /** One line for the player: what gets better. */
  description: string;
  branch: ResearchBranch;
  effect: ResearchEffect;
  /**
   * The node's place in its tab's tree (Р-145): columns go left to right, rows top to bottom.
   * What a node requires stands in a column to its left.
   */
  tree: { col: number; row: number };
  /** Every one of these must be reached to start level 1; a level already earned is never taken away. */
  requires?: ResearchRequirement[];
  /** levels[0] describes level 1. */
  levels: ResearchLevel[];
}

export const TROOP_TYPES = ['infantry', 'archers', 'cavalry'] as const;
export type TroopType = (typeof TROOP_TYPES)[number];

export const TROOP_IDS = [
  'inf1',
  'inf2',
  'inf3',
  'inf4',
  'inf5',
  'inf6',
  'arc1',
  'arc2',
  'arc3',
  'arc4',
  'arc5',
  'arc6',
  'cav1',
  'cav2',
  'cav3',
  'cav4',
  'cav5',
  'cav6',
] as const;
export type TroopId = (typeof TROOP_IDS)[number];

/** Buildings that train troops. Each has its own training queue. */
export const TRAINING_BUILDINGS = ['barracks', 'range', 'stable'] as const;
export type TrainingBuilding = (typeof TRAINING_BUILDINGS)[number];

export type TroopBag = Partial<Record<TroopId, number>>;

export interface TroopDef {
  name: string;
  type: TroopType;
  tier: number;
  /** Where the troop is trained, and the level that building must have. */
  building: TrainingBuilding;
  buildingLevel: number;
  attack: number;
  defense: number;
  health: number;
  /** Tiles per minute. A march moves at the speed of its slowest troop. */
  speed: number;
  /** Loot one soldier carries home. */
  load: number;
  /** Price of one soldier. */
  cost: ResourceBag;
  /** Training time of one soldier, seconds. */
  trainSec: number;
}

/**
 * Heroes lead marches and defend the castle. The first three join with the hall of heroes;
 * the next three are hired there. Ids are never removed (the live world keeps them).
 */
export const HERO_IDS = ['warlord', 'huntress', 'rider', 'guardian', 'ranger', 'lady'] as const;
export type HeroId = (typeof HERO_IDS)[number];

/** The second skill of a hero: it works on the march he leads, not at home. */
export const HERO_SKILLS = ['speed', 'load', 'losses'] as const;
export type HeroSkill = (typeof HERO_SKILLS)[number];

/** What a hero wears: the weapon raises the attack of his troops, the armour their defence. */
export const GEAR_SLOTS = ['weapon', 'armor'] as const;
export type GearSlot = (typeof GEAR_SLOTS)[number];

export interface HeroDef {
  name: string;
  /** The troops the hero makes stronger. */
  type: TroopType;
  /** The hero joins the player (or may be hired) when the hall of heroes reaches this level. */
  hallLevel: number;
  /** Attack and defence of his troops grow by this much per hero level, percent. */
  bonusPctPerLevel: number;
  /** The march skill and how much it gives per hero level, percent, once the hero reaches `skillFromLevel`. */
  skill: HeroSkill;
  skillPctPerLevel: number;
  /** A hero with a price is hired in the hall of heroes; one without it joins by himself. */
  hireCost?: ResourceBag;
}

/** A level of a piece of gear. Index in the table = level - 1. */
export interface GearLevel {
  cost: ResourceBag;
  /** The hall of heroes must be at least this level to forge it. */
  hallLevel: number;
  /** Total bonus at this level, percent: to attack for a weapon, to defence for armour. */
  pct: number;
}

/**
 * Monsters as they fight: one group of identical fighters. A camp's is made of its level's row and
 * its kind (see `monsterOf` in hunt.ts); a boss's is its row of the bosses' table.
 */
export interface MonsterDef {
  name: string;
  type: TroopType;
  count: number;
  attack: number;
  defense: number;
  health: number;
  /** Loot for the winner, limited by what the surviving soldiers can carry. */
  reward: ResourceBag;
}

/** The strength of a monster camp of one level, whatever its kind. Index in the table = level - 1. */
export type MonsterLevelDef = Omit<MonsterDef, 'name' | 'type'>;

/** A kind of monster camps: the troops they fight as and their names, level by level. */
export interface MonsterKindDef {
  type: TroopType;
  /** One name per `bandLevels` levels, the weakest first; levels past the list keep its last name. */
  names: string[];
}

/** A boss of one level: a big group of fighters only a rally of an alliance can beat. */
export interface BossDef extends MonsterDef {
  /** Trophies the alliance of the rally that kills it gets: they build its centre. */
  trophies: number;
  /** Items each player of the rally that kills it gets (see items.ts). */
  items?: ItemBag;
}

/** What a speedup item can shorten: any order, or only a build, a research, a training or the healing. */
export const SPEEDUP_KINDS = ['any', 'build', 'research', 'train', 'heal'] as const;
export type SpeedupKind = (typeof SPEEDUP_KINDS)[number];

/** What a shield item closes the castle to: attacks (and scouts with them), or scouts only. */
export const SHIELD_KINDS = ['attack', 'scout'] as const;
export type ShieldKind = (typeof SHIELD_KINDS)[number];

/** Which queue an item opens a second one of. */
export const QUEUE_KINDS = ['build', 'research'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

/** A teleport moves the castle: to a random free tile of its zone, or to a tile the player picks (Р-146). */
export const TELEPORT_KINDS = ['random', 'target'] as const;
export type TeleportKind = (typeof TELEPORT_KINDS)[number];

/**
 * One kind of item the inventory holds (see items.ts): a speedup takes minutes off a running order,
 * a pack gives resources or crystals when opened, a shield closes the castle and a queue opens for some hours.
 */
export type ItemDef =
  | { speedup: SpeedupKind; minutes: number }
  | { resource: ResourceId; amount: number }
  | { shield: ShieldKind; hours: number }
  | { queue: QueueKind; hours: number }
  | { crystals: number }
  /** A change of identity (Р-148): sold only in the secret shop, used by the server (identity.ts). */
  | { identity: true }
  | { teleport: TeleportKind };

/**
 * What the secret shop can put on its shelf. A bundle is hours of the city's own production of each
 * resource, packed into resource packs and paid in one of `pay`; an item lot is items paid in crystals,
 * at a list price. Either is sold below its worth by one of `discountPct`.
 */
export type ShopOfferDef = (
  | { hours: ResourceBag; pay: ResourceId[] }
  | { items: ItemBag; crystals: number }
) & {
  discountPct: number[];
  /** How likely the offer is to come up, against the others of its kind. */
  weight: number;
  /** The castle level from which the offer comes up. */
  minCastle?: number;
};

/** Item id -> how many. */
export type ItemBag = Record<string, number>;

/**
 * What a quest asks for: a building at a level, a research at a level, a hero at a level,
 * or one of the city's counters (caravans, soldiers, camps, scouts...) grown that far since founding.
 */
export type QuestGoal =
  | { building: BuildingId; level: number }
  | { research: ResearchId; level: number }
  | { heroLevel: number }
  | { caravansSent: number }
  | { troopsTrained: number }
  | { monstersKilled: number }
  | { scoutsSent: number }
  | { foragesSent: number }
  | { healsStarted: number };

/** The counters a quest may ask for by name. */
export const QUEST_COUNTERS = ['caravansSent', 'troopsTrained', 'monstersKilled', 'scoutsSent', 'foragesSent', 'healsStarted'] as const;
export type QuestCounter = (typeof QUEST_COUNTERS)[number];

/** A feat: a ladder of steps on one counter of the city, several open at once (see feats.ts). */
export interface FeatDef {
  /** Never reused for another feat. */
  id: string;
  /** Shown to the player as is. */
  title: string;
  counter: DailyCounter;
  /** Ever larger steps; each is paid once, in hours of the city's production at the moment it is taken. */
  steps: { need: number; hours: number }[];
}

export interface QuestDef {
  id: string;
  /** Shown to the player as is. */
  title: string;
  goal: QuestGoal;
  reward: ResourceBag;
  /** Items besides the resources (see items.ts). */
  items?: ItemBag;
}

/** One kind of stronghold an alliance can hold. */
export interface FortDef {
  /** The monsters' garrison of a fort nobody holds. It does not heal while the fort stays nobody's. */
  guards: TroopBag;
  /** How many soldiers of the holder's members stand in it. */
  capacity: number;
  /** It paints the square this many tiles to each side of it, like a banner. */
  radius: number;
  /** Production of every member of the holder's alliance grows by this much, in percent. */
  productionPct: number;
}

/**
 * A lot of the alliance shop (Р-153): an item of the table into the inventory, or a resource worth
 * so many hours of the buyer's own production straight into the city (so it means as much to a small
 * castle as to a great one). One player buys it so many times a UTC day, or a week from Monday: one of the two.
 */
export type AllianceShopLot = { price: number; daily?: number; weekly?: number } & ({ item: string; resource?: undefined; hours?: undefined } | { resource: ResourceId; hours: number; item?: undefined });

export interface Balance {
  version: number;
  /** Highest building level described by the tables. */
  maxLevel: number;
  resources: Record<ResourceId, { name: string; unlockCastleLevel: number }>;
  /** Storage cap per resource before the warehouse is built. */
  baseStorage: number;
  start: {
    resources: Resources;
    buildings: Partial<Record<BuildingId, number>>;
  };
  buildings: Record<BuildingId, BuildingDef>;
  /** The yard of the castle: plots for the production buildings. */
  plots: {
    /** Plots the player may build on. Index = castle level - 1; never goes down. */
    countByCastleLevel: number[];
  };
  /** The market (Р-136): what a unit of each resource is worth when traded for another. */
  market: {
    value: Record<ResourceId, number>;
  };
  /** The secret shop (Р-139): an assortment of its own for every player, new every few hours. */
  secretShop: {
    /** The assortment is new every this many hours, counted from midnight UTC. */
    refreshHours: number;
    /** Crystals for each paid early refresh within one assortment, in order; past the list, none. */
    refreshCrystals: number[];
    offers: Record<string, ShopOfferDef>;
    /** Lots always on the shelf beside the assortment, at a list price and as often as the player likes (Р-148). */
    fixed: Record<string, { items: ItemBag; crystals: number }>;
  };
  /** The change of identity (Р-148): how often, and how far the castle moves at least. */
  identity: {
    cooldownDays: number;
    moveTiles: number;
  };
  /** Key = target castle level; value = buildings that must be at least that level. */
  castleRequirements: Record<string, Partial<Record<BuildingId, number>>>;
  /** Key = castle level reached; value = one-time reward. */
  castleRewards: Record<string, ResourceBag>;
  march: {
    /** Marches move in a straight line at this speed. */
    speedTilesPerMin: number;
    /** No march is shorter than this, however close the target is. */
    minTravelSec: number;
  };
  /** Caravans gather resources on the map until troops exist. Index = castle level - 1. */
  caravan: {
    slotsByCastleLevel: number[];
    capacityByCastleLevel: number[];
    /** Units a caravan loads per hour on a node of level 1; richer nodes load faster (nodes.gatherPctByLevel). */
    gatherPerHour: number;
  };
  /**
   * Troops gather on the map too, as a second way next to caravans (А-10, Р-099): they carry
   * what their load allows, but load slower than a caravan, so caravans stay the better way.
   */
  forage: {
    /** An army loads this share of what a caravan loads per hour on the same node, in percent; below 100. */
    gatherPct: number;
  };
  nodes: {
    /** Amount a fresh resource node holds. Index = node level - 1. */
    capacityByLevel: number[];
    /** How fast a node of this level is loaded from, in percent of caravan.gatherPerHour. Index = node level - 1. */
    gatherPctByLevel: number[];
    /** A depleted node comes back full after this time. */
    respawnSec: number;
  };
  /** Researches of the academy: the second queue of the city. */
  research: Record<ResearchId, ResearchDef>;
  troops: Record<TroopId, TroopDef>;
  army: {
    /** Most soldiers one training order may hold. Index = level of the training building - 1. */
    batchByBuildingLevel: number[];
    /** Army marches at the same time. Index = castle level - 1. */
    marchSlotsByCastleLevel: number[];
    /** Most soldiers in one march. Index = castle level - 1. */
    marchSizeByCastleLevel: number[];
  };
  battle: {
    maxRounds: number;
    /** Multiplier of all damage: sets how many rounds a typical battle lasts. */
    damageScale: number;
    /** Each group's damage varies by this much each round, from the battle seed. */
    randomPct: number;
    /** Extra damage against the type a troop is strong against, and the cut against the type it is weak to. */
    strongPct: number;
    weakPct: number;
    /** Key beats value: infantry beats cavalry, archers beat infantry, cavalry beats archers. */
    strongAgainst: Record<TroopType, TroopType>;
  };
  hospital: {
    /** Wounded soldiers the hospital holds, healing ones included. Index = hospital level - 1. */
    capacityByLevel: number[];
    /** Share of the soldiers lost in a battle who are wounded, not killed, while the hospital has room. */
    woundedPct: number;
    /** Healing a soldier costs this share of his training price and takes this share of his training time. */
    healCostPct: number;
    healTimePct: number;
  };
  heroes: {
    /** Experience for every enemy fighter the hero's side takes down, times the fighter's rank. */
    xpPerKill: number;
    /** Experience needed to be at a level. Index = level - 1; the first entry is 0. */
    xpByLevel: number[];
    list: Record<HeroId, HeroDef>;
    /** The hero level at which the march skill starts to work. */
    skillFromLevel: number;
    /** Names of the gear slots and the levels of gear, the same for every hero. */
    gear: { slots: Record<GearSlot, { name: string }>; levels: GearLevel[] };
  };
  alliance: {
    maxMembers: number;
    /** The embassy level a player needs to found an alliance. Joining needs no embassy. */
    createEmbassyLevel: number;
    /** How many allies may help with one order: the base, plus this much per level of the asker's embassy. */
    helpBase: number;
    helpPerEmbassyLevel: number;
    /** One help cuts this share of the order's whole time, but no less than the minimum. */
    helpCutPct: number;
    helpCutMinSec: number;
    /** Chat messages an alliance keeps. */
    chatKeep: number;
    /** A player removed from an alliance cannot come back to it for this long. */
    kickBanHours: number;
    /** How many soldiers of allies may stand in a castle, by the level of its embassy. Without an embassy: none. */
    reinforceCapacityByEmbassyLevel: number[];
    /** How many soldiers a rally may gather, the caller's own included, by the level of his embassy. */
    rallyCapacityByEmbassyLevel: number[];
    /** How long a rally may wait for the allies before it sets out: the caller picks one of these. */
    rallyWaitMinutes: number[];
    /** Trophies the next level of the alliance centre costs. Index = level - 1; its length is the top level. */
    centerTrophies: number[];
    /** The bonus to the march size of every member, percent, by the level of the centre. Index = level - 1. */
    centerMarchPct: number[];
    /** What brings alliance points to the treasury (Р-143). */
    points: {
      /** For each trophy of a boss the alliance kills. */
      perTrophy: number;
      /** For a fort or a gate taken from its garrison of monsters, not from another alliance. */
      forts: { fort: number; fortress: number; outerGate: number; innerGate: number; throneGate: number };
      /** For each goal of an event a member takes, by the goal's index. */
      eventGoals: number[];
      /** Straight to the helper's own points, not the treasury: for each help with an ally's order, up to the cap a day. */
      perHelp: number;
      helpDailyCap: number;
    };
    /** The alliance shop (Р-143, Р-153): lots for the player's own points. */
    shop: AllianceShopLot[];
  };
  /** Land of alliances: banners on the map paint the tiles around them. */
  territory: {
    /** What the officer who puts up a banner pays from his own city. */
    flagCost: ResourceBag;
    /** A banner is built this long; until then it paints nothing. */
    flagBuildSec: number;
    /** A banner paints the square this many tiles to each side of it. */
    flagRadius: number;
    /** Banners an alliance may have: the base, plus one for every this many members. */
    flagsBase: number;
    membersPerFlag: number;
    /** Marches over their own alliance's land are this much faster, in percent. */
    speedBonusPct: number;
  };
  /** Forts and fortresses an alliance captures with a rally and holds with reinforcements (Р-088). */
  forts: {
    fort: FortDef;
    fortress: FortDef;
    /** The gates in the ridges (Р-128): of the Midlands, of the Heart, of the Throne lands. */
    outerGate: FortDef;
    innerGate: FortDef;
    throneGate: FortDef;
    /** All the forts an alliance holds raise production of its members by no more than this, in percent. */
    productionCapPct: number;
    /** After a capture nobody may attack the fort for this long: the new holder brings his guards. */
    peaceSec: number;
    /** A rally on a fort sets out from the approaches: the fort is at most this many tiles from own land. */
    reachTiles: number;
  };
  /** Attacks on other players' castles. */
  pvp: {
    /** A new castle cannot be attacked for this long... */
    newbieShieldSec: number;
    /** ...or until it reaches this castle level, or until its owner attacks someone. */
    newbieShieldMaxCastle: number;
    /**
     * After looting a castle the same attacker cannot attack it again for this long. Other
     * players can: a looted castle is not made safe from everyone by one small raid.
     */
    repeatAttackCooldownSec: number;
    /** Amount of each resource that cannot be looted from a castle without a warehouse. */
    protectedWithoutWarehouse: number;
    /** Bonus to the defence of the soldiers who fight at home. Index = wall level - 1. */
    wallDefensePctByLevel: number[];
    /** Share of the defender's losses who are wounded, not killed: more than for an army in the field. */
    defenderWoundedPct: number;
    /** A scout rides alone and fast. */
    scoutSpeedTilesPerMin: number;
    /** Scouts a city may have out at the same time without a scout camp, or with a smaller one (Р-137). */
    scoutSlots: number;
  };
  /** The fog of war (Р-106): how far, in tiles, the map opens around a castle and a scout. */
  fog: {
    /** Around the castle of the player and of each of his allies. */
    homeRadius: number;
    /** Around the tile a scout rides to. */
    scoutRadius: number;
    /** On each side of the scout's road there. */
    pathRadius: number;
    /** Side of the square a scout combs when sent to look over an area. */
    areaSide: number;
    /** Tiles between the lanes he combs it in. */
    areaLaneGap: number;
    /** On each side of his lanes while he combs the square. */
    areaSightRadius: number;
  };
  /**
   * Items of the inventory. Id -> item; ids are kept in cities: never removed. The order of the
   * list is the order of the inventory.
   */
  items: Record<string, ItemDef>;
  /** The premium currency: what it buys and where a spent crystal goes. */
  crystals: {
    /** Share of every crystal spent in the shop that goes to the reward fund; the rest is gone for good. */
    fundSharePct: number;
    /** Finishing an order at once costs this many crystals per minute it still has to run... */
    speedupPerMinute: number;
    /** ...and never less than this. */
    speedupMin: number;
    /** Shields the shop sells, the shortest first. */
    shields: { hours: number; price: number }[];
    /** Packs of crystals sold for Telegram Stars, the smallest first. */
    packs: { stars: number; crystals: number }[];
    /** Items the shop sells for crystals into the inventory (Р-146): teleports. */
    items: { item: string; price: number }[];
  };
  /**
   * Power: one number for everything a player has (see power.ts). Soldiers count by their
   * strength, buildings and research by what they cost, heroes by level, VIP by its level's row.
   */
  power: {
    /** Resources spent on buildings and research that make one point of power. */
    resourcesPerPoint: number;
    /** Power of each level of each hero who has joined. */
    heroPerLevel: number;
    /** Strength of one fighter, soldier or monster: (attack + defense + health × healthWeight) / perPoint. */
    fighter: { healthWeight: number; perPoint: number };
  };
  /** VIP status: levels grow from points, points are only bought for crystals (see vip.ts). */
  vip: {
    /** VIP points one crystal buys in the shop. */
    pointsPerCrystal: number;
    /** What the shop sells: VIP points per offer, the smallest first. */
    offers: number[];
    /** Levels 1..10, the lowest first. */
    levels: VipLevelDef[];
  };
  /** Action points: hunting spends them, time brings them back. */
  stamina: {
    max: number;
    regenPerHour: number;
    /** Points one march against a monster camp costs. */
    huntCost: number;
  };
  monsters: {
    /** A killed camp comes back after this time. */
    respawnSec: number;
    /** A kind's name changes every this many levels. */
    bandLevels: number;
    /** Index = the kind of the camp on the map (the subtype of its tile). */
    kinds: MonsterKindDef[];
    levels: MonsterLevelDef[];
    /** Items a destroyed camp gives: a row holds from its level up to the next row's. */
    drops: { fromLevel: number; items: ItemBag }[];
  };
  /** Bosses: lairs on the map that only rallies of alliances attack. */
  bosses: {
    /** A killed boss comes back after this time. */
    respawnSec: number;
    /** A wounded boss left alone for this long is whole again. */
    healSec: number;
    /** Index in the table = level - 1. */
    levels: BossDef[];
  };
  /** The newcomer's quest chain, in order. */
  quests: QuestDef[];
  /** Feats: ladders on the city's counters, all open at once (see feats.ts). */
  feats: FeatDef[];
  /** The day's tasks and their chests (see daily.ts). */
  daily: {
    /** A reward of hours of production is never less than this per hour, for each open resource. */
    minPerHour: number;
    tasks: DailyTaskDef[];
    /** Opened by points of done tasks, the cheapest first; besides the hours of production, items. */
    chests: { points: number; hours: number; items?: ItemBag }[];
  };
  /** The reward for coming to the game: hours of production and items, by day of the calendar; it goes round. */
  login: { hoursByDay: number[]; itemsByDay: ItemBag[] };
  /** Friends brought by an invitation link (see invites.ts). Rewards are hours of production. */
  invites: {
    /** The inviter's reward for a friend is his once the friend's castle reaches this level. */
    needCastle: number;
    /** The inviter's reward for each such friend: a fixed bag, so it cannot be saved for a richer castle. */
    inviterReward: ResourceBag;
    /** Hours of production the friend finds in his new castle. */
    inviteeHours: number;
    /** Friends one player is rewarded for, at most. */
    maxRewarded: number;
    /** The friend's castle is put at most this many tiles from the inviter's, when there is room. */
    nearTiles: number;
  };
  /**
   * A castle leaves the map after its owner has been away this many days, by castle level:
   * a row holds from its castle level up to the next row's. It comes back when he does.
   */
  asleep: { castle: number; days: number }[];
  /** Events of several days with points and places (see events.ts). */
  events: {
    /** An event begins this many days after the week begins (Monday 00:00 UTC)... */
    startDay: number;
    /** ...and lasts this many days. */
    days: number;
    /** The events take turns, week after week, in this order. */
    order: string[];
    /** Id -> event. Ids are kept in the database: never removed. */
    list: Record<string, EventDef>;
    /**
     * Rewards for places when the event ends: the first `upTo` places not yet rewarded get `hours`
     * of production as resource packs, and items.
     */
    places: { upTo: number; hours: number; items?: ItemBag }[];
  };
  /** Weeks the astrologers proclaim: one for the whole world each week (see weeks.ts). */
  weeks: {
    /** The next week is drawn and proclaimed this long before it begins. */
    announceHours: number;
    /** Id -> week. Ids are kept in the database: never removed, a week that should not come gets weight 0. */
    list: Record<string, WeekDef>;
  };
}

/** Counters of the city a day's task can count. */
export const DAILY_COUNTERS = [
  'buildsStarted',
  'researchStarted',
  'troopsTrained',
  'monstersKilled',
  'caravansSent',
  'helpsGiven',
  'scoutsSent',
  'foragesSent',
  'healsStarted',
] as const;
export type DailyCounter = (typeof DAILY_COUNTERS)[number];

/** Counters of the city an event's points count. */
export const EVENT_COUNTERS = ['monsterLevels', 'resourcesGathered', 'powerTrained'] as const;
export type EventCounter = (typeof EVENT_COUNTERS)[number];

export interface EventDef {
  /** Shown to the player as is. */
  name: string;
  description: string;
  /** Points for one unit of each counter; the sum is rounded down. */
  points: Partial<Record<EventCounter, number>>;
  /** Rewards of the player's own points: hours of production as resource packs, and items; the cheapest first. */
  goals: { points: number; hours: number; items?: ItemBag }[];
}

/** One VIP level: the points it takes and what it gives. Bonuses are in percent and do not add up across levels. */
export interface VipLevelDef {
  points: number;
  /** All four resources. */
  productionPct: number;
  buildSpeedPct: number;
  marchSpeedPct: number;
  caravanCapacityPct: number;
  /** A build or research order with this many minutes left or fewer is finished for no crystals. */
  freeSpeedupMin: number;
  /** Power the level adds. */
  power: number;
  /** Extra build queues the level keeps open for good (Р-121); items open more on top. */
  extraBuildQueues: number;
  /** Extra research queues the level keeps open for good. */
  extraResearchQueues: number;
  /** Extra armies the city may have out at once (Р-123). */
  extraMarches: number;
}

export interface DailyTaskDef {
  /** Never reused for another task. */
  id: string;
  /** Shown to the player as is. */
  title: string;
  counter: DailyCounter;
  need: number;
  points: number;
}

/**
 * What a week changes. `pct` is the change in percent: -20 on build time makes building 20 % faster
 * (the time is 80 % of the table's), +100 on monster loot doubles it.
 * `plague`: at the moment the week begins, `lossPct` of every soldier in the world dies.
 */
export type WeekEffect =
  | { kind: 'plague'; lossPct: number }
  | { kind: WeekScale; pct: number };

export const WEEK_SCALES = [
  'buildTime',
  'researchTime',
  'trainTime',
  'heal',
  'gatherSpeed',
  'monsterLoot',
  'huntCost',
  'marchSpeed',
  'protection',
] as const;
export type WeekScale = (typeof WEEK_SCALES)[number];

export interface WeekDef {
  name: string;
  /** One line for the player: what the week does. */
  description: string;
  /** Chance in the draw against the other weeks' weights. 0: the week never comes by lot. */
  weight: number;
  /** The same week comes again no sooner than this many weeks later. */
  minGapWeeks: number;
  /** The week first comes no sooner than this many weeks after the first week the world drew. */
  notBeforeWeeks?: number;
  effects: WeekEffect[];
}

/**
 * The look of the castle by level (Р-130, Р-157: a new tier every six castle levels). The level of the keep sets the tier, and the tier the
 * materials of every building: walls, roofs, trim, banners and the ground inside the wall. A
 * building's own level adds steps of detail that are the same for every building. Thresholds live
 * here until they move to the balance tables.
 */

export interface Tier {
  /** The name is for people reading the code and the tests. */
  name: 'village' | 'town' | 'city' | 'fortress' | 'capital';
  /** First castle level of the tier. */
  from: number;
  /** Left (+y) and right (+x) faces of a wall, and the lower course along its foot. */
  wall: string;
  wallShade: string;
  base: string;
  /** Beams, door and window frames. */
  trim: string;
  roof: string;
  roofDark: string;
  ridge: string;
  banner: string;
  /** The ground inside the wall and its specks. */
  ground: string;
  groundDark: string;
  groundLight: string;
  /** The curtain wall of the city. */
  rampart: string;
  rampartShade: string;
  rampartTop: string;
  /** Dressed corner stones on every house, in the richer tiers. */
  quoin?: string;
  /** A row of ornaments along every ridge, in the richer tiers. */
  crest?: string;
  /** Every house flies the banner, whatever its own level. */
  everyBanner?: boolean;
  /** The keep alone roofs itself in these instead of the tier's roof: the one gilded building of the crowned capital. */
  keepRoof?: string;
  keepRoofDark?: string;
}

export const TIERS: readonly Tier[] = [
  {
    name: 'village',
    from: 1,
    wall: '#A9825A',
    wallShade: '#7E5C3D',
    base: '#6B4A2B',
    trim: '#5F4531',
    roof: '#CBAA5E',
    roofDark: '#AB8C47',
    ridge: '#8F7238',
    banner: '#B33A2E',
    ground: '#C8AE7E',
    groundDark: '#B89C6C',
    groundLight: '#D4BD90',
    rampart: '#A9825A',
    rampartShade: '#7E5C3D',
    rampartTop: '#BF9868',
  },
  {
    name: 'town',
    from: 7,
    wall: '#F2EAD8',
    wallShade: '#DDD3BC',
    base: '#AFA695',
    trim: '#5F4531',
    roof: '#B6543E',
    roofDark: '#8E402F',
    ridge: '#6F3224',
    banner: '#B33A2E',
    ground: '#D4CCBB',
    groundDark: '#C6BDAA',
    groundLight: '#DED7C7',
    rampart: '#D2CBBB',
    rampartShade: '#AFA695',
    rampartTop: '#E2DCCE',
  },
  {
    name: 'city',
    from: 13,
    wall: '#D2CBBB',
    wallShade: '#AFA695',
    base: '#8B8272',
    trim: '#8B8272',
    roof: '#5C6E88',
    roofDark: '#47566C',
    ridge: '#3A4658',
    banner: '#B33A2E',
    ground: '#CFC9BB',
    groundDark: '#C0B9A9',
    groundLight: '#DBD6CA',
    rampart: '#D2CBBB',
    rampartShade: '#AFA695',
    rampartTop: '#E2DCCE',
  },
  {
    // Between the city and the capital, and heavier than the city without a loud colour: dark warm granite with
    // slightly paler quoins, weathered copper roofs gone green, dark oak trim, cobbled ground.
    name: 'fortress',
    from: 19,
    wall: '#8A8784',
    wallShade: '#6B6865',
    base: '#524F4C',
    trim: '#4E4036',
    roof: '#6F8F80',
    roofDark: '#54705F',
    ridge: '#3F5648',
    banner: '#B33A2E',
    ground: '#B5B0A6',
    groundDark: '#A7A197',
    groundLight: '#C0BBB1',
    rampart: '#8A8784',
    rampartShade: '#6B6865',
    rampartTop: '#A09D99',
    quoin: '#A5A29E',
  },
  {
    name: 'capital',
    from: 25,
    wall: '#F3EEE3',
    wallShade: '#D8D1C2',
    base: '#B8B0A0',
    trim: '#C9A24A',
    roof: '#3E4C62',
    roofDark: '#2E3A4C',
    ridge: '#E7BA40',
    banner: '#E7BA40',
    ground: '#DAD5CA',
    groundDark: '#CBC5B8',
    groundLight: '#E6E2D9',
    rampart: '#E8E2D6',
    rampartShade: '#C4BCAC',
    rampartTop: '#F3EEE3',
  },
];

/**
 * The last castle level wears the capital crowned (Р-161), with restraint: ivory marble instead of pale stone, roofs of
 * near-black slate with a thin gold ridge, deep crimson banners, and the keep alone roofed in gold under a modest crown.
 * Still the capital tier, so everything that asks for the capital gets it; only the colours, the keep's roofs and the
 * crown differ.
 */
export const CROWN_LEVEL = 30;
const CAPITAL = TIERS[TIERS.length - 1]!;
export const CROWNED: Tier = {
  ...CAPITAL,
  from: CROWN_LEVEL,
  wall: '#F7F3EA',
  wallShade: '#DED7C9',
  base: '#B8B0A0',
  trim: '#B8963F',
  roof: '#2B3140',
  roofDark: '#1F242F',
  ridge: '#C9A24A',
  banner: '#7E2A2A',
  ground: '#E4E0D7',
  groundDark: '#D6D1C6',
  groundLight: '#EEEBE4',
  rampart: '#EEE9DF',
  rampartShade: '#CFC7B7',
  rampartTop: '#F7F3EA',
  quoin: '#E8E2D5',
  keepRoof: '#D4A63C',
  keepRoofDark: '#A88026',
};

/** Building levels at which a step of detail is added: a chimney, the lower course, an annex, a banner. */
export const STEP_LEVELS: readonly number[] = [5, 10, 15, 20];

export function tierOf(castleLevel: number): Tier {
  let tier = TIERS[0]!;
  for (const candidate of TIERS) if (castleLevel >= candidate.from) tier = candidate;
  return castleLevel >= CROWN_LEVEL ? CROWNED : tier;
}

/** How many steps of detail a building of this level wears: 0…STEP_LEVELS.length. */
export function stepOf(level: number): number {
  return STEP_LEVELS.filter((at) => level >= at).length;
}

/** What a building looks like: the tier of the keep and the steps of its own level. */
export interface Look {
  tier: Tier;
  step: number;
}

export function lookFor(castleLevel: number, level: number): Look {
  return { tier: tierOf(castleLevel), step: stepOf(level) };
}

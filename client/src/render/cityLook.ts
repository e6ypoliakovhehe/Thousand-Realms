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
    // Between the city and the capital: warm dressed sandstone, copper roofs gone green, bronze trim.
    name: 'fortress',
    from: 19,
    wall: '#E4D8BE',
    wallShade: '#C3B497',
    base: '#9C8D72',
    trim: '#9C7A3C',
    roof: '#5E8A7C',
    roofDark: '#486C61',
    ridge: '#36534A',
    banner: '#B33A2E',
    ground: '#D6CEBD',
    groundDark: '#C7BEAB',
    groundLight: '#E1DACB',
    rampart: '#DDD2BA',
    rampartShade: '#BBAD92',
    rampartTop: '#EAE1CE',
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
 * The last castle level wears the capital crowned (Р-161): lapis roofs with gilded ridges, gilded crenellations
 * on every wall, royal purple banners, marble ground, and a golden crown over the keep. Still the capital tier,
 * so everything that asks for the capital gets it; only the colours and the crown differ.
 */
export const CROWN_LEVEL = 30;
const CAPITAL = TIERS[TIERS.length - 1]!;
export const CROWNED: Tier = {
  ...CAPITAL,
  from: CROWN_LEVEL,
  wall: '#F7F3EA',
  trim: '#D9AE45',
  roof: '#2C3F72',
  roofDark: '#1F2D54',
  ridge: '#F0C24A',
  banner: '#6E3A96',
  ground: '#E4E0D6',
  groundDark: '#D3CEC2',
  groundLight: '#F0ECE3',
  rampartTop: '#E9C55A',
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

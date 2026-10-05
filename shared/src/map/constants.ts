/** World map is a single 1000×1000 grid, forever. */
export const MAP_SIZE = 1000;

/** The map is cut into 25×25 chunks: 40×40 = 1600 chunks. */
export const CHUNK_SIZE = 25;
export const CHUNKS_PER_SIDE = MAP_SIZE / CHUNK_SIZE;
export const TILES_PER_CHUNK = CHUNK_SIZE * CHUNK_SIZE;

/** Default seed for local development. Production seed comes from WORLD_SEED. */
export const DEFAULT_WORLD_SEED = 20261004;

/**
 * Version of the map generator. Pages keep generated chunks and browsers keep the server's ones
 * under this number and the seed (Р-090): any change in what the generator makes must raise it.
 * The fingerprint test in map.test.ts fails until it is raised and the fingerprint renewed.
 */
export const MAP_VERSION = 1;

/** The name under which the chunks of a world are kept: the seed and the generator version. */
export function mapEdition(seed: number): string {
  return `${seed}-${MAP_VERSION}`;
}

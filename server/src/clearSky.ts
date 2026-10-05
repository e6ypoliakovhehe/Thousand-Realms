import { FULL_CHUNK_MASK } from '../../shared/src/fog.ts';
import { CHUNKS_PER_SIDE } from '../../shared/src/map/constants.ts';
import type { Store } from './store/store.ts';

const EVERY_CHUNK = Array.from({ length: CHUNKS_PER_SIDE * CHUNKS_PER_SIDE }, (_, chunk) => ({ chunk, mask: FULL_CHUNK_MASK }));

/**
 * For tests of anything but the fog of war (Р-106): a store whose players have seen the whole map,
 * so a test may send its marches wherever it likes. The fog itself is tested in fog.test.ts.
 */
export function clearSky(store: Store): Store {
  return { ...store, fogRows: () => EVERY_CHUNK };
}

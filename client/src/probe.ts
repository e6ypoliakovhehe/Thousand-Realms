import { DEFAULT_WORLD_SEED } from '../../shared/src/map/constants.ts';
import { localChunkSource } from './chunkSource.ts';
import { createMapScreen } from './screens/map.ts';

/**
 * Map probe: the bare map with 150 000 placeholder castles and the 10-second smoothness test.
 * It needs no server and no login: the map is generated in the browser from the default seed.
 * Open /client/probe.html, or bundle this file into a single page to test on a phone.
 */
createMapScreen({
  root: document.getElementById('screen-map')!,
  source: localChunkSource(DEFAULT_WORLD_SEED),
  seed: DEFAULT_WORLD_SEED,
  mode: 'без сервера',
  showDensity: true,
}).show();

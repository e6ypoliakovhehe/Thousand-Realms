import { chunkFromBytes, generateChunk } from '../../shared/src/map/generator.ts';

/** Where map chunks come from. The renderer does not care which one it gets. */
export interface ChunkSource {
  load(cx: number, cy: number): Promise<Uint16Array>;
}

/**
 * Chunks from the game server: the normal mode. Asked for under the name of the world and the
 * generator version (`mapEdition`), a chunk is kept by the browser for good (Р-090).
 */
export function remoteChunkSource(baseUrl = '', edition = ''): ChunkSource {
  const query = edition ? `?v=${encodeURIComponent(edition)}` : '';
  return {
    async load(cx, cy) {
      const res = await fetch(`${baseUrl}/api/map/chunk/${cx}/${cy}${query}`);
      if (!res.ok) throw new Error(`chunk ${cx}:${cy} failed with ${res.status}`);
      return chunkFromBytes(new Uint8Array(await res.arrayBuffer()));
    },
  };
}

/** Chunks generated in the browser from the seed: for offline demos and tests. */
export function localChunkSource(seed: number): ChunkSource {
  return {
    load: (cx, cy) => Promise.resolve(generateChunk(seed, cx, cy)),
  };
}

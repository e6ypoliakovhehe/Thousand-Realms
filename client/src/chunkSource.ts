import { chunkFromBytes, generateChunk } from '../../shared/src/map/generator.ts';

/** Where map chunks come from. The renderer does not care which one it gets. */
export interface ChunkSource {
  load(cx: number, cy: number): Promise<Uint16Array>;
}

/** Chunks from the game server: the normal mode. */
export function remoteChunkSource(baseUrl = ''): ChunkSource {
  return {
    async load(cx, cy) {
      const res = await fetch(`${baseUrl}/api/map/chunk/${cx}/${cy}`);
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

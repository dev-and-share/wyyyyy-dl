import type { PlaybackEngineMode } from '../engineConfig.svelte';
import type { PlaybackCoreEngine, PlaybackEngineHost } from './types';
import { createNativeCacheV11Engine } from './nativeCacheV11Engine';
import { createNativeCacheEngine } from './nativeCacheEngine';
import { createOsDirectEngine } from './osDirectEngine';
import { createCleanA2dpEngine } from './cleanA2dpEngine';
import { createLegacyF3Engine } from './legacyF3Engine';

export type { PlaybackCoreEngine, PlaybackEngineHost } from './types';

export function createPlaybackEngine(
  mode: PlaybackEngineMode,
  host: PlaybackEngineHost
): PlaybackCoreEngine {
  switch (mode) {
    case 'native-cache-v11':
      return createNativeCacheV11Engine(host);
    case 'native-cache':
      return createNativeCacheEngine(host);
    case 'os-direct':
      return createOsDirectEngine(host);
    case 'clean-a2dp':
      return createCleanA2dpEngine(host);
    case 'legacy-f3':
    default:
      return createLegacyF3Engine(host);
  }
}

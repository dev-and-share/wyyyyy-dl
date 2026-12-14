import '@testing-library/jest-dom';
import { beforeEach } from 'vitest';
import { setLocale } from './lib/i18n/index.svelte';

// Node 25+ defines globalThis.localStorage as undefined unless --localstorage-file is passed,
// which overrides jsdom's Storage. Provide a per-worker in-memory Storage fallback when missing.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

if (typeof globalThis.localStorage === 'undefined') {
  const ls = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  if (typeof window !== 'undefined' && typeof window.localStorage === 'undefined') {
    Object.defineProperty(window, 'localStorage', { value: ls, configurable: true, writable: true });
  }
}

if (typeof globalThis.sessionStorage === 'undefined') {
  const ss = createMemoryStorage();
  Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true, writable: true });
  if (typeof window !== 'undefined' && typeof window.sessionStorage === 'undefined') {
    Object.defineProperty(window, 'sessionStorage', { value: ss, configurable: true, writable: true });
  }
}

if (typeof Blob !== 'undefined' && !Blob.prototype.stream) {
  Blob.prototype.stream = function () {
    return new ReadableStream({
      start: async (controller) => {
        const buf = await this.arrayBuffer();
        controller.enqueue(new Uint8Array(buf));
        controller.close();
      }
    });
  };
}

beforeEach(async () => {
  await setLocale('zh-CN');
});

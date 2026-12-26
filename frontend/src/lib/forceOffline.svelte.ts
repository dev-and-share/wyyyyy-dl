import { playerStore } from './player/playerStore.svelte';

export const FORCE_OFFLINE_STORAGE_KEY = 'wyy_force_offline_mode';
const PREV_OFFLINE_ONLY_KEY = 'wyy_force_offline_prev_filter';

function loadInitialForceOffline(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(FORCE_OFFLINE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export const forceOfflineState = $state<{ enabled: boolean }>({
  enabled: loadInitialForceOffline()
});

export function isForceOffline(): boolean {
  return forceOfflineState.enabled;
}

export function syncForceOfflineToSw(enabled: boolean = forceOfflineState.enabled): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({
      type: 'SET_FORCE_OFFLINE',
      enabled: Boolean(enabled)
    });
  } catch {
    // Ignore postMessage errors in unsupported environments
  }
}

export function setForceOffline(enabled: boolean): void {
  const next = Boolean(enabled);
  const prev = forceOfflineState.enabled;
  forceOfflineState.enabled = next;

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(FORCE_OFFLINE_STORAGE_KEY, String(next));
      if (next && !prev) {
        localStorage.setItem(PREV_OFFLINE_ONLY_KEY, String(playerStore.offlineOnly));
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (next) {
    playerStore.toggleOfflineOnly(true);
  } else if (prev) {
    let restore = false;
    if (typeof localStorage !== 'undefined') {
      try {
        restore = localStorage.getItem(PREV_OFFLINE_ONLY_KEY) === 'true';
        localStorage.removeItem(PREV_OFFLINE_ONLY_KEY);
      } catch {
        restore = false;
      }
    }
    playerStore.toggleOfflineOnly(restore);
  }

  syncForceOfflineToSw(next);

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('wyy:force-offline-changed', { detail: { enabled: next } }));
    } catch {
      // Ignore event errors
    }
  }
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof navigator.serviceWorker?.addEventListener === 'function') {
  syncForceOfflineToSw(forceOfflineState.enabled);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    syncForceOfflineToSw(forceOfflineState.enabled);
  });
}

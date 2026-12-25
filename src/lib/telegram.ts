interface TelegramWebApp {
  initData?: string;
  platform?: string;
  ready: () => void;
  expand: () => void;
  requestFullscreen?: () => void;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  BackButton?: {
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  HapticFeedback?: {
    impactOccurred: (style: 'light' | 'medium' | 'heavy') => void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

const TELEGRAM_SCRIPT = 'https://telegram.org/js/telegram-web-app.js';

/**
 * Loads Telegram's script only when Telegram opened the page, and never waits long for it:
 * in a plain browser tab it is unused, and a blocked telegram.org would leave a blank page.
 */
export async function loadTelegramScript(timeoutMs = 4000): Promise<void> {
  let launched = /tgWebApp/.test(window.location.hash);
  try {
    launched ||= /tgWebApp/.test(sessionStorage.getItem('__telegram__initParams') ?? '');
  } catch {
    // Storage blocked: rely on the hash
  }
  if (!launched) return;
  await new Promise<void>((resolve) => {
    const script = document.createElement('script');
    script.src = TELEGRAM_SCRIPT;
    script.onload = script.onerror = () => resolve();
    window.setTimeout(resolve, timeoutMs);
    document.head.appendChild(script);
  });
}

function getWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  const wa = window.Telegram?.WebApp;
  // Only treat as real Telegram context when launched inside Telegram client
  if (!wa || (!wa.initData && wa.platform === 'unknown')) return null;
  return wa;
}

export function isTelegramContext(): boolean {
  return getWebApp() !== null;
}

export function getTelegramInitData(): string | null {
  const wa = getWebApp();
  if (!wa?.initData) return null;
  return wa.initData.trim() || null;
}

export function initTelegram(): void {
  const wa = getWebApp();
  if (!wa) return;
  try {
    wa.ready();
    wa.expand();
    wa.requestFullscreen?.();
    // Otherwise dragging a garment down the outfit canvas minimizes the whole app
    wa.disableVerticalSwipes?.();
    wa.setHeaderColor?.('#F2F0EC');
    wa.setBackgroundColor?.('#F2F0EC');
  } catch {
    // Gracefully ignore unsupported older Telegram client methods
  }
}

export function bindTelegramBackButton(onBack: (() => void) | null): () => void {
  const wa = getWebApp();
  if (!wa?.BackButton) return () => {};
  try {
    if (onBack) {
      wa.BackButton.show();
      wa.BackButton.onClick(onBack);
      return () => {
        wa.BackButton?.offClick(onBack);
        wa.BackButton?.hide();
      };
    }
    wa.BackButton.hide();
  } catch {
    // Ignore
  }
  return () => {};
}

export function triggerHaptic(style: 'light' | 'medium' = 'light'): void {
  const wa = getWebApp();
  if (!wa?.HapticFeedback) return;
  try {
    wa.HapticFeedback.impactOccurred(style);
  } catch {
    // Ignore
  }
}

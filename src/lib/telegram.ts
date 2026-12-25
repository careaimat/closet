interface TelegramWebApp {
  initData?: string;
  platform?: string;
  ready: () => void;
  expand: () => void;
  requestFullscreen?: () => void;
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

import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hasActiveStream = () => {
    const target = window as Window & { __MIDAD_ACTIVE_STREAMS__?: number };
    return (target.__MIDAD_ACTIVE_STREAMS__ || 0) > 0;
  };

  const updateSW = registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        setInterval(() => {
          if (hasActiveStream()) return;
          void registration.update().catch(() => undefined);
        }, 60 * 1000);
      }
    },
    onNeedRefresh() {
      const activate = () => {
        void updateSW(true).catch(() => undefined);
      };
      if (!hasActiveStream()) {
        activate();
        return;
      }
      const timer = setInterval(() => {
        if (!hasActiveStream()) {
          clearInterval(timer);
          activate();
        }
      }, 5000);
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);

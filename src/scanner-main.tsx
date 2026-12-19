import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { ErrorBoundary } from './components/ErrorBoundary';
import StandaloneScannerApp from './components/StandaloneScannerApp';
import type { BeforeInstallPromptEvent } from './hooks/usePWAInstall';
import './scanner-index.css';

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__deferredPWAInstallPrompt = e as BeforeInstallPromptEvent;
});

registerSW({ immediate: true });

createRoot(document.getElementById('scanner-root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <StandaloneScannerApp />
    </ErrorBoundary>
  </StrictMode>,
);

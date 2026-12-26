import React from 'react';
import {MotionConfig} from 'motion/react';
import ReactDOM from 'react-dom/client';
import App from './App';
import {AppErrorBoundary} from './AppErrorBoundary';
import {suppressNativeContextMenu} from './nativeContextMenu';
import './styles.css';

suppressNativeContextMenu(import.meta.env.PROD);

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </MotionConfig>
  </React.StrictMode>
);

// Only injected by the macOS release host. Secondary windows share this
// origin and notify the main window via storage events.
if ('__OPENBOOK_MAC_BRIDGE__' in window) {
  void import('./data/storageBridge').then(({startSettingsExport}) => startSettingsExport());
}

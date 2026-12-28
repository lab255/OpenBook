import '@book.dev/sdk/install-random-uuid'; // first: later imports may already make ids
import '@/styles/globals.css';
import '@book.dev/ui/style.css';
import '@book.dev/ui/app-font.css';
import {MotionConfig} from 'motion/react';
import type {AppProps} from 'next/app';
import type {ComponentType} from 'react';

// Keep UI imports in the page graph. Turbopack bundles the Pages Router's
// _app and page entries separately. Both would ship the entire UI library.
type Page = AppProps['Component'] & {Shell?: ComponentType<AppProps>};

export default function App(props: AppProps) {
  const {Component, pageProps} = props;
  const {Shell} = Component as Page;
  // The account callback must run bare to avoid racing the sign-in handoff.
  return (
    <MotionConfig reducedMotion="user">
      {Shell ? <Shell {...props} /> : <Component {...pageProps} />}
    </MotionConfig>
  );
}

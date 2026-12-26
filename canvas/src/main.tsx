import { createRoot } from 'react-dom/client';
import { Tooltip } from 'radix-ui';
import { Toaster } from 'sonner';
import { App } from './app';
import { startStorage } from './persist';
import { startRendering } from './render';
import { useDark } from './theme';

const Toasts = () => <Toaster position="top-center" theme={useDark(s => s.dark) ? 'dark' : 'light'} offset={64} mobileOffset={{ top: 60, left: 8, right: 8 }} closeButton />;
startStorage();
createRoot(document.getElementById('canvas')!).render(<Tooltip.Provider delayDuration={350}><App /><Toasts /></Tooltip.Provider>);
startRendering();

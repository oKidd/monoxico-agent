import { createRoot } from 'react-dom/client';
import App from './App';
import './style.css';
import './theme.css';
import './session.css';
import './screen-preview.css';

createRoot(document.getElementById('root')!).render(<App />);

// Fonts are an enhancement, not a prerequisite for the first usable frame.
// Loading Google Fonts through CSS @import blocked the whole stylesheet on slow/offline connections.
requestAnimationFrame(() => requestAnimationFrame(() => {
  if (document.querySelector('.window')) {
    console.info(`[startup] Interfaz visible en ${Math.round(performance.now())} ms desde la navegación`);
  }
  window.setTimeout(() => {
    const fonts = document.createElement('link');
    fonts.rel = 'stylesheet';
    fonts.href = 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@500;600;700;800&display=swap';
    document.head.append(fonts);
  }, 600);
}));

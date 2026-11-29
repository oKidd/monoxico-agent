import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { cursorPosition, getCurrentWindow, invoke, listen } from '../platform';
import './mascot.css';

const visibleStates = new Set(['Detectando voz', 'Transcribiendo', 'Procesando con Pi', 'Respondiendo']);

function Mascot() {
  const [status, setStatus] = useState('Inicializando');
  const [followCursor, setFollowCursor] = useState(true);
  const [talking, setTalking] = useState(false);
  const [interactionActive, setInteractionActive] = useState(false);
  const eyes = useRef<HTMLImageElement>(null);
  const active = interactionActive || visibleStates.has(status);

  useEffect(() => {
    let mounted = true;
    const unlisten: Array<() => void> = [];
    const connect = async () => {
      try {
        unlisten.push(await listen<{state: string}>('assistant-status', event => {
          if (mounted) {
            setStatus(event.payload.state);
            if (event.payload.state !== 'Respondiendo') setTalking(false);
          }
        }));
        unlisten.push(await listen<{followCursor: boolean}>('mascot-settings', event => {
          if (mounted) setFollowCursor(event.payload.followCursor);
        }));
        unlisten.push(await listen<{talking: boolean}>('mascot-talking', event => {
          if (mounted) setTalking(event.payload.talking);
        }));
        unlisten.push(await listen<{visible: boolean}>('mascot-visibility', event => {
          if (mounted) setInteractionActive(event.payload.visible);
        }));
        if (!mounted) return;
        const [current, settings] = await Promise.all([
          invoke<{state: string}>('assistant_status'),
          invoke<{followCursor: boolean}>('get_settings'),
        ]);
        if (mounted) { setStatus(current.state); setFollowCursor(settings.followCursor); }
      } catch (error) { console.warn('[mascot] No se pudo recibir estado:', error); }
      if (!mounted) unlisten.forEach(off => off());
    };
    void connect();
    return () => { mounted = false; unlisten.forEach(off => off()); };
  }, []);

  useEffect(() => {
    if (!active || !followCursor) {
      eyes.current?.style.setProperty('--look-x', '0px');
      eyes.current?.style.setProperty('--look-y', '0px');
      return;
    }
    const overlay = getCurrentWindow();
    let inFlight = false;
    let stopped = false;
    let center = { x: 0, y: 0 };
    let lastWindowRead = 0;
    const update = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        if (Date.now() - lastWindowRead > 1000) {
          const [point, size] = await Promise.all([overlay.outerPosition(), overlay.outerSize()]);
          center = { x: point.x + size.width / 2, y: point.y + size.height / 2 };
          lastWindowRead = Date.now();
        }
        const mouse = await cursorPosition();
        if (stopped) return;
        const x = Math.max(-4, Math.min(4, (mouse.x - center.x) / 190));
        const y = Math.max(-3, Math.min(3, (mouse.y - center.y) / 240));
        eyes.current?.style.setProperty('--look-x', `${x.toFixed(1)}px`);
        eyes.current?.style.setProperty('--look-y', `${y.toFixed(1)}px`);
      } catch (error) {
        console.warn('[mascot] Cursor no disponible:', error);
        stopped = true;
      } finally { inFlight = false; }
    };
    void update();
    const interval = window.setInterval(() => void update(), 120);
    return () => { stopped = true; window.clearInterval(interval); };
  }, [active, followCursor]);

  return <div className={`mascot-scene${talking && status === 'Respondiendo' ? ' talking' : ''}`} aria-hidden="true">
    <div className="mascot-art">
      <img src="./images/mascot-cara.png" draggable={false} alt="" />
      <img ref={eyes} className="mascot-eyes" src="./images/mascot-ojos.png" draggable={false} alt="" />
    </div>
  </div>;
}

createRoot(document.getElementById('mascot-root')!).render(<Mascot />);

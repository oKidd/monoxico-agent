import { useEffect, useRef, useState } from 'react';
import { emit, getCurrentWindow, invoke, listen } from './platform';
import { Mic, MicOff, KeyRound, Monitor, AudioLines, Check, ChevronRight, Play, Activity, RotateCcw, MessagesSquare, ExternalLink } from 'lucide-react';
import { Button, Card, Input, Select, Slider, Switch } from './components/ui';

type Section = 'General' | 'IA' | 'Audio' | 'Apariencia' | 'Diagnóstico';
type Diagnostic = { at: number; stage: string; message: string };
type SessionContext = { percent: number | null; tokens: number | null; contextWindow: number | null; compacting: boolean; compactionMessage: string; lastCompactionAt: number | null; tokensBefore: number | null; estimatedTokensAfter: number | null };
const emptySessionContext: SessionContext = { percent: null, tokens: null, contextWindow: null, compacting: false, compactionMessage: '', lastCompactionAt: null, tokensBefore: null, estimatedTokensAfter: null };
const nav: Section[] = ['General', 'IA', 'Audio', 'Apariencia', 'Diagnóstico'];
const positions = ['Esquina inferior derecha', 'Esquina superior derecha', 'Esquina inferior izquierda', 'Esquina superior izquierda'];
const savedKeyMask = '••••••••••••••••'; // Indicador visual; la clave real nunca sale del almacén de Windows.

export default function App() {
  const [section, setSection] = useState<Section>('General');
  const [muted, setMuted] = useState(false);
  const [key, setKey] = useState('');
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [keyEditing, setKeyEditing] = useState(false);
  const [model, setModel] = useState('llama-3.3-70b-versatile');
  const [status, setStatus] = useState('Sin configurar');
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(positions[0]);
  const [volume, setVolume] = useState(75);
  const [size, setSize] = useState(180);
  const [followCursor, setFollowCursor] = useState(true);
  const [darkMode, setDarkMode] = useState(false);
  const [screenMargin, setScreenMargin] = useState(40);
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState(true);
  const [appearanceLoaded, setAppearanceLoaded] = useState(false);
  const [assistantState, setAssistantState] = useState('Inicializando');
  const [assistantDetail, setAssistantDetail] = useState('');
  const [devices, setDevices] = useState<{id:number;name:string}[]>([]);
  const [device, setDevice] = useState('default');
  const [level, setLevel] = useState(0);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [testingPi, setTestingPi] = useState(false);
  const [resettingSession, setResettingSession] = useState(false);
  const [configurationSaved, setConfigurationSaved] = useState(false);
  const [sessionContext, setSessionContext] = useState<SessionContext>(emptySessionContext);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const appWindow = getCurrentWindow();
  const previewMascotSize = 22 + (size - 48) * .36;
  const previewMargin = 3 + (screenMargin - 8) * .19;
  const previewAtTop = position.includes('superior');
  const previewAtLeft = position.includes('izquierda');

  useEffect(() => {
    let mounted = true;
    const unsubscribe: Array<() => void> = [];
    const bind = async () => {
      const onStatus = await listen<{state:string;detail:string}>('assistant-status', event => {
        if (!mounted) return;
        setAssistantState(event.payload.state);
        setAssistantDetail(event.payload.detail);
        if (event.payload.state === 'Silenciado') setMuted(true);
        if (event.payload.state === 'Escuchando') setMuted(false);
      });
      unsubscribe.push(onStatus);
      const onDevices = await listen<{id:number;name:string}[]>('assistant-devices', event => {
        if (mounted) setDevices(event.payload);
      });
      unsubscribe.push(onDevices);
      const onLevel = await listen<{rms:number}>('assistant-level', event => {
        if (mounted) setLevel(event.payload.rms);
      });
      unsubscribe.push(onLevel);
      const onDiagnostic = await listen<Diagnostic>('assistant-diagnostic', event => {
        if (mounted) setDiagnostics(previous => [...previous, event.payload].slice(-120));
      });
      unsubscribe.push(onDiagnostic);
      const onSessionContext = await listen<SessionContext>('session-context', event => {
        if (mounted) setSessionContext(event.payload);
      });
      unsubscribe.push(onSessionContext);
      const onInterrupt = await listen('assistant-interrupt', () => {
        audioRef.current?.pause();
        audioRef.current = null;
        void emit('mascot-talking', { talking: false });
      });
      unsubscribe.push(onInterrupt);
      const onReply = await listen<{text:string;id:number}>('assistant-reply', event => {
        if (!mounted) return;
        audioRef.current?.pause();
        const url = new URL('https://moxico-voice-gen.vercel.app/api/tts');
        url.searchParams.set('text', event.payload.text);
        const audio = new Audio(url.toString());
        audioRef.current = audio;
        audio.volume = volumeRef.current / 100;
        audio.addEventListener('playing', () => { if (audioRef.current === audio) void emit('mascot-talking', { talking: true }); });
        audio.addEventListener('waiting', () => { if (audioRef.current === audio) void emit('mascot-talking', { talking: false }); });
        audio.addEventListener('pause', () => { if (audioRef.current === audio) void emit('mascot-talking', { talking: false }); });
        let completed = false;
        const finish = (error?: string) => {
          if (completed) return;
          completed = true;
          if (audioRef.current === audio) {
            audioRef.current = null;
            void emit('mascot-talking', { talking: false });
          }
          void invoke('playback_complete', { id: event.payload.id, error: error ?? null });
        };
        audio.addEventListener('ended', () => finish(), { once: true });
        audio.addEventListener('error', () => finish('No se pudo cargar el audio'), { once: true });
        audio.play().catch(e => finish(String(e)));
      });
      unsubscribe.push(onReply);
      if (!mounted) { unsubscribe.forEach(off => off()); return; }
      try {
        const [current, settings] = await Promise.all([
          invoke<{state:string;muted:boolean;devices:{id:number;name:string}[];diagnostics:Diagnostic[]}>('assistant_status'),
          invoke<{model:string;device:number|null;hasApiKey:boolean;position:string;size:number;followCursor:boolean;darkMode:boolean;diagnosticsEnabled:boolean;volume:number;screenMargin:number;sessionContext:SessionContext}>('get_settings')
        ]);
        if (mounted) {
          setAssistantState(current.state);
          setMuted(current.muted);
          setDevices(current.devices);
          setDiagnostics(previous => [...current.diagnostics, ...previous.filter(item => !current.diagnostics.some(old => old.at === item.at && old.stage === item.stage))].slice(-120));
          setModel(settings.model);
          setDevice(settings.device === null ? 'default' : String(settings.device));
          setVolume(settings.volume);
          setSessionContext(settings.sessionContext ?? emptySessionContext);
          setPosition(settings.position);
          setSize(settings.size);
          setFollowCursor(settings.followCursor);
          setDarkMode(settings.darkMode);
          setScreenMargin(settings.screenMargin);
          setDiagnosticsEnabled(settings.diagnosticsEnabled);
          setAppearanceLoaded(true);
          setHasStoredKey(settings.hasApiKey);
          if (settings.hasApiKey) {
            setStatus('Clave guardada');
            void invoke<string[]>('groq_models', { apiKey: '' }).then(available => {
              if (mounted) setModels(available);
            }).catch(() => { /* La clave permanece guardada aunque Groq esté desconectado */ });
          }
        }
      } catch { /* El proceso principal puede estar todavía iniciando. */ }
    };
    void bind();
    return () => { mounted = false; unsubscribe.forEach(off => off()); audioRef.current?.pause(); audioRef.current = null; };
  }, []);

  const previewMascotSetting = (patch: { size?: number; screenMargin?: number }) => {
    void invoke('preview_appearance', patch).catch(error => setAssistantDetail(`Personaje: ${error}`));
  };

  const persistAppearance = (override: { size?: number; screenMargin?: number }) => {
    void invoke('save_appearance', { position, size, followCursor, darkMode, diagnosticsEnabled, volume, screenMargin, ...override }).catch(error => {
      setAssistantDetail(`Personaje: ${error}`);
    });
  };

  useEffect(() => {
    if (!appearanceLoaded) return;
    const timer = window.setTimeout(() => {
      void invoke('save_appearance', { position, size, followCursor, darkMode, diagnosticsEnabled, volume, screenMargin }).catch(error => {
        setAssistantDetail(`Personaje: ${error}`);
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [appearanceLoaded, position, size, followCursor, darkMode, diagnosticsEnabled, volume, screenMargin]);

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light';
  }, [darkMode]);

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [section]);

  useEffect(() => {
    if (!diagnosticsEnabled && section === 'Diagnóstico') setSection('General');
  }, [diagnosticsEnabled, section]);

  async function resetSession() {
    if (!window.confirm('¿Iniciar una sesión nueva? La sesión actual se conservará para poder recuperarla después.')) return;
    setResettingSession(true);
    try { await invoke('restart_session'); }
    catch (error) { setAssistantDetail(`Sesión: ${error}`); }
    finally { setResettingSession(false); }
  }

  async function testPi() {
    setTestingPi(true);
    try { await invoke<string>('test_pi'); }
    catch (error) { setAssistantDetail(`pi: ${error}`); }
    finally { setTestingPi(false); }
  }

  async function testVoice() {
    let playbackId: number;
    try { playbackId = await invoke<number>('begin_playback'); } catch (e) { setAssistantDetail(String(e)); return; }
    const url = new URL('https://moxico-voice-gen.vercel.app/api/tts');
    url.searchParams.set('text', 'Hola, soy Monochico');
    const audio = new Audio(url.toString());
    audioRef.current = audio;
    audio.volume = volumeRef.current / 100;
    audio.addEventListener('playing', () => { if (audioRef.current === audio) void emit('mascot-talking', { talking: true }); });
    audio.addEventListener('pause', () => { if (audioRef.current === audio) void emit('mascot-talking', { talking: false }); });
    let completed = false;
    const finish = (error?: string) => {
      if (completed) return;
      completed = true;
      if (audioRef.current === audio) {
        audioRef.current = null;
        void emit('mascot-talking', { talking: false });
      }
      void invoke('playback_complete', { id: playbackId, error: error ?? null });
    };
    audio.addEventListener('ended', () => finish(), { once: true });
    audio.addEventListener('error', () => finish('No se pudo cargar el audio'), { once: true });
    audio.play().catch(e => finish(String(e)));
  }

  async function check() {
    setBusy(true);
    setConfigurationSaved(false);
    try {
      const result = await invoke<string[]>('groq_models', { apiKey: key });
      await invoke('save_settings', { apiKey: key, model });
      setModels(result);
      setHasStoredKey(true);
      setConfigurationSaved(true);
      setKey('');
      setKeyEditing(false);
      setStatus('Conectado');
    } catch (e) { setStatus(String(e)); }
    finally { setBusy(false); }
  }
  async function save(selectedModel = model) {
    setConfigurationSaved(false);
    try {
      await invoke('save_settings', { apiKey: key, model: selectedModel });
      setConfigurationSaved(true);
      if (key) { setHasStoredKey(true); setKey(''); setKeyEditing(false); }
      setStatus(key.trim() || hasStoredKey ? 'Guardado' : 'Modelo guardado');
    } catch (e) { setStatus(`Error al guardar: ${e}`); }
  }
  async function toggle() {
    const next = !muted;
    try { await invoke('set_muted', { muted: next }); setMuted(next); }
    catch (e) { setAssistantState('Error'); setAssistantDetail(`microphone: ${e}`); }
  }

  return <main className="window" onContextMenu={event => event.preventDefault()}>
    <header className="titlebar">
      <div className="traffic">
        <button className="close" aria-label="Cerrar" onClick={() => void appWindow.close()} />
        <button className="minimize" aria-label="Minimizar" onClick={() => void appWindow.minimize()} />
      </div>
      <span>Monoxico</span>
    </header>
    <div className="layout">
      <aside>
        <nav>{nav.filter(item => item !== 'Diagnóstico' || diagnosticsEnabled).map(item => <button className={section === item ? 'selected' : ''} onClick={() => setSection(item)} key={item}>
          <span className="navico">{[<Mic />, <KeyRound />, <AudioLines />, <Monitor />, <Activity />][nav.indexOf(item)]}</span>{item}<ChevronRight className="chev" />
        </button>)}</nav>
        <div className="sidebar-bottom"><div className="avatar"><img src="./images/app-icon.png" alt="Monoxico" draggable={false} /></div><div><b>Monoxico</b><small>Versión 0.1.3</small></div></div>
      </aside>
      <section className="content" ref={contentRef}>
        <div className="section-view" key={section}>
        <div className="heading"><div><span className="eyebrow">PREFERENCIAS</span><h1>{section}</h1></div><div className="status-pill" title={assistantDetail}><i />{assistantState === 'Esperando instrucción' ? 'Esperando' : assistantState === 'Procesando con Pi' ? 'Procesando' : assistantState === 'Detectando voz' ? 'Detectando' : assistantState}</div></div>
        {section === 'General' && <>
          <Card className="hero-card"><div className="hero-copy"><div className="wave"><AudioLines size={17} /></div><h2>Siempre a tu lado.</h2><p>Monoxico escucha localmente y solo responde cuando dices su nombre.</p></div>
            <Button className={'primary hero-mute ' + (muted ? 'muted' : '')} onClick={toggle} title={muted ? 'Activar micrófono' : 'Silenciar micrófono'}>{muted ? <MicOff size={16} /> : <Mic size={16} />}<span>{muted ? 'Activar' : 'Silenciar'}</span></Button>
          </Card>
          <div className="section-label">ESTADO DEL ASISTENTE</div>
          <Card className="row-card"><div className="row-icon green"><Mic size={17} /></div><div className="row-text"><b>Reconocimiento local</b><small>Faster Whisper · Español · CPU INT8</small></div><span className="tag" title={assistantDetail}>{assistantState}</span></Card>
          <Card className="row-card"><div className="row-icon purple"><AudioLines size={17} /></div><div className="row-text"><b>Motor de inteligencia</b><small title={assistantDetail}>{assistantState === 'Error' ? assistantDetail : hasStoredKey || status === 'Conectado' ? model : 'Conecta tu cuenta Groq para empezar'}</small></div><button className="text-button" onClick={() => setSection('IA')}>Configurar <ChevronRight size={14} /></button></Card>
          <Card className="row-card preference-row"><div className="row-icon purple"><Activity size={17} /></div><div className="row-text"><b>Diagnóstico</b><small>Mostrar la vista en el menú lateral</small></div><Switch aria-label="Mostrar la vista Diagnóstico" checked={diagnosticsEnabled} onCheckedChange={setDiagnosticsEnabled} /></Card>
          <Card className="row-card preference-row"><div className="row-icon purple"><MessagesSquare size={17} /></div><div className="row-text"><b>Sesión de Monoxico</b><small>{resettingSession ? 'Reiniciando sesión…' : sessionContext.compacting ? 'Comprimiendo contexto…' : sessionContext.percent !== null ? `Contexto ocupado: ${Math.round(sessionContext.percent)}%` : 'Contexto: —'}</small>{sessionContext.percent !== null && !sessionContext.compacting && !resettingSession && <progress className="session-context-progress" value={Math.min(100,Math.max(0,sessionContext.percent))} max={100} aria-label={`Uso de contexto ${Math.round(sessionContext.percent)} por ciento`} />}</div><Button className="secondary session-reset" aria-label="Reiniciar sesión" title="Reiniciar sesión" disabled={resettingSession || assistantState === 'Procesando con Pi' || assistantState === 'Respondiendo'} onClick={() => void resetSession()}>{resettingSession ? '…' : <RotateCcw size={14} />}</Button></Card>
          <div className="footnote">El audio se procesa en este dispositivo. No se guardan grabaciones.</div>
        </>}
        {section === 'IA' && <>
          <div className="section-label">PROVEEDOR</div>
          <Card className="form-card"><div className="groq-key-heading"><label htmlFor="groq-key">Groq API Key</label><a className="groq-key-link" href="https://console.groq.com/keys" target="_blank" rel="noreferrer"><ExternalLink size={12} /> Obtener una key</a></div><p>{hasStoredKey ? 'Clave guardada. Escribe aquí para reemplazarla.' : 'Inicia sesión en Groq, crea una API key y luego cópiala y pégala aquí.'}</p><div className="input-wrap"><KeyRound size={16} /><Input id="groq-key" type="password" autoComplete="off" spellCheck={false} placeholder="gsk_••••••••••••••••••••••••" value={key || (hasStoredKey && !keyEditing ? savedKeyMask : '')} onFocus={() => setKeyEditing(true)} onBlur={() => setKeyEditing(false)} onChange={e => { setKey(e.target.value); setConfigurationSaved(false); }} /></div><div className="form-actions"><span className={['Conectado','Guardado','Clave guardada'].includes(status) ? 'connected' : ''}><i />{status}</span><Button className="secondary" disabled={(!key.trim() && !hasStoredKey) || busy} onClick={check}>{busy ? 'Verificando…' : 'Verificar conexión'}</Button></div></Card>
          <div className="section-label">MODELO</div>
          <Card className="form-card"><label>Modelo de Groq</label><p>Elige un modelo compatible disponible en tu cuenta.</p><Select ariaLabel="Modelo de Groq" value={model} onValueChange={value => { setModel(value); void save(value); }} options={[...new Set([model, ...models])].map(m => ({ value: m, label: m }))} /><Button className={`secondary full${configurationSaved ? ' is-saved' : ''}`} onClick={() => void save()}><Check size={15} /> {configurationSaved ? 'Guardado' : 'Guardar configuración'}</Button></Card>
          <div className="notice">Pi usa sus herramientas disponibles para responder y ejecutar acciones. Dale solo instrucciones de confianza.</div>
        </>}
        {section === 'Audio' && <>
          <div className="section-label">ENTRADA</div>
          <Card className="form-card"><label>Reconocimiento de voz</label><p>Transcripción local con Faster Whisper. El modelo se mantiene en memoria mientras Monoxico está activo.</p><div className="setting-line"><span>Modelo</span><b>base · CPU INT8</b></div><div className="setting-line"><span>Idioma</span><b>Español</b></div><div className="setting-line"><span>Hilos CPU</span><b>2</b></div><label>Micrófono</label><Select ariaLabel="Micrófono" value={device} onValueChange={value => { setDevice(value); void invoke('set_device', { device: value === 'default' ? null : Number(value) }).catch(e => setAssistantDetail(String(e))); }} options={[{value:'default',label:'Predeterminado'},...devices.map(d => ({value:String(d.id),label:d.name}))]} /></Card>
          <div className="section-label">VOZ</div>
          <Card className="form-card"><label>Voz de Monoxico</label><p>Generada al responder. Requiere conexión a internet.</p><div className="setting-line"><span>Volumen</span><Slider min={0} max={100} value={volume} onValueChange={setVolume} ariaLabel="Volumen" /></div><Button className="secondary" onClick={() => void testVoice()}><Play size={14} /> Probar voz</Button></Card>
        </>}
        {section === 'Diagnóstico' && <>
          <div className="section-label">ESTADO EN VIVO</div>
          <Card className="form-card diagnostic-panel">
            <b>{assistantState}</b>
            <p>{assistantDetail || 'Esperando eventos del asistente.'}</p>
            <label>Nivel de entrada · RMS {level.toFixed(4)}</label>
            <progress aria-label="Nivel del micrófono" value={Math.min(level * 2000, 100)} max={100} />
            <p>Habla para comprobar el micrófono. VAD y transcripción aparecerán abajo.</p>
            <Button className="secondary" disabled={testingPi} onClick={() => void testPi()}>{testingPi ? 'Probando Pi…' : 'Probar Pi'}</Button>
          </Card>
          <div className="section-label">EVENTOS DE ESTA SESIÓN</div>
          <Card className="form-card diagnostic-log" aria-live="polite">
            {diagnostics.length === 0 && <p>Todavía no hay eventos.</p>}
            {[...diagnostics].reverse().map((entry, i) => <div className="diagnostic-entry" key={`${entry.at}-${i}`}>
              <small>{new Date(entry.at).toLocaleTimeString()} · {entry.stage}</small>
              <span>{entry.message}</span>
            </div>)}
          </Card>
          <div className="notice">Las transcripciones aparecen solo aquí y no se guardan en disco. No compartas el registro si contiene conversaciones privadas.</div>
        </>}
        {section === 'Apariencia' && <>
          <div className="section-label">PERSONAJE</div>
          <Card className="form-card appearance-panel">
            <div className="screen-preview-wrap">
              <div className={`screen-preview${darkMode ? ' dark' : ''}`} aria-label="Vista previa aproximada de la pantalla">
                <div className={`screen-preview-mascot${followCursor ? ' follows-cursor' : ''}`} data-corner={`${previewAtTop?'top':'bottom'}-${previewAtLeft?'left':'right'}`} style={{width:previewMascotSize,height:previewMascotSize*555/765,marginTop:previewAtTop?previewMargin:'auto',marginBottom:previewAtTop?'auto':previewMargin+15,marginLeft:previewAtLeft?previewMargin:'auto',marginRight:previewAtLeft?'auto':previewMargin}}>
                  <img src="./images/mascot-cara.png" alt="" />
                  <img className="screen-preview-eyes" src="./images/mascot-ojos.png" alt="" />
                </div>
                <div className="preview-taskbar" aria-hidden="true"><span className="taskbar-start"><i /><i /><i /><i /></span><span className="taskbar-apps"><i /><i /><i /></span><span className="taskbar-tray"><i /><i /><b /></span></div>
              </div>
              <small>Vista aproximada del escritorio</small>
            </div>
            <div className="appearance-dock">
              <div className="appearance-dock-item position-control"><label>Posición</label><Select ariaLabel="Posición del personaje" value={position} onValueChange={setPosition} options={positions.map(p => ({ value: p, label: p }))} /></div>
              <div className="appearance-dock-item"><label>Tamaño · {size} px</label><Slider min={48} max={160} value={size} onValueChange={value => { setSize(value); previewMascotSetting({ size: value }); }} onValueCommit={value => persistAppearance({ size: value })} ariaLabel="Tamaño del personaje" /></div>
              <div className="appearance-dock-item"><label>Distancia al borde · {screenMargin} px</label><Slider min={8} max={80} value={screenMargin} onValueChange={value => { setScreenMargin(value); previewMascotSetting({ screenMargin: value }); }} onValueCommit={value => persistAppearance({ screenMargin: value })} ariaLabel="Distancia al borde de pantalla" /></div>
              <div className="appearance-dock-item dock-switch"><span>Seguir cursor</span><Switch aria-label="Seguir cursor" checked={followCursor} onCheckedChange={setFollowCursor} /></div>
              <div className="appearance-dock-item dock-switch"><span>Modo oscuro</span><Switch aria-label="Modo oscuro" checked={darkMode} onCheckedChange={setDarkMode} /></div>
            </div>
          </Card>
          <div className="notice">La apariencia del personaje conserva las proporciones originales de las imágenes.</div>
        </>}
        </div>
      </section>
    </div>
  </main>;
}

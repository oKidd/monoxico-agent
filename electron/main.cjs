const { app, BrowserWindow, Tray, Menu, ipcMain, safeStorage, screen, nativeImage, shell } = require('electron');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');

const dev = !app.isPackaged;
const root = path.resolve(__dirname, '..');
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
let mainWindow, mascotWindow, mascotFadeTimer, tray, worker, pi, settings = {}, devices = [], diagnostics = [];
let status = 'Inicializando', muted = false, processing = false, speaking = false, replyId = 0, conversationReplyId = 0, currentReply = '', mascotTalking = false, wakeHideTimer;
let sessionContext = {percent:null,tokens:null,contextWindow:null,compacting:false,compactionMessage:'',lastCompactionAt:null,tokensBefore:null,estimatedTokensAfter:null};

function loadSettings() {
  try { settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { settings = {}; }
  const oldSettings={...settings};
  settings = { model:'llama-3.3-70b-versatile', device:null, sessionId:'monochico', sessionContext:null, position:'Esquina inferior derecha', size:64, volume:75, screenMargin:40, darkMode:false, diagnosticsEnabled:true,
    followCursor:oldSettings.followCursor ?? oldSettings.follow_cursor ?? true, darkMode:oldSettings.darkMode ?? false,
    diagnosticsEnabled:oldSettings.diagnosticsEnabled ?? true, ...oldSettings };
  if(settings.appearanceVersion!==2){if(settings.size===180||settings.size===96)settings.size=64;settings.appearanceVersion=2;writeSettings();}
  settings.size=Math.max(48,Math.min(160,Number(settings.size)||64));
  if(settings.sessionContext&&typeof settings.sessionContext==='object')sessionContext={...sessionContext,...settings.sessionContext};
  if(sessionContext.compacting){sessionContext.compacting=false;sessionContext.compactionMessage='La compresión se interrumpió al cerrar Monoxico.';settings.sessionContext=sessionContext;writeSettings();}
}
function writeSettings() { fs.mkdirSync(app.getPath('userData'), {recursive:true}); fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2)); }
function updateSessionContext(patch) { sessionContext={...sessionContext,...patch};settings.sessionContext=sessionContext;writeSettings();send('session-context',sessionContext); }
async function secureStorageAvailable() { return typeof safeStorage.isAsyncEncryptionAvailable==='function' ? safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable(); }
async function decryptApiKey() {
  if(!settings.encryptedApiKey||!await secureStorageAvailable())return '';
  const encrypted=Buffer.from(settings.encryptedApiKey,'base64');
  if(typeof safeStorage.decryptStringAsync!=='function')return safeStorage.decryptString(encrypted);
  const decrypted=await safeStorage.decryptStringAsync(encrypted);
  const key=typeof decrypted==='string'?decrypted:decrypted.result;
  if(typeof decrypted!=='string'&&decrypted.shouldReEncrypt){settings.encryptedApiKey=(await safeStorage.encryptStringAsync(key)).toString('base64');writeSettings();}
  return key;
}
function send(channel, payload) { for (const win of [mainWindow, mascotWindow]) if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }
function diagnostic(stage, message) {
  const entry = {at:Date.now(), stage, message:String(message).slice(0,500)};
  diagnostics.push(entry); diagnostics = diagnostics.slice(-120); send('assistant-diagnostic', entry);
}
function setMascotVisible(visible) {
  if(!mascotWindow||mascotWindow.isDestroyed())return;
  const show=visible&&!muted;
  if(mascotFadeTimer){clearInterval(mascotFadeTimer);mascotFadeTimer=null;}
  if(show&&!mascotWindow.isVisible()){mascotWindow.setOpacity(0);mascotWindow.showInactive();}
  const from=mascotWindow.getOpacity(),target=show?1:0;
  if(!show&&!mascotWindow.isVisible())return;
  mascotWindow.webContents.send('mascot-visibility',{visible:show});
  if(Math.abs(from-target)<0.01){mascotWindow.setOpacity(target);if(!show)mascotWindow.hide();return;}
  const started=Date.now(),duration=220;
  mascotFadeTimer=setInterval(()=>{
    if(!mascotWindow||mascotWindow.isDestroyed()){clearInterval(mascotFadeTimer);mascotFadeTimer=null;return;}
    const progress=Math.min(1,(Date.now()-started)/duration),eased=1-Math.pow(1-progress,3);
    mascotWindow.setOpacity(from+(target-from)*eased);
    if(progress>=1){clearInterval(mascotFadeTimer);mascotFadeTimer=null;if(!show)mascotWindow.hide();}
  },16);
}
function publish(next, detail='') {
  status = next;
  if(next==='Respondiendo')setMascotVisible(true);
  if(next==='Error'||next==='Silenciado')setMascotVisible(false);
  send('assistant-status', {state:next, detail}); diagnostic(next, detail);
  console.log(`[assistant] state=${next} stage=${detail}`);
}
function sendWorker(command) {
  if (!worker || worker.killed || !worker.stdin.writable) throw new Error('El proceso de transcripción no está disponible');
  worker.stdin.write(JSON.stringify(command)+'\n');
}
function workerCommand() {
  if(app.isPackaged){
    const executable=path.join(process.resourcesPath,'runtime','MonoxicoWhisper.exe');
    return {executable,args:[],cwd:app.getPath('userData'),model:path.join(process.resourcesPath,'runtime','whisper-model')};
  }
  const py=path.join(root,'.venv','Scripts','python.exe');
  return {executable:fs.existsSync(py)?py:'python',args:[path.join(root,'whisper','worker.py')],cwd:root,model:null};
}
function startWorker() {
  if (worker && !worker.killed) return;
  publish('Inicializando','whisper');
  const runtime=workerCommand();
  worker = spawn(runtime.executable, runtime.args, {cwd:runtime.cwd, windowsHide:true, env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',...(runtime.model?{MONOXICO_WHISPER_MODEL:runtime.model}:{})}});
  if(settings.device!==null&&settings.device!==undefined){worker.stdin.write(JSON.stringify({type:'device',id:settings.device})+'\n');}
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', text => { const line=String(text).trim(); if(line) { diagnostic('Python stderr',line); console.error('[whisper stderr]',line); } });
  const lines = createInterface({input:worker.stdout});
  lines.on('line', line => {
    let e; try { e=JSON.parse(line); } catch { diagnostic('Worker IPC','Línea JSON inválida'); return; }
    switch(e.type) {
      case 'ready': ensureMascot(); if(!muted&&!processing&&!speaking) publish('Escuchando','microphone'); break;
      case 'devices': devices=e.items||[]; send('assistant-devices',devices); break;
      case 'state': if(!processing&&!muted) publish(e.value||'Escuchando','microphone'); break;
      case 'level': send('assistant-level',e); break;
      case 'vad': diagnostic('VAD',e.active?'Voz detectada':'Fin de la voz'); break;
      case 'transcript': diagnostic('Transcripción',`${e.text||''} (${e.latency_ms||0} ms)`); break;
      case 'wake':
        diagnostic('Activación',e.detected?'Nombre reconocido':'Sin nombre de activación');
        if(e.detected&&!muted){clearTimeout(wakeHideTimer);setMascotVisible(true);wakeHideTimer=setTimeout(()=>setMascotVisible(false),8000);}
        break;
      case 'echo_ignored': diagnostic('Filtro de eco','Transcripción coincide con la voz del asistente; descartada'); break;
      case 'conversation': diagnostic('Conversación',e.reason||'estado actualizado'); break;
      case 'interrupt': if(!muted) interruptPlayback(true); break;
      case 'activation':
        clearTimeout(wakeHideTimer);if(!muted)setMascotVisible(true);
        if(e.interrupt&&!muted) interruptPlayback(false);
        if(!muted&&!processing) { processing=true; try{sendWorker({type:'pause'});}catch{} void processActivation(e.text||''); }
        break;
      case 'error': publish('Error',`${e.stage||'worker'}: ${e.message||'unknown'}`); break;
    }
  });
  worker.on('exit',(code,signal)=>{ worker=null; if(!app.isQuitting){publish('Error',`Worker terminó (${code??signal}). Reintentando en 5 segundos`); setTimeout(startWorker,5000);} });
  worker.on('error',err=>{publish('Error',`No se pudo iniciar Python: ${err.message}`);});
}
async function createPi() {
  if(pi) return pi;
  const key = await decryptApiKey();
  if(!key) throw new Error('Configura y guarda tu API key de Groq');
  const piExecutable=app.isPackaged?path.join(process.resourcesPath,'runtime','pi','pi.exe'):'pi';
  if(app.isPackaged&&!fs.existsSync(piExecutable))throw new Error('No se encontró el runtime integrado de Pi');
  const piArgs=['--mode','rpc','--model',`groq/${settings.model}`,'--session-dir',path.join(app.getPath('userData'),'sessions'),'--session-id',settings.sessionId||'monochico'];
  if(process.platform==='win32')piArgs.push('--tools','read,powershell,edit,write,grep,find,ls','--append-system-prompt','Eres el asistente de escritorio Monoxico en Windows. Cuando el usuario pida abrir, cerrar, iniciar o cambiar algo en el PC, ejecuta la acción con la herramienta PowerShell; no respondas solo con instrucciones. Usa Start-Process para abrir programas y verifica el resultado antes de afirmar que funcionó. Si una acción requiere permisos de administrador, explícalo y pide al usuario que reinicie Monoxico como administrador; nunca afirmes que tienes elevación automática.');
  const child=spawn(piExecutable,piArgs,{cwd:app.getPath('home'),windowsHide:true,env:{...process.env,GROQ_API_KEY:key},stdio:['pipe','pipe','pipe']});
  const lines=createInterface({input:child.stdout});
  const queue=[]; let waiter=null,exited=false;
  lines.on('line',line=>{try{const v=JSON.parse(line); if(waiter){const pending=waiter;waiter=null;clearTimeout(pending.timer);pending.resolve(v);}else queue.push(v);}catch{}});
  child.once('exit',()=>{exited=true;if(waiter){const pending=waiter;waiter=null;clearTimeout(pending.timer);pending.reject(new Error('Pi cerró el canal RPC'));}});
  child.stderr.on('data',data=>{const message=String(data).trim();if(message)diagnostic('Pi stderr',message.slice(0,400));});
  const client={child,model:settings.model,queue,lines,next:()=>new Promise((resolve,reject)=>{if(queue.length)return resolve(queue.shift());if(exited)return reject(new Error('Pi cerró el canal RPC'));const pending={resolve,reject,timer:null};waiter=pending;pending.timer=setTimeout(()=>{if(waiter===pending)waiter=null;reject(new Error('Pi no respondió en 120 segundos'));},120000);})};
  child.on('error',err=>diagnostic('Pi',err.message)); pi=client; return client;
}
async function promptPi(text) {
  if(pi&&pi.model!==settings.model){pi.child.kill();pi=null;}
  const client=await createPi(); client.child.stdin.write(JSON.stringify({id:'voice-prompt',type:'prompt',message:text})+'\n');
  let accepted=false,response='',error=null;
  while(true){
    const r=await client.next();
    if(r.type==='tool_execution_start'){diagnostic('Ejecución Pi',`Iniciando herramienta: ${r.toolName||'desconocida'}`);continue;}
    if(r.type==='tool_execution_end'){const detail=r.isError?(r.result?.content||[]).filter(item=>item.type==='text').map(item=>item.text).join(' ').slice(0,300):'completada';diagnostic('Ejecución Pi',`${r.toolName||'Herramienta'} ${r.isError?`falló: ${detail}`:detail}`);continue;}
    if(r.type==='compaction_start'){updateSessionContext({compacting:true,compactionMessage:`Comprimiendo contexto (${r.reason||'automático'})…`});continue;}
    if(r.type==='compaction_end'){const failed=!!r.errorMessage||r.aborted===true;updateSessionContext({compacting:false,compactionMessage:failed?'La compresión no se completó.':'Última compresión completada.',lastCompactionAt:Date.now(),tokensBefore:r.result?.tokensBefore??null,estimatedTokensAfter:r.result?.estimatedTokensAfter??null});continue;}
    if(r.type==='response'&&r.id==='voice-prompt'){if(!r.success)throw new Error(`Pi rechazó la instrucción: ${r.error||'desconocido'}`);accepted=true;if(r.data?.disposition==='handled'){await safeRefreshSessionStats(client);return '';}}
    if(r.type==='message_end'&&r.message?.role==='assistant'){if(['error','aborted'].includes(r.message.stopReason))error=r.message.errorMessage||'Pi interrumpido';response=(r.message.content||[]).filter(b=>b.type==='text').map(b=>b.text).join(' ')||response;}
    if(r.type==='agent_settled'){if(!accepted)throw new Error('Pi no confirmó el prompt');if(error)throw new Error(error);if(r.aborted)throw new Error('Pi canceló la respuesta');await safeRefreshSessionStats(client);return response;}
  }
}
async function safeRefreshSessionStats(client) {
  try { await refreshSessionStats(client); }
  catch(error) { diagnostic('Sesión',`No se pudo actualizar el uso de contexto: ${error.message}`); }
}
async function refreshSessionStats(client) {
  const id=`session-stats-${randomUUID()}`;
  client.child.stdin.write(JSON.stringify({id,type:'get_session_stats'})+'\n');
  while(true){
    const record=await client.next();
    if(record.type==='response'&&record.id===id){
      if(!record.success)throw new Error(record.error||'No se pudieron leer las estadísticas de la sesión');
      const usage=record.data?.contextUsage||{};
      updateSessionContext({percent:Number.isFinite(usage.percent)?usage.percent:null,tokens:Number.isFinite(usage.tokens)?usage.tokens:null,contextWindow:Number.isFinite(usage.contextWindow)?usage.contextWindow:null});
      return;
    }
    if(record.type==='compaction_start')updateSessionContext({compacting:true,compactionMessage:`Comprimiendo contexto (${record.reason||'automático'})…`});
    if(record.type==='compaction_end'){const failed=!!record.errorMessage||record.aborted===true;updateSessionContext({compacting:false,compactionMessage:failed?'La compresión no se completó.':'Última compresión completada.',lastCompactionAt:Date.now(),tokensBefore:record.result?.tokensBefore??null,estimatedTokensAfter:record.result?.estimatedTokensAfter??null});}
  }
}
async function processActivation(text) {
  publish('Procesando con Pi','pi'); diagnostic('Instrucción a Pi',text);
  try {
    const reply=await promptPi(text);
    if(!reply.trim()){await resume(false);return;}
    speaking=true; const id=++replyId; conversationReplyId=id;currentReply=reply;
    try{if(!muted)sendWorker({type:'monitor',speech:reply});}catch(e){diagnostic('Interrupción',e.message);}
    publish('Respondiendo','tts');send('assistant-reply',{text:reply,id});
    setTimeout(()=>{if(speaking&&replyId===id)void resume(false);},90000);
  } catch(e) {publish('Error',`pi: ${e.message}`);setTimeout(()=>void resume(false),2000);}
}
async function resume(continueConversation=false) {
  clearTimeout(wakeHideTimer);setMascotVisible(false);
  currentReply='';processing=false;speaking=false;
  if(!muted){try{sendWorker({type:'resume',conversationSeconds:continueConversation?20:0});publish(continueConversation?'Esperando instrucción':'Escuchando',continueConversation?'conversación activa · 20 segundos':'microphone');}catch(e){publish('Error',`microphone: ${e.message}`);}}
  else publish('Silenciado','microphone');
}
function interruptPlayback(waiting) {
  if(!speaking)return;
  speaking=false;++replyId;conversationReplyId=0;currentReply='';processing=false;setMascotVisible(true);send('assistant-interrupt',{});diagnostic('Interrupción','Nombre detectado durante la respuesta; audio detenido');
  if(waiting&&!muted){try{sendWorker({type:'resume'});}catch{}publish('Esperando instrucción','wake');}
}
function createMainWindow() {
  mainWindow=new BrowserWindow({width:520,height:390,minWidth:520,minHeight:390,resizable:false,frame:false,show:false,backgroundColor:'#101018',title:'Monoxico',icon:app.isPackaged?path.join(process.resourcesPath,'runtime','monoxico.ico'):path.join(root,'assets','monoxico.ico'),webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  mainWindow.webContents.setWindowOpenHandler(({url})=>{
    if(url==='https://console.groq.com/keys')void shell.openExternal(url).catch(error=>console.error('[external-link]',error));
    return {action:'deny'};
  });
  mainWindow.webContents.on('did-fail-load',(_event,code,description,url)=>console.error(`[window] load failed (${code}): ${description} · ${url}`));
  mainWindow.once('ready-to-show',()=>mainWindow.show());
  if(dev)mainWindow.loadURL('http://127.0.0.1:5173');else mainWindow.loadFile(path.join(root,'dist','index.html'));
  mainWindow.on('close',event=>{if(tray&&!app.isQuitting){event.preventDefault();mainWindow.hide();}});
  mainWindow.on('closed',()=>{mainWindow=null;});
}
function ensureMascot() {
  if(mascotWindow&&!mascotWindow.isDestroyed())return;
  mascotWindow=new BrowserWindow({width:180,height:140,show:false,frame:false,transparent:true,alwaysOnTop:true,skipTaskbar:true,focusable:false,resizable:false,hasShadow:false,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  mascotWindow.setIgnoreMouseEvents(true,{forward:true});mascotWindow.setAlwaysOnTop(true,'screen-saver');mascotWindow.setOpacity(0);
  mascotWindow.webContents.once('did-finish-load',()=>mascotWindow.webContents.send('mascot-visibility',{visible:mascotWindow.isVisible()}));
  if(dev)mascotWindow.loadURL('http://127.0.0.1:5173/mascot.html');else mascotWindow.loadFile(path.join(root,'dist','mascot.html'));
  positionMascot(); mascotWindow.on('closed',()=>mascotWindow=null);
}
function positionMascot() {
  if(!mascotWindow)return;
  const bounds=mainWindow&&!mainWindow.isDestroyed()?mainWindow.getBounds():null;
  const display=bounds?screen.getDisplayMatching(bounds):screen.getPrimaryDisplay();const area=display.workArea;
  const width=Math.max(48,Math.min(160,Number(settings.size)||64)),height=Math.round(width*555/765),margin=Math.max(8,Math.min(80,Number(settings.screenMargin)||40));
  const left=String(settings.position).includes('izquierda'),top=String(settings.position).includes('superior');
  const desiredX=left?area.x+margin:area.x+area.width-width-margin;
  const desiredY=top?area.y+margin:area.y+area.height-height-margin;
  const x=Math.max(area.x,Math.min(desiredX,area.x+area.width-width));
  const y=Math.max(area.y,Math.min(desiredY,area.y+area.height-height));
  mascotWindow.setBounds({x,y,width,height});
}
function createTray() {
  const iconPath=app.isPackaged?path.join(process.resourcesPath,'runtime','monoxico.png'):path.join(root,'assets','monoxico.png');let icon=nativeImage.createFromPath(iconPath);if(!icon.isEmpty())icon=icon.resize({width:16,height:16});else icon=nativeImage.createEmpty();
  tray=new Tray(icon);tray.setToolTip('Monoxico');tray.setContextMenu(Menu.buildFromTemplate([{label:'Mostrar Monoxico',click:()=>{mainWindow?.show();mainWindow?.focus();}},{label:muted?'Activar micrófono':'Silenciar micrófono',click:()=>{void setMuted(!muted);}},{type:'separator'},{label:'Salir',click:()=>{app.isQuitting=true;app.quit();}}]));tray.on('double-click',()=>{mainWindow?.show();mainWindow?.focus();});
}
async function setMuted(value){muted=value;if(muted){try{sendWorker({type:'pause',muted:true});}catch{}publish('Silenciado','microphone');}else if(speaking){try{sendWorker({type:'monitor',speech:currentReply});}catch{}}else if(!processing)await resume(false);if(tray)createTrayMenu();}
function createTrayMenu(){if(!tray)return;tray.setContextMenu(Menu.buildFromTemplate([{label:'Mostrar Monoxico',click:()=>{mainWindow?.show();mainWindow?.focus();}},{label:muted?'Activar micrófono':'Silenciar micrófono',click:()=>{void setMuted(!muted);}},{type:'separator'},{label:'Salir',click:()=>{app.isQuitting=true;app.quit();}}]));}

ipcMain.handle('window-control',(_e,action)=>{if(action==='close')mainWindow?.hide();if(action==='minimize')mainWindow?.minimize();});
ipcMain.handle('window-info',(_e,kind)=>kind==='position'?mascotWindow?.getPosition().reduce((o,v,i)=>(o[i?'y':'x']=v,o),{}) : (()=>{const [width,height]=mascotWindow?.getSize()||[0,0];return{width,height};})());
ipcMain.handle('cursor-position',()=>screen.getCursorScreenPoint());
ipcMain.on('renderer-event',(_e,event,payload)=>{if(event==='mascot-talking'){mascotTalking=!!payload?.talking;send('mascot-talking',{talking:mascotTalking});}});
ipcMain.handle('command',async(_e,command,args={})=>{
 switch(command){
  case 'get_settings':return{model:settings.model,device:settings.device,hasApiKey:!!settings.encryptedApiKey,position:settings.position,size:settings.size,followCursor:settings.followCursor,darkMode:settings.darkMode,diagnosticsEnabled:settings.diagnosticsEnabled,volume:settings.volume,screenMargin:settings.screenMargin,sessionContext};
  case 'preview_appearance':if(args.size!==undefined){if(!Number.isFinite(args.size)||args.size<48||args.size>160)throw Error('Tamaño inválido');settings.size=args.size;}if(args.screenMargin!==undefined){if(!Number.isFinite(args.screenMargin)||args.screenMargin<8||args.screenMargin>80)throw Error('Distancia al borde inválida');settings.screenMargin=args.screenMargin;}positionMascot();return;
  case 'assistant_status':return{state:status,devices,muted,diagnostics};
  case 'groq_models':{let key=args.apiKey;if(!key)key=await decryptApiKey();if(!key)throw Error('Guarda una API key de Groq para verificar la conexión');const r=await fetch('https://api.groq.com/openai/v1/models',{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error(`Groq respondió con ${r.status}`);return(await r.json()).data.map(m=>m.id).sort();}
  case 'save_settings':if(args.apiKey?.trim()){if(!await secureStorageAvailable())throw Error('El cifrado seguro de Windows no está disponible');settings.encryptedApiKey=(typeof safeStorage.encryptStringAsync==='function'?await safeStorage.encryptStringAsync(args.apiKey.trim()):safeStorage.encryptString(args.apiKey.trim())).toString('base64');}settings.model=args.model;writeSettings();if(pi){pi.child.kill();pi=null;}return;
  case 'save_appearance':if(!['Esquina inferior derecha','Esquina superior derecha','Esquina inferior izquierda','Esquina superior izquierda'].includes(args.position)||!Number.isFinite(args.size)||args.size<48||args.size>160||!Number.isFinite(args.volume)||args.volume<0||args.volume>100||!Number.isFinite(args.screenMargin)||args.screenMargin<8||args.screenMargin>80)throw Error('Posición, tamaño, volumen o distancia al borde inválida');settings.position=args.position;settings.size=args.size;settings.volume=args.volume;settings.screenMargin=args.screenMargin;settings.followCursor=!!args.followCursor;settings.darkMode=!!args.darkMode;settings.diagnosticsEnabled=args.diagnosticsEnabled!==false;settings.appearanceVersion=2;writeSettings();positionMascot();send('mascot-settings',{followCursor:settings.followCursor});return;
  case 'set_device':settings.device=args.device;writeSettings();sendWorker({type:'device',id:settings.device});return;
  case 'set_muted':return setMuted(!!args.muted);
  case 'playback_complete':if(!speaking||replyId!==args.id)return;{const keep=conversationReplyId===args.id&&!args.error;conversationReplyId=0;if(args.error)publish('Error',`tts: ${args.error}`);await resume(keep);}return;
  case 'begin_playback':if(processing||speaking)throw Error('El asistente está ocupado');speaking=true;{const id=++replyId;try{if(!muted)sendWorker({type:'monitor',speech:'Hola, soy Monochico'});}catch(e){speaking=false;throw e;}publish('Respondiendo','tts');setTimeout(()=>{if(speaking&&replyId===id)void resume(false);},45000);return id;}
  case 'restart_session':if(processing||speaking)throw Error('Espera a que termine la instrucción actual para reiniciar la sesión');if(pi){pi.child.kill();pi=null;}settings.sessionId=`monochico-${randomUUID()}`;updateSessionContext({percent:null,tokens:null,contextWindow:null,compacting:false,compactionMessage:'Sesión nueva.',lastCompactionAt:null,tokensBefore:null,estimatedTokensAfter:null});writeSettings();diagnostic('Sesión','Se creó una nueva sesión; la anterior se conserva.');return settings.sessionId;
  case 'test_pi':if(processing)throw Error('Pi ya está procesando una instrucción');processing=true;try{sendWorker({type:'pause'});}catch{}publish('Procesando con Pi','prueba de conexión');try{const text=await promptPi('Di hola brevemente.');diagnostic('Prueba Pi',`Respuesta: ${text.slice(0,180)}`);return text;}catch(e){publish('Error',`pi: ${e.message}`);throw e;}finally{await resume(false);}
  default:throw Error(`Comando desconocido: ${command}`);
 }
});

app.whenReady().then(()=>{
  if(process.platform==='win32')app.setAppUserModelId('com.monoxico.desktop');
  // Reuse the existing app-data folder so model/device/appearance and Pi sessions survive migration.
  app.setPath('userData',path.join(app.getPath('appData'),'com.monoxico.desktop'));
  loadSettings();createMainWindow();createTray();
  // Let the renderer paint before importing Python/Whisper models or initializing audio.
  setTimeout(startWorker,600);
  screen.on('display-metrics-changed',positionMascot);
  screen.on('display-added',positionMascot);
  screen.on('display-removed',positionMascot);
  mainWindow.on('move',positionMascot);
  app.on('activate',()=>{if(mainWindow){mainWindow.show();mainWindow.focus();}else createMainWindow();});
});
app.on('before-quit',()=>{app.isQuitting=true;try{worker?.stdin.write('{"type":"stop"}\n');}catch{}worker?.kill();pi?.child.kill();});
app.on('window-all-closed',()=>{});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
const runtime = path.join(artifacts, 'runtime');
const fail = message => { console.error(`\n[Monoxico packaging] ${message}`); process.exit(1); };

function findPiExe() {
  const candidates = [
    process.env.PI_EXE_PATH,
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'pi-windows-x64', 'pi.exe'),
    'D:\\Program Files\\pi-windows-x64\\pi.exe',
  ].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  const result = spawnSync('where.exe', ['pi.exe'], { encoding: 'utf8', windowsHide: true });
  const fromPath = result.status === 0 ? result.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) : null;
  if (fromPath && fs.existsSync(fromPath)) return fromPath;
  fail('No encuentro el ejecutable independiente pi.exe. Instálalo en este equipo o define PI_EXE_PATH con su ruta.');
}

function findWhisperModel() {
  const explicit = process.env.MONOXICO_WHISPER_MODEL_DIR;
  const cache = process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface');
  const repo = path.join(cache, 'hub', 'models--Systran--faster-whisper-base');
  const candidates = [];
  if (explicit) candidates.push(explicit);
  try {
    const revision = fs.readFileSync(path.join(repo, 'refs', 'main'), 'utf8').trim();
    candidates.push(path.join(repo, 'snapshots', revision));
  } catch {}
  try {
    for (const revision of fs.readdirSync(path.join(repo, 'snapshots'))) candidates.push(path.join(repo, 'snapshots', revision));
  } catch {}
  const model = candidates.find(dir => ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'].every(file => fs.existsSync(path.join(dir, file))));
  if (!model) fail(`No encuentro el modelo Faster Whisper base en la caché (${repo}). Ejecuta Monoxico una vez en este equipo o define MONOXICO_WHISPER_MODEL_DIR.`);
  return model;
}

function run(executable, args, options = {}) {
  console.log(`> ${executable} ${args.join(' ')}`);
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) fail(`Falló el comando (código ${result.status}).`);
}

if (process.platform !== 'win32') fail('El instalador autocontenido debe compilarse desde Windows x64.');
const python = process.env.MONOXICO_PYTHON || path.join(root, '.venv', 'Scripts', 'python.exe');
if (!fs.existsSync(python)) fail(`No encuentro Python de build en ${python}. Crea .venv e instala whisper/requirements-build.txt.`);
const piExe = findPiExe();
const modelDir = findWhisperModel();

fs.rmSync(artifacts, { recursive: true, force: true });
fs.mkdirSync(runtime, { recursive: true });
fs.copyFileSync(path.join(root, 'assets', 'monoxico.ico'), path.join(runtime, 'monoxico.ico'));
fs.copyFileSync(path.join(root, 'assets', 'monoxico.png'), path.join(runtime, 'monoxico.png'));
const pyInstallerArgs = [
  '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--console',
  '--name', 'MonoxicoWhisper',
  '--distpath', path.join(artifacts, 'python-dist'),
  '--workpath', path.join(artifacts, 'pyinstaller-work'),
  '--specpath', path.join(artifacts, 'pyinstaller-spec'),
  '--collect-all', 'faster_whisper',
  '--collect-all', 'ctranslate2',
  '--collect-all', 'av',
  '--collect-all', 'sounddevice',
  '--collect-all', '_sounddevice_data',
  '--collect-all', 'numpy',
  '--collect-all', 'tokenizers',
  '--collect-all', 'huggingface_hub',
  path.join(root, 'whisper', 'worker.py'),
];
run(python, pyInstallerArgs);

const workerExe = path.join(artifacts, 'python-dist', 'MonoxicoWhisper.exe');
if (!fs.existsSync(workerExe)) fail('PyInstaller terminó sin crear MonoxicoWhisper.exe.');
fs.copyFileSync(workerExe, path.join(runtime, 'MonoxicoWhisper.exe'));
fs.cpSync(modelDir, path.join(runtime, 'whisper-model'), { recursive: true, dereference: true });
fs.cpSync(path.dirname(piExe), path.join(runtime, 'pi'), { recursive: true, dereference: true });
if (!fs.existsSync(path.join(runtime, 'pi', 'pi.exe'))) fail('No se pudo copiar la distribución completa de Pi.');
console.log('[Monoxico packaging] Python, Faster Whisper, modelo base y Pi quedaron preparados en artifacts/runtime.');

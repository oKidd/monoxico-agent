"""Persistent microphone / faster-whisper worker. JSONL commands on stdin, events on stdout.
No audio is written to disk. Only stdout JSON; diagnostics go to stderr.
"""
import collections
import difflib
import json
import os
import queue
import re
import sys
import threading
import time
import unicodedata

# Windows defaults redirected Python pipes to the active ANSI code page (e.g. cp1252).
# The Electron JSONL reader expects UTF-8; spoken Spanish and other Unicode must survive intact.
for stream in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(stream, 'reconfigure'):
        stream.reconfigure(encoding='utf-8', errors='replace')

RATE = 16000
BLOCK = 1600  # 100 ms
SILENCE_BLOCKS = 7
MIN_VOICE_BLOCKS = 3
MAX_BLOCKS = 120
CONVERSATION_SECONDS = 20


def wake_request(text):
    tokens = list(re.finditer(r'[^\W\d_]+', text, re.UNICODE))
    def norm(word):
        return ''.join(c for c in unicodedata.normalize('NFKD', word.lower()) if not unicodedata.combining(c))
    aliases = {'monochico', 'monoxico', 'monoshico', 'monochiko'}
    for i, token in enumerate(tokens):
        word = norm(token.group())
        # Whisper sometimes hears "microphone" instead of the assistant's name.
        # Accept that substitution only at the start of an utterance to limit false wakes.
        matched = word in aliases or (i == 0 and word in {'microphone', 'microfono'}) or (word.startswith('mono') and difflib.SequenceMatcher(None, word, 'monochico').ratio() >= .83)
        end = token.end()
        if not matched and word == 'mono' and i + 1 < len(tokens):
            other = norm(tokens[i + 1].group())
            matched = other in ('chico', 'xico', 'shico', 'chiko')
            if matched:
                end = tokens[i + 1].end()
        if matched:
            # Preserve the original text, including accents and punctuation after the name.
            return True, text[end:].lstrip(' ,:;.!').strip()
    return False, ''


def conversation_finished(text):
    normalized = unicodedata.normalize('NFKD', text.lower())
    words = re.findall(r'[a-z]+', ''.join(c for c in normalized if not unicodedata.combining(c)))
    return ' '.join(words) in {
        'gracias', 'muchas gracias', 'vale gracias', 'ok gracias', 'eso es todo',
        'ya esta', 'adios', 'hasta luego', 'chao', 'terminamos', 'no mas gracias',
    }


def conversation_action(text, waiting_for_name, in_conversation):
    called, instruction = wake_request(text)
    if called:
        return ('activate', instruction) if instruction else ('wake_only', '')
    if waiting_for_name:
        return 'activate', text
    if in_conversation:
        return ('end', '') if conversation_finished(text) else ('activate', text)
    return 'ignore', ''


def echo_of_assistant(heard, speaking):
    def normalize(text):
        normalized = unicodedata.normalize('NFKD', text.lower())
        words = re.findall(r'[a-z]+', ''.join(c for c in normalized if not unicodedata.combining(c)))
        joined = ' '.join(words).replace('mono chico', 'monochico').replace('mono xico', 'monochico')
        return ' '.join('monochico' if word in {'microphone', 'microfono', 'monoxico', 'monoshico'} else word for word in joined.split())
    utterance, reply = normalize(heard), normalize(speaking)
    if not utterance or not reply:
        return False
    # A human saying just the wake word must always be able to interrupt a long reply.
    if len(utterance.split()) == 1 and len(reply.split()) > 1:
        return False
    # Reject clear copies of the currently playing TTS, but don't reject a human
    # interrupting with a different instruction after saying the name.
    return (len(utterance) >= 6 and utterance in reply) or (len(utterance) >= len(reply) * .6 and difflib.SequenceMatcher(None, utterance, reply).ratio() >= .84)


def emit(kind, **data):
    print(json.dumps({'type': kind, **data}, ensure_ascii=False), flush=True)


def main():
    try:
        import numpy as np
        import sounddevice as sd
        from faster_whisper import WhisperModel
    except Exception as exc:
        emit('error', stage='dependencies', message=str(exc))
        return 2

    controls = queue.Queue()
    def read_commands():
        for line in sys.stdin:
            try:
                controls.put(json.loads(line))
            except (ValueError, TypeError):
                emit('error', stage='control', message='Comando inválido')
        controls.put({'type': 'stop'})
    threading.Thread(target=read_commands, daemon=True).start()

    try:
        model_source = os.environ.get('MONOXICO_WHISPER_MODEL', 'base')
        model = WhisperModel(model_source, device='cpu', compute_type='int8', cpu_threads=2)
    except Exception as exc:
        emit('error', stage='model', message=str(exc))
        return 2

    frames = queue.Queue(maxsize=24)
    capture_errors = queue.Queue(maxsize=4)
    enabled = threading.Event()
    enabled.set()
    device = None
    stream = None
    pre_roll = collections.deque(maxlen=4)
    audio = []
    voice = silence = 0
    awaiting_until = 0.0
    conversation_until = 0.0
    conversation_for_voice = False
    ignore_until = 0.0
    monitoring = False
    spoken_reply = ''
    last_level = 0.0
    noise_floor = .001

    def reset():
        nonlocal audio, voice, silence, conversation_for_voice
        audio = []
        voice = silence = 0
        conversation_for_voice = False
        pre_roll.clear()
        while True:
            try: frames.get_nowait()
            except queue.Empty: break

    def capture(indata, count, timing, status):
        if status:
            # PortAudio callback must not block or write to stdout.
            try: capture_errors.put_nowait(str(status))
            except queue.Full: pass
        if enabled.is_set():
            try: frames.put_nowait(indata[:, 0].copy())
            except queue.Full: pass

    def open_stream():
        nonlocal stream
        if stream:
            stream.close()
        reset()
        try:
            stream = sd.InputStream(device=device, samplerate=RATE, channels=1, dtype='float32', blocksize=BLOCK, callback=capture)
            stream.start()
            emit('ready', model='base', device=str(sd.query_devices(device, 'input')['name']), sample_rate=RATE)
            emit('state', value='Escuchando')
            return True
        except Exception as exc:
            if stream:
                try: stream.close()
                except Exception: pass
            stream = None
            emit('error', stage='microphone', message=str(exc))
            return False

    def transcribe():
        nonlocal awaiting_until, monitoring, conversation_until
        if voice < MIN_VOICE_BLOCKS or not enabled.is_set():
            return
        emit('state', value='Transcribiendo')
        start = time.monotonic()
        try:
            samples = np.concatenate(audio).astype(np.float32)
            segments, _ = model.transcribe(samples, language='es', beam_size=3, vad_filter=True,
                                           initial_prompt='MonoChico. Mono Chico. OBS.',
                                           condition_on_previous_text=False)
            text = ' '.join(s.text.strip() for s in segments).strip()
        except Exception as exc:
            emit('error', stage='transcription', message=str(exc))
            return
        emit('transcript', text=text, latency_ms=round((time.monotonic() - start) * 1000))
        if not text or not enabled.is_set() or not controls.empty():
            return
        if monitoring:
            if echo_of_assistant(text, spoken_reply):
                emit('echo_ignored')
                return
            called, instruction = wake_request(text)
            emit('wake', detected=called, instruction=instruction)
            if not called:
                return
            monitoring = False
            if not instruction:
                awaiting_until = time.monotonic() + 8
                emit('interrupt')
                emit('state', value='Esperando instrucción')
                return
            enabled.clear()
            emit('activation', text=instruction, interrupt=True)
            return
        called, _ = wake_request(text)
        action, instruction = conversation_action(text, time.monotonic() < awaiting_until, conversation_for_voice)
        emit('wake', detected=called, instruction=instruction if called else '')
        if action == 'ignore':
            return
        if action == 'end':
            conversation_until = 0
            emit('conversation', active=False, reason='despedida')
            emit('state', value='Escuchando')
            return
        if action == 'wake_only':
            conversation_until = 0
            awaiting_until = time.monotonic() + 8
            emit('state', value='Esperando instrucción')
            return
        if conversation_for_voice and not called:
            emit('conversation', active=True, reason='continuación sin nombre')
        awaiting_until = 0
        conversation_until = 0
        enabled.clear()  # No echo / overlapping instructions while Pi runs.
        emit('activation', text=instruction)

    emit('devices', items=[{'id': i, 'name': info['name']} for i, info in enumerate(sd.query_devices()) if info['max_input_channels'] > 0])
    retry_at = 0.0
    try:
        while True:
            try:
                while True:
                    emit('error', stage='capture', message=capture_errors.get_nowait())
            except queue.Empty:
                pass
            try:
                while True:
                    cmd = controls.get_nowait()
                    action = cmd.get('type')
                    if action == 'stop': return 0
                    if action == 'device':
                        device = cmd.get('id')
                        if device is not None: device = int(device)
                        if stream: stream.close(); stream = None
                        reset(); retry_at = 0
                    elif action == 'pause':
                        monitoring = False
                        conversation_until = 0
                        enabled.clear(); reset(); awaiting_until = 0
                        if stream: stream.close(); stream = None
                        emit('state', value='Silenciado' if cmd.get('muted') else 'Procesando con Pi')
                    elif action == 'monitor':
                        spoken_reply = cmd.get('speech', '')
                        conversation_until = 0
                        monitoring = True
                        reset(); enabled.set()
                        if stream is None: retry_at = 0
                    elif action == 'resume':
                        monitoring = False
                        spoken_reply = ''
                        reset(); enabled.set()
                        duration = cmd.get('conversationSeconds', 0)
                        conversation_until = time.monotonic() + min(max(float(duration), 0), 60) if duration else 0
                        ignore_until = time.monotonic() + .25
                        if conversation_until: emit('conversation', active=True, reason='respuesta terminada')
                        if stream is None: retry_at = 0
                        else: emit('state', value='Esperando instrucción' if time.monotonic() < awaiting_until or conversation_until else 'Escuchando')
            except queue.Empty:
                pass
            if stream is None and enabled.is_set() and time.monotonic() >= retry_at:
                if not open_stream(): retry_at = time.monotonic() + 5
            try: block = frames.get(timeout=.15)
            except queue.Empty:
                if awaiting_until and time.monotonic() >= awaiting_until:
                    awaiting_until = 0
                    emit('state', value='Escuchando')
                if conversation_until and time.monotonic() >= conversation_until and not voice:
                    conversation_until = 0
                    emit('conversation', active=False, reason='tiempo de espera agotado')
                    emit('state', value='Escuchando')
                continue
            if not enabled.is_set() or time.monotonic() < ignore_until: continue
            rms = float(np.sqrt(np.mean(np.square(block))))
            if awaiting_until and time.monotonic() >= awaiting_until:
                awaiting_until = 0
                if not voice and not conversation_until: emit('state', value='Escuchando')
            if conversation_until and time.monotonic() >= conversation_until and not voice:
                conversation_until = 0
                emit('conversation', active=False, reason='tiempo de espera agotado')
                emit('state', value='Escuchando')
            threshold = max(.003, noise_floor * 3)
            if not voice and rms < threshold:
                noise_floor = .98 * noise_floor + .02 * rms
            if time.monotonic() - last_level >= 1:
                emit('level', rms=round(rms, 4))
                last_level = time.monotonic()
            if not voice:
                pre_roll.append(block)
                if rms < threshold: continue
                audio = list(pre_roll)
                conversation_for_voice = time.monotonic() < conversation_until
                voice = 1
                emit('state', value='Detectando voz')
                emit('vad', active=True)
            elif rms >= threshold:
                voice += 1
                silence = 0
                audio.append(block)
            else:
                silence += 1
                audio.append(block)
            if silence >= (4 if monitoring else SILENCE_BLOCKS) or len(audio) >= (50 if monitoring else MAX_BLOCKS):
                emit('vad', active=False)
                transcribe()
                reset()
                if enabled.is_set(): emit('state', value='Esperando instrucción' if time.monotonic() < awaiting_until or time.monotonic() < conversation_until else 'Escuchando')
    finally:
        if stream: stream.close()


if __name__ == '__main__':
    try: raise SystemExit(main())
    except KeyboardInterrupt: pass
    except Exception as exc:
        emit('error', stage='worker', message=str(exc))
        raise

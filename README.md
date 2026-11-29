# Monoxico

Asistente de escritorio para Windows con Electron y React. Mantiene reconocimiento local con Faster Whisper, activación por voz, Pi RPC persistente, modelos Groq configurables y respuestas habladas por la API TTS.

## Desarrollo

Requisitos: Node.js 22+, Python 3.10–3.12 con dependencias de `whisper/requirements.txt`, Pi CLI en `PATH` y micrófono. La primera ejecución puede descargar el modelo Faster Whisper `base`.

```sh
npm install
python -m venv .venv
.venv/Scripts/python -m pip install -r whisper/requirements.txt
npm run electron:dev
```

Electron muestra la ventana de React primero y comienza a iniciar el worker de voz 600 ms después; la carga de Whisper se realiza en segundo plano. El renderer se comunica con el proceso principal mediante IPC seguro (preload, context isolation y sin Node integrado en la interfaz), sin servidor HTTP local para componentes internos.

Di «MonoChico, ¿cómo estás?» o «Mono Chico, abre OBS». Si dices solo el nombre, tienes 8 segundos para dar una instrucción. Después de una respuesta, puedes continuar sin repetir el nombre durante 20 segundos; una despedida corta o el tiempo agotado cierra la conversación. Durante la reproducción, el micrófono escucha el nombre para permitir interrumpir la voz y aplica un filtro heurístico contra el eco. Usa auriculares si el eco causa activaciones.

La API key se cifra con el almacenamiento seguro de Windows (Electron `safeStorage`); los ajustes —incluidos el volumen y el micrófono seleccionado— y la sesión de Pi se guardan en el directorio de datos de la aplicación. Pi reutiliza siempre el mismo ID de sesión persistente, por lo que continúa el historial después de cerrar la app o reiniciar el PC. En **General → Reiniciar sesión** puedes empezar un historial nuevo; el anterior se conserva en disco. La vista General muestra el uso de contexto que informa Pi y avisa mientras Pi está comprimiendo el historial; el porcentaje se actualiza al terminar cada respuesta. Pi ejecuta sus herramientas habituales: úsalo solo con instrucciones de confianza.

## Personaje y bandeja

El personaje aparece en una ventana transparente, siempre visible y que deja pasar los clics, solo al reconocer su nombre o mientras procesa y responde a una instrucción; no aparece por la escucha pasiva ni por conversaciones ajenas. En **Apariencia** puedes ajustar esquina, tamaño, seguimiento global del cursor, distancia de la mascota al borde de pantalla y modo oscuro (solo para la interfaz; no altera la skin de la mascota). Los ojos siguen el puntero; la mascota, más pequeña por defecto, aparece mientras le hablas o responde y se oculta en reposo. En **General** puedes ocultar o volver a mostrar **Diagnóstico** en el menú lateral. El temblor se sincroniza con la voz. Cerrar la ventana principal la oculta en la bandeja; desde la bandeja puedes volver a abrirla, silenciar el micrófono o salir.

## Diagnóstico y pruebas

La vista **Diagnóstico** muestra estado, nivel del micrófono, transcripciones y errores recientes. Los logs del proceso Electron aparecen en la terminal:

```sh
npm run build
node --check electron/main.cjs
python -m unittest discover -s whisper -p 'test_*.py' -v
```

## Crear el instalador autocontenido de Windows

El instalador x64 incluye Electron, el worker de voz con Python/Faster Whisper, el modelo `base` y el ejecutable independiente de Pi. En el equipo de compilación se requiere Windows x64, Node.js 22+, el entorno `.venv` preparado con `whisper/requirements-build.txt`, el modelo Faster Whisper `base` ya descargado y `pi.exe` disponible en PATH (o indicar `PI_EXE_PATH`). La primera ejecución de desarrollo descarga el modelo; el ejecutable de Pi se obtiene de la distribución standalone de Pi.

```sh
.venv/Scripts/python -m pip install -r whisper/requirements-build.txt
npm install
npm run dist:win
```

El instalador NSIS queda en `release/Monoxico-Setup-<versión>-x64.exe`; el artefacto contiene las dependencias y el modelo para que el equipo destino no requiera Node, Python, Pi ni descargas del modelo. El tamaño es grande porque lleva los runtimes y el modelo integrados. Para conversar, cada usuario aún necesita conexión a internet y su propia API key de Groq.

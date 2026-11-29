import os
from pathlib import Path
import subprocess
import sys
import unittest
from worker import conversation_action, conversation_finished, echo_of_assistant, wake_request


class WakeTests(unittest.TestCase):
    def test_combined_name_and_instruction(self):
        for text, expected in [
            ('MonoChico, ¿cómo estás?', '¿cómo estás?'),
            ('Mono Chico, abre OBS', 'abre OBS'),
            ('Monochico: abre OBS', 'abre OBS'),
            ('mono xico abre OBS', 'abre OBS'),
            ('Monoshico, ¡hola!', '¡hola!'),
            ('Microphone, abre OBS', 'abre OBS'),
            ('micrófono, qué hora es', 'qué hora es'),
        ]:
            with self.subTest(text=text):
                self.assertEqual(wake_request(text), (True, expected))

    def test_jsonl_uses_utf8_even_with_windows_ansi_pipes(self):
        env = {**os.environ, 'PYTHONIOENCODING': 'cp1252'}
        result = subprocess.run(
            [sys.executable, '-c', "from worker import emit; emit('wake', instruction='¿cómo estás? 🌟')"],
            cwd=Path(__file__).parent, env=env, capture_output=True, check=True,
        )
        self.assertIn('¿cómo estás? 🌟', result.stdout.decode('utf-8'))

    def test_name_only_and_unrelated_conversation(self):
        self.assertEqual(wake_request('MonoChico'), (True, ''))
        self.assertEqual(wake_request('Monó chico'), (True, ''))
        self.assertEqual(wake_request('Voy a abrir OBS ahora'), (False, ''))
        self.assertEqual(wake_request('El microphone está conectado'), (False, ''))

    def test_conversation_continuation_and_end(self):
        self.assertEqual(conversation_action('¿Y mañana?', False, True), ('activate', '¿Y mañana?'))
        self.assertEqual(conversation_action('¿Y mañana?', False, False), ('ignore', ''))
        self.assertEqual(conversation_action('MonoChico, abre OBS', False, False), ('activate', 'abre OBS'))
        self.assertEqual(conversation_action('MonoChico', False, False), ('wake_only', ''))
        self.assertEqual(conversation_action('abre OBS', True, False), ('activate', 'abre OBS'))
        for goodbye in ('Gracias', 'Eso es todo.', 'Vale, gracias', 'Adiós'):
            self.assertTrue(conversation_finished(goodbye), goodbye)
            self.assertEqual(conversation_action(goodbye, False, True), ('end', ''))
        self.assertFalse(conversation_finished('Gracias, ahora abre OBS'))
        self.assertEqual(conversation_action('Gracias, ahora abre OBS', False, True), ('activate', 'Gracias, ahora abre OBS'))

    def test_echo_filter_does_not_block_new_instruction(self):
        self.assertTrue(echo_of_assistant('Hola, soy microphone', 'Hola, soy MonoChico'))
        self.assertFalse(echo_of_assistant('Mono Chico', 'Monochico responde a tu pregunta'))
        self.assertFalse(echo_of_assistant('microphone', 'Monochico responde a tu pregunta'))
        self.assertFalse(echo_of_assistant('MonoChico, detente', 'Hola, ahora te explicaré el tiempo'))


if __name__ == '__main__':
    unittest.main()

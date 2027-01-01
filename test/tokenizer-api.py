"""Tokenizer initialization contracts; no model, numpy or native build needed."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

source = Path(__file__).resolve().parents[1] / 'dsh-go-memo' / 'py' / 'embed_service.py'
spec = importlib.util.spec_from_file_location('memo_embed', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Settings:
    def __init__(self, **kwargs):
        self.values = kwargs


class TokenizerApiTest(unittest.TestCase):
    def load(self, tokenizer, **extra):
        ort = SimpleNamespace(
            SessionOptions=SimpleNamespace,
            InferenceSession=lambda *a, **kw: SimpleNamespace(get_outputs=lambda: [SimpleNamespace(shape=[1, 512])]),
        )
        modules = {
            'numpy': SimpleNamespace(),
            'onnxruntime': ort,
            'tokenizers': SimpleNamespace(Tokenizer=SimpleNamespace(from_file=lambda _: tokenizer), **extra),
        }
        with patch.dict('sys.modules', modules):
            return module.Embedder('/unused-test-model')

    def test_legacy_configuration(self):
        class Legacy:
            def enable_truncation(self, **kw):
                self.truncation = kw

            def enable_padding(self, **kw):
                self.padding = kw

        tok = Legacy()
        emb = self.load(tok)
        self.assertTrue(emb.ok, emb.error)
        self.assertIs(emb.tok, tok)
        self.assertEqual(tok.truncation['max_length'], 512)
        self.assertEqual(tok.padding['pad_id'], 0)

    def test_v1_compiles_after_configuration(self):
        runtime = object()

        class Builder:
            def compile(self):
                assert self.truncation.values['max_length'] == 512
                assert self.padding.values['pad_token'] == '[PAD]'
                return runtime

        emb = self.load(Builder(), Padding=Settings, Truncation=Settings)
        self.assertTrue(emb.ok, emb.error)
        self.assertIs(emb.tok, runtime)

    def test_configuration_error_never_reports_ready(self):
        class Broken:
            def compile(self):
                raise RuntimeError('bad tokenizer configuration')

        emb = self.load(Broken(), Padding=Settings, Truncation=Settings)
        self.assertFalse(emb.ok)
        self.assertIn('bad tokenizer configuration', emb.error)


if __name__ == '__main__':
    unittest.main()

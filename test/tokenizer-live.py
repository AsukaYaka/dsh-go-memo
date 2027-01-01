"""CI only: exercise single-item tokenizer API fallback with a real ONNX model."""
import importlib.util
from pathlib import Path
import sys

source = Path(__file__).resolve().parents[1] / 'dsh-go-memo' / 'py' / 'embed_service.py'
spec = importlib.util.spec_from_file_location('memo_embed', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
embedder = module.Embedder(sys.argv[1])
assert embedder.ok, embedder.error
tokenizer = embedder.tok


class SingleTokenizer:
    def encode(self, text):
        return tokenizer.encode(text)


embedder.tok = SingleTokenizer()
vectors = embedder.embed(['用户喜欢猫', '在一个长度不同的句子中验证批量编码和补齐能够正常工作'], 'doc')
assert len(vectors) == 2
for vector in vectors:
    assert len(vector) == 512
    assert abs(sum(value * value for value in vector) ** 0.5 - 1) < 0.001
print('真实 ONNX 验证通过：单条分词接口回退、不同长度文本补齐、512 维归一化输出')

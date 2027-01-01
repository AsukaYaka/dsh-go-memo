// Deliberately excluded from npm test: it requires an installed local model.
// Actions runs this after a clean ARM64 install with a broken global pip mirror.
import assert from 'node:assert/strict'
import { modelInstallStatus } from '../dsh-go-memo/lib/model-install.mjs'
import { embedTexts, shutdown } from '../dsh-go-memo/lib/embed.mjs'
import { runPython } from '../dsh-go-memo/lib/model-install.mjs'
import { modelDirectory } from '../dsh-go-memo/lib/model-files.mjs'
import { fileURLToPath } from 'node:url'

try {
  const status = modelInstallStatus()
  assert.equal(status.state, 'ready', status.message)
  assert.equal(status.arch, 'aarch64')
  const vectors = await embedTexts(['这是一条安装验证记忆', '猫'], 'doc')
  assert.equal(vectors.length, 2)
  assert.equal(vectors?.[0]?.length, 512)
  const norm = Math.sqrt(vectors[0].reduce((sum, value) => sum + value * value, 0))
  assert.ok(Math.abs(norm - 1) < 0.001)
  console.log('ARM64 安装与 Node → Python → ONNX 推理验证通过，512 维归一化向量')
  console.log(await runPython([fileURLToPath(new URL('./tokenizer-live.py', import.meta.url)), modelDirectory()]))
} finally {
  await shutdown()
}

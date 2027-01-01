// The model is architecture independent; Python wheels are selected on the device.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const MODEL_REVISION = '75c43b069aac4d136ba6bc1122f995fedcfd2781'
export const MODEL_FILES = [
  {
    remote: 'onnx/model_quantized.onnx',
    name: 'model_q8.onnx',
    bytes: 24010842,
    sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
  },
  {
    remote: 'tokenizer.json',
    name: 'tokenizer.json',
    bytes: 439125,
    sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
  },
  {
    remote: 'config.json',
    name: 'config.json',
    bytes: 716,
    sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f',
  },
]
export const MODEL_MIRRORS = ['https://hf-mirror.com', 'https://huggingface.co']

export function modelDirectory(env = process.env) {
  return (
    env.DSH_MEMO_MODEL_DIR ||
    path.join(env.DSH_HOME || path.join(env.HOME || '/root', '.dsh'), 'memo', 'models', 'bge-small-zh')
  )
}

export async function validModelFile(file, spec) {
  try {
    if ((await fs.promises.stat(file)).size !== spec.bytes) return false
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    return hash.digest('hex') === spec.sha256
  } catch {
    return false
  }
}

export async function downloadModel({
  env = process.env,
  force = false,
  signal,
  onProgress = () => {},
  mirrors = MODEL_MIRRORS,
  files = MODEL_FILES,
  fetcher = fetch,
  timeoutMs = 120_000,
} = {}) {
  const dir = modelDirectory(env)
  await fs.promises.mkdir(dir, { recursive: true })
  const total = files.reduce((n, f) => n + f.bytes, 0)
  let complete = 0
  for (const spec of files) {
    signal?.throwIfAborted()
    const target = path.join(dir, spec.name)
    if (!force && (await validModelFile(target, spec))) {
      complete += spec.bytes
      onProgress({ file: spec.name, received: complete, total, cached: true })
      continue
    }
    let failure
    for (const base of mirrors) {
      signal?.throwIfAborted()
      const tmp = target + '.part.' + randomUUID()
      const attempt = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)])
      try {
        const response = await fetcher(
          base + '/Xenova/bge-small-zh-v1.5/resolve/' + MODEL_REVISION + '/' + spec.remote,
          { signal: attempt, redirect: 'follow' },
        )
        if (!response.ok || !response.body) throw new Error('HTTP ' + response.status)
        const hash = createHash('sha256')
        let received = 0
        const meter = new Transform({
          transform(chunk, encoding, done) {
            try {
              received += chunk.length
              if (received > spec.bytes) return done(new Error('文件大小超过预期'))
              hash.update(chunk)
              onProgress({ file: spec.name, received: complete + received, total })
              done(null, chunk)
            } catch (error) {
              done(error)
            }
          },
        })
        await pipeline(
          Readable.fromWeb(response.body),
          meter,
          fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
          { signal: attempt },
        )
        if (received !== spec.bytes || hash.digest('hex') !== spec.sha256)
          throw new Error('文件校验失败，请重试')
        await fs.promises.rename(tmp, target)
        complete += spec.bytes
        onProgress({ file: spec.name, received: complete, total })
        failure = null
        break
      } catch (error) {
        failure = error
        signal?.throwIfAborted()
        onProgress({
          file: spec.name,
          received: complete,
          total,
          retry: true,
          message: '当前下载源失败，正在切换',
        })
      } finally {
        await fs.promises.rm(tmp, { force: true })
      }
    }
    if (failure) throw new Error(spec.name + ' 下载失败：' + failure.message)
  }
  return { dir, bytes: total, revision: MODEL_REVISION }
}

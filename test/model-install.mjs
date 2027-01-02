import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { downloadModel, validModelFile } from '../dsh-go-memo/lib/model-files.mjs'
import {
  installModel,
  modelInstallStatus,
  pythonEnvironment,
  startModelInstall,
} from '../dsh-go-memo/lib/model-install.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-model-'))
const env = { DSH_HOME: tmp, DSH_MEMO_MODEL_DIR: path.join(tmp, '含空格 model $(literal)') }
const data = Buffer.from('model test bytes\n')
const spec = {
  name: 'model_q8.onnx',
  remote: 'onnx/test.onnx',
  bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
}
const target = path.join(env.DSH_MEMO_MODEL_DIR, spec.name)
const common = { env, files: [spec], mirrors: ['https://broken.example', 'https://working.example'] }
let count = 0
async function check(label, run) {
  await run()
  count += 1
  console.log('  ✓ ' + label)
}
try {
  await check('下载源失败后切换，流式校验后原子落盘', async () => {
    const urls = [],
      progress = []
    await downloadModel({
      ...common,
      fetcher: async (url) => {
        urls.push(url)
        return url.includes('broken') ? new Response('error', { status: 503 }) : new Response(data)
      },
      onProgress: (p) => progress.push(p),
    })
    assert.equal(urls.length, 2)
    assert.ok(urls[0].includes('/resolve/75c43b0'))
    assert.equal(await validModelFile(target, spec), true)
    assert.equal(progress.at(-1).received, data.length)
  })
  await check('已校验文件直接复用，不发网络请求', async () => {
    await downloadModel({
      ...common,
      fetcher: () => {
        throw new Error('不应联网')
      },
    })
  })
  await check('镜像返回 HTML / 截断 / 错误内容时保留原文件', async () => {
    await assert.rejects(
      downloadModel({
        ...common,
        force: true,
        fetcher: async () => new Response(Buffer.alloc(data.length, 1)),
      }),
      /校验失败/,
    )
    assert.deepEqual(fs.readFileSync(target), data)
    assert.ok(!fs.readdirSync(env.DSH_MEMO_MODEL_DIR).some((n) => n.includes('.part.')))
  })
  await check('流中断后切换下载源，不留下半文件', async () => {
    let calls = 0
    await downloadModel({
      ...common,
      force: true,
      fetcher: async () => {
        calls += 1
        if (calls === 2) return new Response(data)
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(data.subarray(0, 4))
              c.error(new Error('socket closed'))
            },
          }),
        )
      },
    })
    assert.equal(calls, 2)
    assert.equal(await validModelFile(target, spec), true)
  })
  await check('取消立即停止，不继续尝试其他下载源', async () => {
    const abort = new AbortController()
    let calls = 0
    await assert.rejects(
      downloadModel({
        ...common,
        force: true,
        signal: abort.signal,
        fetcher: async () => {
          calls += 1
          abort.abort()
          throw abort.signal.reason
        },
      }),
      { name: 'AbortError' },
    )
    assert.equal(calls, 1)
    assert.deepEqual(fs.readFileSync(target), data)
  })
  await check('下载超时后切换源，结束后清理临时文件', async () => {
    let calls = 0
    const keepAlive = setInterval(() => {}, 1000)
    try {
      await downloadModel({
        ...common,
        force: true,
        timeoutMs: 20,
        fetcher: async (_, { signal }) => {
          calls += 1
          if (calls === 2) return new Response(data)
          await new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          )
        },
      })
    } finally {
      clearInterval(keepAlive)
    }
    assert.equal(calls, 2)
    assert.equal(fs.readdirSync(env.DSH_MEMO_MODEL_DIR).length, 1)
  })
  await check('arm64 按本机 Python ABI 装预编译包，忽略全局镜像并验证推理', async () => {
    const calls = [],
      reports = []
    let imports = 0,
      verified = false
    const run = async (args, options) => {
      calls.push({ args, options })
      if (args[0] === '-c' && args[1].includes('platform.machine'))
        return JSON.stringify({ arch: 'aarch64', python: '3.12.15', bits: 64 })
      if (args[0] === '-c' && ++imports === 1) throw new Error('No module named onnxruntime')
      if (args[0] === '-m' && args.includes('https://pypi.org/simple'))
        throw new Error('temporary index failure')
      return ''
    }
    const result = await installModel({
      env,
      run,
      report: (s) => reports.push(s),
      download: async ({ onProgress }) => {
        onProgress({ file: 'model', received: 1, total: 1 })
      },
      verify: async () => {
        verified = true
      },
    })
    assert.ok(verified)
    assert.equal(result.arch, 'aarch64')
    assert.equal(result.percent, 100)
    const pip = calls.filter((c) => c.args[0] === '-m')
    assert.equal(pip.length, 2)
    for (const { args } of pip) {
      assert.ok(args.includes('--isolated'))
      assert.ok(args.includes('--only-binary=:all:'))
      assert.ok(args.includes('--target'))
      assert.ok(!args.some((x) => x.includes('x86_64')))
      assert.ok(!args.includes('--break-system-packages'))
    }
    assert.equal(reports.at(-1).phase, 'verify')
    assert.ok(pythonEnvironment(env).PYTHONPATH.startsWith(path.join(tmp, 'memo', 'runtime', 'python')))
  })
  await check('已有运行时跳过 pip；推理失败不会报告成功', async () => {
    const run = async (args) => {
      assert.ok(!args.includes('pip'))
      return args[1]?.includes('platform.machine') ? '{"arch":"aarch64","python":"3.12.15","bits":64}' : ''
    }
    await assert.rejects(
      installModel({
        env,
        run,
        download: async () => {},
        verify: async () => {
          throw new Error('推理失败')
        },
      }),
      /推理失败/,
    )
  })
  await check('旧版 PID 文件与已退出的任务不会误报已就绪', async () => {
    const dir = path.join(tmp, 'memo')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'model-install.json'), '{"pid":123,"startedAt":1}')
    assert.equal(modelInstallStatus(env).state, 'idle')
    fs.writeFileSync(path.join(dir, 'model-install.json'), '{"state":"running","pid":2147483647}')
    assert.equal(modelInstallStatus(env).state, 'failed')
  })
  await check('后台任务互斥，解释器不存在时落盘失败而非卡在安装中', async () => {
    // Delay ESM initialization so an eager IPC command arrives before the
    // worker can install its listener, as happens on Node 22.13.
    const preload = path.join(tmp, 'slow-worker.mjs')
    fs.writeFileSync(preload, 'await new Promise((resolve) => setTimeout(resolve, 100))\n')
    const broken = {
      ...env, DSH_MEMO_PYTHON: path.join(tmp, 'missing python $(literal)'),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(preload).href].filter(Boolean).join(' '),
    }
    assert.equal(startModelInstall(broken).started, true)
    assert.equal(startModelInstall(broken).started, false)
    const until = Date.now() + 10_000
    let status
    do {
      await new Promise((resolve) => setTimeout(resolve, 30))
      status = modelInstallStatus(broken)
    } while (status.state === 'running' && Date.now() < until)
    assert.equal(status.state, 'failed')
    assert.ok(status.message.includes('ENOENT'), JSON.stringify({
      status,
      published: JSON.parse(fs.readFileSync(path.join(tmp, 'memo', 'model-install.json'), 'utf8')),
      log: fs.readFileSync(path.join(tmp, 'memo', 'model-install.log'), 'utf8'),
    }))
    assert.ok(!fs.existsSync(path.join(tmp, 'memo', 'model-start.lock')))
  })
  console.log('\n' + count + ' 项模型安装回归通过')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

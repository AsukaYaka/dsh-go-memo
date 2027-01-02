import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { downloadModel, modelDirectory, MODEL_FILES } from './model-files.mjs'
import { withFileLock } from './integrity.mjs'

const root = (env) => path.join(env.DSH_HOME || path.join(env.HOME || '/root', '.dsh'), 'memo')
export const pythonCommand = (env = process.env) =>
  env.DSH_MEMO_PYTHON || process.env.DSH_MEMO_PYTHON || 'python3'
export function pythonEnvironment(env = process.env) {
  const all = { ...process.env, ...env }
  return {
    ...all,
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: [path.join(root(all), 'runtime', 'python'), all.PYTHONPATH]
      .filter(Boolean)
      .join(path.delimiter),
  }
}
const paths = (env) => ({
  status: path.join(root(env), 'model-install.json'),
  lock: path.join(root(env), 'model-start.lock'),
  log: path.join(root(env), 'model-install.log'),
})
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}
function verificationKey(env) {
  const files = [
    ...MODEL_FILES.map((f) => path.join(modelDirectory(env), f.name)),
    path.join(root(env), 'runtime', 'python', 'onnxruntime', '__init__.py'),
  ]
  return JSON.stringify([
    pythonCommand(env),
    ...files.map((file) => {
      try {
        const s = fs.statSync(file, { bigint: true })
        return [file, String(s.size), String(s.mtimeNs)]
      } catch {
        return [file, 'missing']
      }
    }),
  ])
}
export function modelInstallStatus(env = process.env) {
  try {
    const status = JSON.parse(fs.readFileSync(paths(env).status, 'utf8'))
    if (status.state === 'running' && !alive(status.pid))
      return { ...status, state: 'failed', message: '安装已中断，可以重试' }
    if (status.state === 'ready' && status.verificationKey !== verificationKey(env))
      return { ...status, state: 'idle', message: '模型或运行环境已变化，请重新验证' }
    // Older releases only wrote a PID, which is not evidence that inference works.
    return status.state ? status : { state: 'idle', message: '可安装或重新检测本地模型' }
  } catch {
    return { state: 'idle', message: '尚未安装验证' }
  }
}
function writeStatus(env, status) {
  const file = paths(env).status
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ ...status, updatedAt: Date.now() }) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function startModelInstall(env = process.env) {
  const p = paths(env)
  fs.mkdirSync(root(env), { recursive: true })
  return withFileLock(
    p.lock,
    () => {
      if (modelInstallStatus(env).state === 'running') return { started: false }
      const fd = fs.openSync(p.log, 'w', 0o600)
      try {
        const child = spawn(
          process.execPath,
          [fileURLToPath(new URL('../scripts/install-model.mjs', import.meta.url))],
          {
            env: { ...process.env, ...env },
            detached: true,
            stdio: ['ignore', fd, fd, 'ipc'],
          },
        )
        const state = {
          state: 'running',
          phase: 'prepare',
          message: '正在检查 Python 环境',
          pid: child.pid,
          startedAt: Date.now(),
          percent: 0,
        }
        const failed = (message) => writeStatus(env, { ...state, state: 'failed', message })
        child.once('error', (e) => failed('无法启动安装：' + e.message))
        child.once('exit', () => {
          const current = modelInstallStatus(env)
          if (current.pid === child.pid && !['ready', 'failed'].includes(current.state))
            failed('安装已中断，可以重试')
        })
        writeStatus(env, state)
        // Publish the PID first and wait until the worker has installed its
        // listener. An early send/disconnect can lose the command during ESM
        // initialization, leaving a worker that exits without doing any work.
        child.once('message', (message) => {
          if (message !== 'ready') return
          child.send('install', (error) => {
            if (error) failed('无法启动安装，请重试')
            if (child.connected) child.disconnect()
          })
        })
        child.unref()
        return { started: true }
      } finally {
        fs.closeSync(fd)
      }
    },
    { timeoutMs: 500 },
  )
}

// No shell interpolation, bounded output, and every subprocess has a deadline.
export function runPython(args, { env = process.env, timeoutMs = 60_000, input = '', signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonCommand(env), args, {
      env: pythonEnvironment(env),
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
    })
    let stdout = '',
      stderr = '',
      expired = false
    const timer = setTimeout(() => {
      expired = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (s) => {
      stdout = (stdout + s).slice(-16000)
    })
    child.stderr.on('data', (s) => {
      stderr = (stderr + s).slice(-16000)
    })
    child.stdin.on('error', () => {})
    child.once('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && !expired) resolve(stdout)
      else
        reject(
          new Error(
            expired
              ? 'Python 操作超时，请检查网络后重试'
              : (stderr || stdout || 'Python 退出码 ' + code).trim().slice(-1500),
          ),
        )
    })
    child.stdin.end(input)
  })
}

export async function verifyModel(env = process.env, signal) {
  const output = await runPython(
    [fileURLToPath(new URL('../py/embed_service.py', import.meta.url)), modelDirectory(env)],
    {
      env,
      signal,
      input: JSON.stringify({ id: 1, op: 'embed', kind: 'query', texts: ['语义检索安装自检'] }) + '\n',
    },
  )
  const messages = output
    .trim()
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
  const ready = messages.find((m) => m.ready && m.ok)
  const result = messages.find((m) => m.id === 1 && m.ok)
  const vector = result?.vectors?.[0]
  if (
    ready?.dim !== 512 ||
    !Array.isArray(vector) ||
    vector.length !== 512 ||
    !vector.every(Number.isFinite) ||
    !vector.some((v) => v !== 0)
  )
    throw new Error(messages.find((m) => m.error)?.error || '模型推理验证失败')
  return { dim: vector.length }
}

export async function installModel({
  env = process.env,
  signal,
  report = () => {},
  run = runPython,
  download = downloadModel,
  verify = verifyModel,
} = {}) {
  report({ phase: 'prepare', message: '检查 Python 与设备架构', percent: 0 })
  const probe = JSON.parse(
    await run(
      [
        '-c',
        'import platform,sys,json; print(json.dumps({"arch":platform.machine(),"python":platform.python_version(),"bits":64 if sys.maxsize>2**32 else 32}))',
      ],
      { env, signal },
    ),
  )
  if (probe.bits !== 64) throw new Error('本地语义模型需要 64 位 Python，请使用 DSH Go 的 arm64 运行环境')
  report({
    phase: 'dependencies',
    message: '检查推理运行时 · ' + probe.arch + ' · Python ' + probe.python,
    percent: 5,
    ...probe,
  })
  try {
    await run(['-c', 'import onnxruntime,tokenizers,numpy'], { env, signal })
  } catch {
    let failure
    for (const index of ['https://pypi.org/simple', 'https://pypi.tuna.tsinghua.edu.cn/simple']) {
      signal?.throwIfAborted()
      try {
        // Ignore device-wide pip mirrors. Wheels follow this interpreter's ABI / ARM64 tags.
        await run(
          [
            '-m',
            'pip',
            '--isolated',
            'install',
            '--disable-pip-version-check',
            '--no-input',
            '--only-binary=:all:',
            '--upgrade',
            '--target',
            path.join(root(env), 'runtime', 'python'),
            '--index-url',
            index,
            '--timeout',
            '30',
            '--retries',
            '2',
            'onnxruntime',
            'tokenizers',
            'numpy',
          ],
          { env, signal, timeoutMs: 480_000 },
        )
        await run(['-c', 'import onnxruntime,tokenizers,numpy'], { env, signal })
        failure = null
        break
      } catch (error) {
        failure = error
      }
    }
    if (failure)
      throw new Error('推理运行时安装失败。请确认使用 64 位 Linux Python，且 PyPI 可访问。' + failure.message)
  }
  let lastPercent = -1
  await download({
    env,
    signal,
    onProgress: (p) => {
      const percent = 15 + Math.floor((75 * p.received) / p.total)
      if (percent !== lastPercent || p.retry) {
        lastPercent = percent
        report({
          phase: 'download',
          message: p.message || '下载并校验 ' + p.file,
          percent,
          received: p.received,
          total: p.total,
        })
      }
    },
  })
  report({ phase: 'verify', message: '正在执行本地推理自检', percent: 95 })
  await verify(env, signal)
  return { ...probe, phase: 'ready', message: '本地语义检索已通过推理验证', percent: 100 }
}

export async function runInstallWorker(env = process.env) {
  fs.mkdirSync(root(env), { recursive: true })
  let state = { state: 'running', pid: process.pid, startedAt: Date.now() }
  const claimed = withFileLock(paths(env).lock, () => {
    const current = modelInstallStatus(env)
    if (current.state === 'running' && current.pid !== process.pid) return false
    writeStatus(env, state)
    return true
  })
  if (!claimed) {
    console.log('已有安装任务正在运行')
    return
  }
  const report = (next) => {
    state = { ...state, ...next }
    writeStatus(env, state)
    console.log(state.message)
  }
  try {
    const result = await installModel({ env, report })
    report({ ...result, state: 'ready', verificationKey: verificationKey(env) })
  } catch (error) {
    report({ state: 'failed', message: String(error.message).slice(0, 2000) })
    process.exitCode = 1
  }
}

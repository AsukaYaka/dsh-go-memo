import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { downloadModel } from '../lib/model-files.mjs'

export async function fetchModelMain() {
  try {
    let last = -1
    const result = await downloadModel({
      force: process.argv.includes('--force'),
      onProgress: (p) => {
        const percent = Math.floor((p.received / p.total) * 100)
        if (percent !== last || p.retry) {
          console.log(percent + '% · ' + (p.message || p.file))
          last = percent
        }
      },
    })
    console.log('模型已下载并通过 SHA-256 校验：' + result.dir)
    console.log(
      '安装 Python 运行时并验证推理：node ' +
        path.join(path.dirname(new URL(import.meta.url).pathname), 'install-model.mjs'),
    )
  } catch (e) {
    console.error('下载失败：' + e.message)
    process.exitCode = 1
  }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await fetchModelMain()

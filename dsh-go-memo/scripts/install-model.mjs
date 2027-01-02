import { runInstallWorker } from '../lib/model-install.mjs'
if (process.send) {
  process.once('message', async (message) => {
    if (message === 'install') await runInstallWorker()
  })
  process.send('ready')
} else {
  await runInstallWorker()
}

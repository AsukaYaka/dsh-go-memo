import { runInstallWorker } from '../lib/model-install.mjs'
if (process.send) {
  process.once('message', async (message) => {
    if (message === 'install') await runInstallWorker()
  })
} else {
  await runInstallWorker()
}

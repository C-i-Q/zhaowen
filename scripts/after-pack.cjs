const { rm } = require('node:fs/promises')
const { join } = require('node:path')

// A local electronDist includes Electron's development launcher. Only the
// bundled app belongs in the Windows distribution.
module.exports = async ({ appOutDir }) => {
  await rm(join(appOutDir, 'resources', 'default_app.asar'), { force: true })
}

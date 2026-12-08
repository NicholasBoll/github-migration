const request = require('request-promise')
const crypto = require('crypto')
const fs = require('fs-extra')

const { sleep, webHost } = require('./utils')
const config = require('./config')

const settings = config.imageRepo
const org = settings.org || config.target.org
const api = `${config.target.baseUrl}/${org}/${settings.repo}`
const statePath = `./${config.source.repo}/state.json`

const headers = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'node.js'
}
const token = settings.token || config.target.token
if (token) {
  headers['Authorization'] = `token ${token}`
}

const extensions = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
}

const getExtension = (contentType = '', oldUrl = '') => {
  const fromType = extensions[contentType.split(';')[0].trim().toLowerCase()]
  if (fromType) {
    return fromType
  }
  const fromUrl = oldUrl.split(/[?#]/)[0].match(/\.([a-zA-Z0-9]{2,5})$/)
  return fromUrl ? fromUrl[1].toLowerCase() : 'png'
}

const call = (method, path, body) => request({
  method,
  headers,
  url: `${api}${path}`,
  body,
  json: true,
}).catch(err => {
  // name the failing call and github's message in the log
  const message = err.error && err.error.message
  err.detail = `image repo ${method} ${path || '/'}: HTTP ${err.statusCode}${message ? ` ${message}` : ''}`
  throw err
})

const readState = async () => {
  return (await fs.pathExists(statePath)) ? JSON.parse(await fs.readFile(statePath)) : {}
}

const writeState = (state) => fs.writeFile(statePath, JSON.stringify(state, null, '  '))

let branchReady
/**
 * Creates the configured branch as an orphan branch so images never touch the migrated history.
 * Without a configured branch, the repo's default branch is used (and is created by the first upload if the repo is empty)
 */
const ensureBranch = () => {
  if (!branchReady) {
    branchReady = (async () => {
      if (!settings.branch) {
        return
      }
      try {
        await call('GET', `/branches/${encodeURIComponent(settings.branch)}`)
        return
      } catch (err) {
        if (err.statusCode !== 404) {
          throw err
        }
      }

      console.log(`Creating image branch: ${settings.branch}`)
      const blob = await call('POST', '/git/blobs', { content: 'Images migrated from another github', encoding: 'utf-8' })
      const tree = await call('POST', '/git/trees', { tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: blob.sha }] })
      const commit = await call('POST', '/git/commits', { message: 'Initialize migration images', tree: tree.sha, parents: [] })
      await call('POST', '/git/refs', { ref: `refs/heads/${settings.branch}`, sha: commit.sha })

      // A new branch holds no images, so earlier uploads recorded in state.json are gone
      // (e.g. `git push --mirror` deleted the branch after a test run)
      const state = await readState()
      if (state.imagePaths && Object.keys(state.imagePaths).length) {
        console.log('Image branch is new: forgetting images recorded as uploaded in state.json')
        state.imagePaths = {}
        await writeState(state)
      }
    })()
  }
  return branchReady
}

let urlBranch
const getUrlBranch = async () => {
  if (!urlBranch) {
    urlBranch = settings.branch || (await call('GET', '')).default_branch
  }
  return urlBranch
}

const getUrl = async (filePath) => {
  const host = webHost(config.target.baseUrl)
  // raw.githubusercontent.com only serves public github.com repos. {host}/.../raw/... works for private repos (logged-in users with access) and GHE
  const template = settings.url || (host === 'https://github.com' && !settings.private
    ? 'https://raw.githubusercontent.com/{org}/{repo}/{branch}/{path}'
    : `${host}/{org}/{repo}/raw/{branch}/{path}`)

  return template
    .replace('{org}', org)
    .replace('{repo}', settings.repo)
    .replace('{branch}', await getUrlBranch())
    .replace('{path}', filePath)
}

const put = async (filePath, contents) => {
  const body = {
    message: `Add ${filePath}`,
    content: contents.toString('base64'),
  }
  if (settings.branch) {
    body.branch = settings.branch
  }

  try {
    await call('PUT', `/contents/${filePath}`, body)
  } catch (err) {
    // the same content was already committed, so the existing file can be reused
    if (err.statusCode === 422 && /sha/.test(JSON.stringify(err.error))) {
      console.log(`Image ${filePath} already exists`)
    } else {
      throw err
    }
  }
}

const uploadOne = async (contents, contentType, oldUrl) => {
  const hash = crypto.createHash('sha1').update(contents).digest('hex')
  // before reading state: creating the branch clears the recorded uploads
  await ensureBranch()
  const state = await readState()
  // Repo paths, not urls, so links follow config changes (branch, private, url)
  state.imagePaths = state.imagePaths || {}

  if (state.imagePaths[hash]) {
    return getUrl(state.imagePaths[hash])
  }

  const filePath = `images/${hash}.${getExtension(contentType, oldUrl)}`
  await put(filePath, contents)
  await sleep(60 * 60 * 1000 / config.apiCallsPerHour)

  state.imagePaths[hash] = filePath
  await writeState(state)
  return getUrl(filePath)
}

// Commits to the same branch must not run concurrently or the contents API returns 409 conflicts
let queue = Promise.resolve()

/**
 * Upload an image as a commit to the configured image repo
 * @param {Buffer} contents
 * @param {string} contentType
 * @param {string} oldUrl
 * @returns {Promise<string>} the new url
 */
const uploadImage = (contents, contentType, oldUrl) => {
  const result = queue.then(() => uploadOne(contents, contentType, oldUrl))
  queue = result.catch(() => {})
  return result
}

module.exports = {
  uploadImage,
}

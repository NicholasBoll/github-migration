const request = require('request-promise')

const config = require('./config')

const settings = config.imageRepo || {}
if (!settings.repo) {
  console.log('imageRepo.repo is not set in config.js')
  process.exit(1)
}

const org = settings.org || config.target.org
const api = `${config.target.baseUrl}/${org}/${settings.repo}`
const headers = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'node.js'
}
const token = settings.token || config.target.token
if (token) {
  headers['Authorization'] = `token ${token}`
}

const call = (path) => request({ url: `${api}${path}`, headers, json: true })

/**
 * Verify the image repo exists, the token can push to it, and the branch can be used
 */
; (async () => {
  try {
    console.log('url: ', api)
    const repo = await call('')
    console.log(`Repo ${repo.full_name} found (${repo.private ? 'private' : 'public'})`)

    if (!repo.permissions || !repo.permissions.push) {
      console.log('Failed! The token does not have push access to the image repo')
      process.exit(1)
    }
    if (repo.private && !settings.private && !settings.url) {
      console.log('Warning: the repo is private but imageRepo.private is false. On github.com, image links will not render')
    }

    const branch = settings.branch || repo.default_branch
    try {
      await call(`/branches/${encodeURIComponent(branch)}`)
      console.log(`Branch ${branch} exists`)
    } catch (err) {
      if (err.statusCode !== 404) {
        throw err
      }
      if (!settings.branch) {
        console.log('The repo is empty. The default branch will be created by the first upload')
      } else {
        try {
          await call('/commits?per_page=1')
        } catch (commitsErr) {
          const isTarget = org === config.target.org && settings.repo === config.target.repo
          if (commitsErr.statusCode === 409 && isTarget) {
            // the migration's git push fills the target before any image is uploaded
            console.log(`The repo is empty. Branch ${branch} will be created after the migration push`)
            console.log('Success!')
            return
          }
          if (commitsErr.statusCode === 409) {
            console.log(`Failed! The repo is empty, so branch ${branch} cannot be created as an orphan branch. Add a README to the repo or clear imageRepo.branch`)
            process.exit(1)
          }
          throw commitsErr
        }
        console.log(`Branch ${branch} will be created as an orphan branch by the first upload`)
      }
    }
    console.log('Success!')
  } catch (err) {
    console.log('Failed!')
    console.log('Status Code:', err.statusCode)
    console.log('message:', err.message)
    process.exit(1)
  }
})()

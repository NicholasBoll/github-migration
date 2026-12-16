const request = require('request-promise')
const fs = require('fs-extra')
const glob = require('glob')

const { sleep } = require('./utils')
const config = require('./config')
const createMessage = require('./createMessage')

const api = `${config.target.baseUrl}/${config.target.org}/${config.target.repo}`

const headers = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'node.js'
}
if (config.target.token) {
  headers['Authorization'] = `token ${config.target.token}`
}

const bumpIssueCount = (issue) => {
  const state = JSON.parse(fs.readFileSync(`./${config.source.repo}/state.json`))

  state.deletedIssue = issue.number
  fs.writeFileSync(`./${config.source.repo}/state.json`, JSON.stringify(state, null, '  '))
}

/**
 * @param {string} branch
 * @param {boolean} [mayBeMissing] don't report a branch that doesn't exist
 */
const deleteRef = (branch, mayBeMissing = false) => request.delete({
  headers,
  url: `${api}/git/refs/heads/${branch}`,
})
  .then(response => {
    console.log(`Deleted '${branch}'`)
    return response
  })
  .catch(err => {
    if (!(mayBeMissing && err.statusCode === 422 && /Reference does not exist/.test(err.message))) {
      console.log(`Failed to delete '${branch}'`, err.message)
    }
  })

/**
 * True when the target PR was created on pr<N>head (closed PRs, or open ones whose real branches were missing).
 * Deleting its head branch would close it
 */
const usesTempHead = async (issue) => {
  const pull = await request({ headers, url: `${api}/pulls/${issue.number}`, json: true }).catch(() => null)
  return !pull || pull.head.ref === `pr${issue.number}head`
}

const deleteBranch = async (issue) => {
  // plain issues have no branches
  if (issue.pull_request && (issue.closed_at || !await usesTempHead(issue))) {
    await deleteRef(`pr${issue.number}base`)
    await deleteRef(`pr${issue.number}head`)
  }
  if (issue.pull_request) {
    // rewriteRefs also turns github's hidden test-merge ref (refs/pull/N/merge) into a branch. No PR uses it.
    // Usually only open PRs have one
    await deleteRef(`pr${issue.number}merge`, true)
  }
  await bumpIssueCount(issue)
  await sleep(60 * 60 * 1000 * 4 / config.apiCallsPerHour)
}

/**
 * Takes milliseconds of elapsed time and creates a string like '05m 10s'
 * @param duration milliseconds
 */
const formatDuration = (duration) => {
  const seconds = duration / 1000
  return new Date((seconds % 86400) * 1000)
    .toUTCString()
    .replace(/.*(\d{2}):(\d{2}):(\d{2}).*/, '$1h $2m $3s')
    .replace('00h ', '')
    .replace('00m ', '')
    .replace('00s', '')
    .trim()
}

const main = async () => {
  const issues = glob.sync(`${config.source.repo}/issues/issue-+([0-9]).json`)
    .map(file => JSON.parse(fs.readFileSync(file)))
    .sort((a, b) => a.number - b.number)
  
  // console.log(issues)
  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))
  let processed = 0  
  for (let issue of issues) {
    if (issue.number <= (state.deletedIssue || 0)) {
      console.log(`Skipping ${issue.number}. Already processed`)
    } else {
      console.log(`ETA: ${formatDuration((issues.length - processed) / config.apiCallsPerHour * 60 * 60 * 1000)}`)      
      await deleteBranch(issue)
    }
    processed++
  }
}

main()

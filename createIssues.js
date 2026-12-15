const request = require('request-promise')
const fs = require('fs-extra')
const glob = require('glob')

const { sleep } = require('./utils')
const config = require('./config')
const users = require('./users')
const createMessage = require('./createMessage')
const processImages = require('./processImages')

const api = `${config.target.baseUrl}/${config.target.org}/${config.target.repo}`

if (!fs.pathExistsSync(`./${config.source.repo}/state.json`)) {
  console.log('Creating state file')

  fs.writeFileSync(`./${config.source.repo}/state.json`, '{}')
}

const headers = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'node.js'
}
if (config.target.token) {
  headers['Authorization'] = `token ${config.target.token}`
}

const bumpIssueCount = (issue) => {
  const state = JSON.parse(fs.readFileSync(`./${config.source.repo}/state.json`))

  state.issue = issue.number
  fs.writeFileSync(`./${config.source.repo}/state.json`, JSON.stringify(state, null, '  '))
}

const logError = (issue, err) => {
  console.log(`Could not create issue: ${issue.number}`)
  console.log(`Message: ${err}`)
  console.log(`To continue, manually create an issue on your target repo and increment the 'issue' in ./${config.source.repo}/state.json`)
  process.exit(1)
}

/**
 * Records the created issue, after checking github gave it the source's number.
 * Every later issue, comment and link depends on the numbers matching
 */
const recordCreated = (issue, response) => {
  if (response.number !== issue.number) {
    console.log(`Source #${issue.number} was created as #${response.number} in the target: issue numbers no longer match.`)
    console.log('Stopping. Start again with a new, empty target repo')
    process.exit(1)
  }
  bumpIssueCount(issue)
  return response
}

const createIssue = async (issue) => {
  console.log(`Creating issue: ${issue.number}`)
  await request({
    method: 'POST',
    headers,
    url: `${api}/issues`,
    body: {
      title: issue.title,
      body: `${createMessage(issue)}\n\n${await processImages(issue.body)}`,
    },
    json: true,
  })
  .catch(err => {
    logError(issue, err)
  })
  .then(response => recordCreated(issue, response))
}

/**
 * Fills a number the source skips (a deleted or transferred issue, or a discussion, which shares the numbering)
 * with a closed issue, so the following issues keep the source's numbers
 */
const createPlaceholder = async (number) => {
  console.log(`Creating placeholder issue: ${number} (not in the source)`)
  const placeholder = { number }
  const response = await request({
    method: 'POST',
    headers,
    url: `${api}/issues`,
    body: {
      title: `Placeholder for #${number}`,
      body: `#${number} was not migrated: the source has no issue or pull request with this number (it was deleted or transferred, or it is a discussion). This placeholder keeps the issue numbers the same as in the source.`,
    },
    json: true,
  }).catch(err => logError(placeholder, err))
  recordCreated(placeholder, response)
  await request({
    method: 'PATCH',
    headers,
    url: `${api}/issues/${number}`,
    body: { state: 'closed', state_reason: 'not_planned' },
    json: true,
  }).catch(err => console.log(`Could not close placeholder #${number}: ${err.message}`))
}

const branchExists = (name) => request({
  headers,
  url: `${api}/branches/${encodeURIComponent(name)}`,
  json: true,
}).then(() => true, () => false)

/**
 * An open PR from a branch of the same repo (not a fork) is created on its real branches, as in the source,
 * so work on it can continue in the target. Closed PRs, and open ones whose branches are gone, use the
 * temporary pr<N>head / pr<N>base branches made from github's PR refs
 * @returns {Promise<{ head: string, base: string } | null>}
 */
const sourceBranches = async (pull) => {
  const sameRepo = pull.head.repo && pull.base.repo && pull.head.repo.full_name === pull.base.repo.full_name
  if (pull.state !== 'open' || !sameRepo) {
    return null
  }
  if (await branchExists(pull.head.ref) && await branchExists(pull.base.ref)) {
    return { head: pull.head.ref, base: pull.base.ref }
  }
  console.log(`PR ${pull.number}: branch ${pull.head.ref} or ${pull.base.ref} not found, using pr${pull.number}head / pr${pull.number}base`)
  return null
}

const createPull = async (pull) => {
  console.log(`Creating pull: ${pull.number}`)
  const branches = await sourceBranches(pull) || {
    head: pull.base.sha === pull.head.sha ? 'refs/heads/master' : `pr${pull.number}head`,
    base: `pr${pull.number}base`,
  }
  const body = {
    title: pull.title,
    body: `${createMessage(pull)}\n\n${await processImages(pull.body)}`,
    ...branches,
    maintainer_can_modify: true,
  }
  await request({
    method: 'POST',
    headers,
    url: `${api}/pulls`,
    body,
    json: true,
  })
  .catch(err => {
    logError(pull, err)
  })
  .then(response => recordCreated(pull, response))
}

const main = async () => {
  const issues = glob.sync(`${config.source.repo}/issues/issue-+([0-9]).json`)
    .map(file => JSON.parse(fs.readFileSync(file)))
    .sort((a, b) => a.number - b.number)

  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))
  let next = (state.issue || 0) + 1
  for (let issue of issues) {
    if (issue.number <= (state.issue || 0)) {
      // we already processed this issue
      console.log(`Skipping ${issue.number}. Already processed`)
      continue
    }
    // numbers the source skips get placeholders, so this issue gets its own number
    for (; next < issue.number; next++) {
      await createPlaceholder(next)
      await sleep(60 * 60 * 1000 * 2 / config.apiCallsPerHour)
    }
    next = issue.number + 1
    if (issue.base) {
      await createPull(issue)
      await sleep(60 * 60 * 1000 / config.apiCallsPerHour)
    } else {
      await createIssue(issue)
      await sleep(60 * 60 * 1000 / config.apiCallsPerHour)
    }
  }
}

main().catch(console.error)

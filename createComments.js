const request = require('request-promise')
const moment = require('moment')
const fs = require('fs-extra')
const glob = require('glob')

const { sleep } = require('./utils')
const config = require('./config')
const users = require('./users')
const createMessage = require('./createMessage')
const processImages = require('./processImages')

const api = `${config.target.baseUrl}/${config.target.org}/${config.target.repo}`

const headers = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'node.js'
}
if (config.target.token) {
  headers['Authorization'] = `token ${config.target.commentToken || config.target.token}`
}

const post = async (url, body) => {
  return request({
    method: 'POST',
    headers,
    url,
    body,
    json: true
  })
}

let commits = []
/**
 * Figure out if a commit exists
 * @param {string} sha
 */
const commitExists = async (sha) => {
  if (!commits.length) {
    commits = JSON.parse(await fs.readFile(`${config.source.repo}/commits.json`))
  }

  return !!commits.find(commit => commit.sha === sha)
}

const setCommentProcessed = async (id, newId = true) => {
  console.log(`Setting ${id} as processed`)
  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))

  state.comments = state.comments || {}
  state.comments[id] = newId
  await fs.writeFile(`./${config.source.repo}/state.json`, JSON.stringify(state, null, '  '))
}

const setReviewProcessed = async (id, newId = true) => {
  console.log(`Setting ${id} as processed`)
  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))

  state.reviews = state.reviews || {}
  state.reviews[id] = newId
  await fs.writeFile(`./${config.source.repo}/state.json`, JSON.stringify(state, null, '  '))
}

const isCommentProcessed = async (id) => {
  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))

  return !!(state.comments || {})[id]
}

const isReviewProcessed = async (id) => {
  const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))

  return !!(state.reviews || {})[id]
}

const isReviewComment = comment => !!comment.state
const isPullRequestComment = comment => !!comment.pull_request_url
const isCommitComment = comment => !!comment.commit_id && !comment.pull_request_url

const logError = (comment, err) => {
  console.log(`Could not create comment: ${comment.id}`)
  console.log(`Message: ${err}`)
  // process.exit(1)
}

const createComment = async (comment, comments) => {
  const { id } = comment
  if (isReviewComment(comment)) {
    await createReview(comment)
  } else if (isPullRequestComment(comment)) {
    await createPullRequestComment(comment, comments)
  } else if (isCommitComment(comment)) {
    await createCommitComment(comment, comments)
  } else {
    await createIssueComment(comment)
  }
}

// Reviews are posted as comments with their verdict in the text: the migrating account created every PR,
// and github refuses approvals and change requests on your own PR (they would also show the wrong reviewer)
const verdicts = {
  APPROVED: '**Approved**',
  CHANGES_REQUESTED: '**Changes requested**',
  COMMENTED: '',
}

const createReview = async (comment) => {
  const { id } = comment

  if (await isReviewProcessed(id)) {
    console.log(`Review ${id} already processed`)
  } else if (comment.state === 'COMMENTED' && !comment.body) {
    // the review only wraps line comments, which are migrated on their own
    console.log(`Review ${id} is a comment with no text - skipping`)
  } else if (comment.state === 'DISMISSED') {
    console.log(`Review ${id} was dismissed - skipping`)
  } else {
    const number = comment.pull_request_url.split('/').pop()
    const url = `${api}/pulls/${number}/reviews`
    const verdict = verdicts[comment.state]
    if (verdict !== undefined) {
      // the author header like other comments (reviews have submitted_at, not created_at)
      const text = [verdict, await processImages(comment.body)].filter(Boolean).join('\n\n')
      const body = {
        commit_id: comment.commit_id,
        body: `${createMessage({ ...comment, created_at: comment.submitted_at })}\n\n\n${text}`,
        event: 'COMMENT',
        comments: []
      }
      await post(url, body)
        .then(async response => {
          await setReviewProcessed(id, response.id)
          return response
        })
        .catch(err => {
          console.log(`Could not create review ${id}`)
          logError(comment, err)
        })
    } else {
      console.log(`Review ${id} has state ${comment.state} - skipping`)
    }
  }
}

/**
 * Where a review comment goes: commit_id and path plus a diff position, or the line numbers when
 * github did not return a position (newer comments), or the whole file for file comments
 * @param {boolean} original true: where it was first made; false: where it is now
 */
const location = (comment, original) => {
  const pick = (now, then) => original || now == null ? then : now
  const commit_id = original ? comment.original_commit_id : comment.commit_id
  const { path } = comment
  if (comment.subject_type === 'file') {
    return { commit_id, path, subject_type: 'file' }
  }
  const position = pick(comment.position, comment.original_position)
  if (position != null) {
    return { commit_id, path, position }
  }
  const side = comment.side || 'RIGHT'
  const body = { commit_id, path, line: pick(comment.line, comment.original_line), side }
  const startLine = pick(comment.start_line, comment.original_start_line)
  if (startLine != null && startLine !== body.line) {
    body.start_line = startLine
    body.start_side = comment.start_side || side
  }
  return body
}

const createPullRequestComment = async (comment, comments = []) => {
  const { id } = comment
  const issueNumber = comment.pull_request_url.split('/').pop()
  const url = `${api}/pulls/${issueNumber}/comments`
  if (await isCommentProcessed(id)) {
    console.log(`Comment ${id} already processed`)
  } else {
    const commentBody = await processImages(comment.body)
    console.log(`Adding comment ${id} to ${url}`)
    let body
    // github marks replies with in_reply_to_id; otherwise an earlier comment on the same diff line starts the thread.
    // The comment itself is excluded: it also appears in the list, and matching itself sent it as a reply with no parent
    const thread = comment.in_reply_to_id
      ? { id: comment.in_reply_to_id }
      : comments.find(c => c.id !== comment.id && c.created_at < comment.created_at && c.original_commit_id === comment.original_commit_id && c.original_position === comment.original_position && c.diff_hunk === comment.diff_hunk)
    const state = JSON.parse(await fs.readFile(`./${config.source.repo}/state.json`))
    // true means the parent was skipped, so there is nothing to reply to
    const replyTo = thread && (state.comments || {})[thread.id]
    if (replyTo && replyTo !== true) {
      body = {
        body: `${createMessage(comment)}\n\n\n${commentBody}`,
        in_reply_to: replyTo,
      }
    } else {
      body = {
        body: `${createMessage(comment)}\n\n\n${commentBody}`,
        ...location(comment, true),
      }
    }
    await post(url, body)
      .then(async response => {
        await setCommentProcessed(id, response.id)
      })
      .catch(err => {
        // github's reason, so a rejected line comment can be told apart from a missing commit
        console.log(`Could not add comment ${id} to its original line: HTTP ${err.statusCode} ${JSON.stringify(err.error)}`)
        console.log('Posting it on the latest commit, marked as outdated')
        const body = {
          body: `${createMessage(comment)}\n> **Outdated (history rewrite)** - original diff\n---\n\`\`\`diff\n${comment.diff_hunk}\n\`\`\`\n\n\n${commentBody}`,
          ...location(comment, false),
        }
        return post(url, body)
          .then(async response => {
            await setCommentProcessed(id, response.id)
          })
          .catch(async err => {
            if (err.error && err.error && err.error.errors && err.error.errors[0].field) {
              console.log(`Commit ${comment.commit_id} no longer exists (someone did a force push)`)
              console.log('Skipping')
            } else {
              logError(comment, err)
            }
            await setCommentProcessed(id, true)
          })
      })
      await sleep(60 * 60 * 1000 / config.apiCallsPerHour)
  }
}

const createCommitComment = async (comment) => {
  const { id } = comment
	const sha = comment.commit_id;
  const url = `${api}/commits/${sha}/comments`

  if (await isCommentProcessed(id)) {
    console.log(`Comment ${id} already processed`)
  } else if (!await commitExists(sha)) {
    console.log(`Commit ${sha} no longer exists`)
  } else {
    // only for comments being posted: on a rerun, done comments don't download their images again
    const commentBody = await processImages(comment.body)
    console.log(`Adding comment ${id} to ${url}`)
    const body = {
      body: `${createMessage(comment)}\n\n\n${commentBody}`,
      sha,
			path: comment.path,
			position: comment.position
    }

    await post(url, body)
      .then(async response => {
        await setCommentProcessed(id, response.id)

        return response
      })
      .catch(err => {
        logError(comment, err)
      })

    await sleep(60 * 60 * 1000 / config.apiCallsPerHour)
  }
}

const createIssueComment = async (comment) => {
  const { id } = comment
  const issueNumber = comment.issue_url.split('/').pop()
  const url = `${api}/issues/${issueNumber}/comments`

  if (await isCommentProcessed(id)) {
    console.log(`Comment ${id} already processed`)
  } else {
    // only for comments being posted: on a rerun, done comments don't download their images again
    const commentBody = await processImages(comment.body)
    console.log(`Adding comment ${id} to ${url}`)
    const body = {
      body: `${createMessage(comment)}\n\n\n${commentBody}`
    }
    await post(url, body)
      .then(async response => {
        await setCommentProcessed(id, response.id)

        return response
      })
      .catch(err => {
        logError(comment, err)
      })

    await sleep(60 * 60 * 1000 / config.apiCallsPerHour)
  }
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
  const issueComments = JSON.parse(await fs.readFile(`${config.source.repo}/issue-comments.json`))
  const commitComments = JSON.parse(await fs.readFile(`${config.source.repo}/comments.json`))
  const pullComments = JSON.parse(await fs.readFile(`${config.source.repo}/pull-comments.json`))
  const reviewComments = JSON.parse(await fs.readFile(`${config.source.repo}/review-comments.json`))
  const reviews = JSON.parse(await fs.readFile(`${config.source.repo}/reviews.json`))
  const comments = []
    .concat(issueComments, commitComments, pullComments, reviewComments, reviews)
    .sort((a, b) => (a.created_at || a.submitted_at) > (b.created_at || b.submitted_at) ? 1 : -1)

  console.log(`Comments to process: ${comments.length}`)

  let processed = 0
  for (let comment of comments) {
    console.log(`ETA: ${formatDuration((comments.length - processed) / config.apiCallsPerHour * 60 * 60 * 1000)}`)
    await createComment(comment, comments)
    processed++
  }

  // await fs.writeFile(`${config.source.repo}/all-comments.json`, JSON.stringify(comments, null, '  '))
}

main().catch(console.error)

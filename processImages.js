const request = require('request-promise')

const config = require('./config')
const { webHost } = require('./utils')

/**
 * Image storage priority: `imageRepo` (commits images to a github repo), then `s3Bucket`
 * @returns {((contents: Buffer, contentType: string, oldUrl: string) => Promise<string>) | null}
 */
const getUploader = () => {
  if (config.imageRepo && config.imageRepo.repo) {
    return require('./githubImages').uploadImage
  }
  if (config.s3Bucket) {
    const { uploadImage } = require('./s3')
    return (contents, contentType) => uploadImage(config.s3Bucket, contentType)(contents)
  }
  return null
}

// Only images hosted on the source github are copied. Other images (badges, external sites) keep their links
const sourceHost = new URL(webHost(config.source.baseUrl)).hostname
const sourceHosts = sourceHost === 'github.com'
  ? ['github.com', 'githubusercontent.com']
  : [sourceHost]

const isSourceImage = (url) => {
  let hostname
  try {
    hostname = new URL(url).hostname
  } catch (err) {
    return false
  }
  return sourceHosts.some(host => hostname === host || hostname.endsWith(`.${host}`))
}

// ![alt](url) and ![alt](url "title"), alt may be empty
const markdownImage = /!\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
// <img ... src="url" ...>
const htmlImage = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi

/**
 * Unique source-github image urls in content, as written in the content
 * @param {string} content
 * @returns {string[]}
 */
const findImageUrls = (content) => {
  const urls = new Set()
  for (const pattern of [markdownImage, htmlImage]) {
    const regex = new RegExp(pattern)
    let match
    while ((match = regex.exec(content))) {
      urls.add(match[1])
    }
  }
  return [...urls].filter(isSourceImage)
}

const imageExtension = /\.(png|jpe?g|gif|svg|webp|bmp)$/i

// Rejects login pages and other non-image responses
const isImage = (contentType, url) => {
  const type = contentType.split(';')[0].trim().toLowerCase()
  if (type.startsWith('image/')) {
    return true
  }
  return type === 'application/octet-stream' && imageExtension.test(url.split(/[?#]/)[0])
}

const downloadHeaders = { 'User-Agent': 'node.js' }
// Only sent to source hosts (see findImageUrls). request drops it on a redirect to another host
if (config.source.token) {
  downloadHeaders['Authorization'] = `token ${config.source.token}`
}

// Uploaded attachments (/user-attachments/assets/..., older /<org>/<repo>/assets/...) of private repos are only served
// to logged-in browsers, not API tokens. The markdown API renders them with a short-lived signed url that downloads without auth
const attachmentPath = /^\/(user-attachments\/assets|[^/]+\/[^/]+\/assets)\//
const isAttachment = (url) => attachmentPath.test(new URL(url).pathname)

const apiHeaders = { ...downloadHeaders, 'Accept': 'application/vnd.github.v3+json' }

const signAttachment = async (url) => {
  const html = await request({
    method: 'POST',
    url: `${config.source.baseUrl.replace(/\/repos$/, '')}/markdown`,
    headers: apiHeaders,
    json: true,
    body: { text: `![](${url})`, mode: 'gfm', context: `${config.source.org}/${config.source.repo}` },
  }).catch(err => {
    err.detail = `markdown API: HTTP ${err.statusCode}`
    throw err
  })
  const match = /<img\b[^>]*?\bsrc="([^"]+)"/.exec(html || '')
  return match ? match[1].replace(/&amp;/g, '&') : url
}

const copyImage = async (upload, url) => {
  const downloadUrl = url.replace(/&amp;/g, '&') // <img src> may be html-escaped
  const fetchUrl = isAttachment(downloadUrl) ? await signAttachment(downloadUrl) : downloadUrl
  const download = (headers) => request({
    method: 'GET',
    encoding: null, // force a buffer
    url: fetchUrl,
    headers,
    resolveWithFullResponse: true,
  })
  // a signed url needs no token, and may be on another host
  const noToken = { 'User-Agent': 'node.js' }
  const response = fetchUrl !== downloadUrl
    ? await download(noToken)
    : await download(downloadHeaders).catch(err => {
      // Public image hosts (user-images.githubusercontent.com) can redirect to storage that rejects any
      // unexpected Authorization header with 400 or 403, so try once more without the token
      if (err.statusCode === 400 || err.statusCode === 403) {
        return download(noToken)
      }
      throw err
    })
  const contentType = response.headers['content-type'] || ''
  if (!isImage(contentType, fetchUrl)) {
    throw new Error(`not an image (content-type: ${contentType || 'none'})`)
  }
  return upload(response.body, contentType, fetchUrl)
}

/**
 * Copies source-github images to the configured storage and rewrites their links.
 * Images that fail keep their old links
 * @param {string} content
 * @returns {Promise<string>}
 */
const processImages = async (content) => {
  if (!content) {
    return ''
  }
  const upload = getUploader()
  if (!upload) {
    // no image storage configured, just return content
    return content
  }

  const urls = findImageUrls(content)
  const results = await Promise.all(urls.map(url =>
    copyImage(upload, url)
      .then(newUrl => {
        console.log('Uploaded image: ', newUrl)
        return { url, newUrl }
      })
      .catch(err => {
        console.log(`Failed to copy image ${url}: ${err.detail || (err.statusCode ? `download: HTTP ${err.statusCode}` : err.message)}`)
        return null
      })
  ))

  const failed = results.filter(result => !result).length
  if (failed) {
    console.log(`${failed} of ${urls.length} images could not be copied and keep their old links`)
  }

  return results
    .filter(Boolean)
    .reduce((result, { url, newUrl }) => result.split(url).join(newUrl), content)
}

module.exports = processImages

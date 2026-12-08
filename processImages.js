const request = require('request-promise')

const config = require('./config')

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

/**
 * 
 * @param {string} content
 */
const processImages = async (content) => {
  if (!content) {
    return ''
  }
  const imgRegExp = /!\[([^\]]+)\]\(([^\)]+)\)/
  const imgMatchAll = new RegExp(imgRegExp, 'g')
  const upload = getUploader()

  if (upload) {
    return Promise.all(
      (content.match(imgMatchAll) || [])
        .map(img => {
          const [_, title, oldUrl] = img.match(imgRegExp)
          return request({
            method: 'GET',
            encoding: null, // force a buffer
            url: oldUrl,
            transform: (body, response) => ({
              headers: response.headers,
              body,
            })
          })
            // .then(console.log)
            // .then(() => { process.exit(1) })
            .then(response => upload(response.body, response.headers['content-type'], oldUrl))
            .then(newUrl => {
              console.log('Uploaded image: ', newUrl)
              return { oldUrl, newUrl }
            })
        })
    ).then(replacements => {
      return replacements.reduce(
        (result, { oldUrl, newUrl }) => {
          return result.replace(oldUrl, newUrl)
        },
        content
      )
    })
  } else {
    // no image storage configured, just return content
    return Promise.resolve(content)
  }
}

module.exports = processImages

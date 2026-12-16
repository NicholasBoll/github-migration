const sleep = async (milliseconds) => {
  return new Promise(resolve => {
    setTimeout(resolve, milliseconds)
  })
}

/**
 * Web address of a github from its API base url
 * @example webHost('https://api.github.com/repos') // 'https://github.com'
 * @example webHost('https://ghe.example.com/api/v3/repos') // 'https://ghe.example.com'
 * @param {string} baseUrl
 * @returns {string}
 */
const webHost = (baseUrl) => {
  const url = new URL(baseUrl)
  return url.hostname === 'api.github.com' ? 'https://github.com' : url.origin
}

module.exports = {
  sleep,
  webHost,
}

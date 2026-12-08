const fs = require('fs-extra')

const configContents = `
module.exports = {
  source: {
    /**
     * URL for the API endpoint of your source github. Do not include a trailing /
     */
    baseUrl: 'https://api.github.com/repos',
    /**
     * Org or Username of your source github
     */
    org: '',
    /**
     * Repo field of your source github
     */
    repo: '',
    /**
     * Optional token to access your source github. If you have GHE, you may not need to fill this in
     */
    token: '',
    /**
     * URL for the API endpoint of your source github. Do not include a trailing /
     */
  },
  target: {
    baseUrl: 'https://api.github.com/repos',
    /**
     * Org or Username of your target github
     */
    org: '',
    /**
     * Repo field of your target github
     */
    repo: '',
    /**
     * Optional token to access your target github. If you have GHE, you may not need to fill this in
     */
    token: '',
    /**
     * Optional comment token. Comments only need read-only. If this is defined, this token will be used for comments, otherwise it will fall back to the general token
     */
    commentToken: '',
    /**
     * Optional URL for user avatars when creating issues and comments. Requires 'id' config in 'users.json'
     * @example 
     */
    avatarUrl: 'https://avatars0.githubusercontent.com/u/{id}?s=40&v=4',
  },
  /**
   * This value will throttle scripts to prevent going over API limits
   */
  apiCallsPerHour: 3000,
  /**
   * Optional
   * BFG command to run: https://rtyley.github.io/bfg-repo-cleaner/
   * This value will include just arguments.
   * For example: '--strip-blobs-bigger-than 5M'
   */
  bfg: '',
  /**
   * Optional
   * If you are moving from Github Enterprise to github.com, you're images won't be viewable when migrated.
   * If you have an s3 account, this will upload images to an s3 bucket (you have to make the bucket public)
   **/
  s3Bucket: '',
  /**
   * Optional
   * Alternative to s3: commit migrated images to a github repo and link to them there. Takes priority over s3Bucket.
   * Prefer a separate assets repo or a dedicated orphan branch so the migrated repo's history is untouched.
   */
  imageRepo: {
    /**
     * Org or Username that owns the image repo. Defaults to target.org
     */
    org: '',
    /**
     * Repo to commit images to. Must exist already. Leave empty to disable
     */
    repo: '',
    /**
     * Optional branch. Created as an orphan branch if missing (the repo cannot be empty in that case).
     * Defaults to the repo's default branch
     */
    branch: 'migration-assets',
    /**
     * Optional token with write access to the image repo. Defaults to target.token
     */
    token: '',
    /**
     * Set to true if the image repo is private and the target is github.com. Links will use github.com/.../raw/... instead of raw.githubusercontent.com, and only render for logged-in users with access. GHE targets always use {host}/.../raw/...
     */
    private: false,
    /**
     * Optional link template that overrides the default. Supports {org}, {repo}, {branch} and {path}. Check the settings with: npm run test:imageRepo
     */
    url: '',
  },
}
`

if (!fs.pathExistsSync('./config.js')) {
  console.log('Creating a config')

  fs.writeFileSync('./config.js', configContents)
}

if (!fs.pathExistsSync('./s3Config.json')) {
  console.log('Creating an s3 config')
  const s3Config = {
    accessKeyId: '',
    secretAccessKey: '',
    region: 'us-east-1',
  }

  fs.writeFileSync('./s3Config.json', JSON.stringify(s3Config, null, '  '))
}

usersContent = `
module.exports = {
  /**
   * Username in source
   */
  'username': {
    /**
     * Username in target
     */
    target: 'new-user-name',
    id: '', // ID for avatars. If you go the the profile of the user in the target repo, it will be something like 'https://avatars0.githubusercontent.com/u/{id}?s=140&v=4'
  },
}
`

if (!fs.pathExistsSync('./users.js')) {
  console.log('Creating a user map file')

  fs.writeFileSync('./users.js', usersContent)
}

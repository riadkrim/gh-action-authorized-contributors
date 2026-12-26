const { execFileSync } = require("node:child_process")
const { readFileSync } = require("node:fs")

const NO_COMMIT = /^0+$/

function git(...args) {
    try {
        return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1024 ** 3, stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
        throw new Error((error.stderr || error.message).trim())
    }
}

function input(name) {
    return (process.env[`INPUT_${name.toUpperCase()}`] || "").trim()
}

function booleanInput(name) {
    const value = input(name).toLowerCase()
    if (value !== "true" && value !== "false") {
        throw new Error(`The "${name}" setting must be true or false.`)
    }
    return value === "true"
}

// Escape text so that a commit cannot send its own commands to GitHub Actions.
function reportError(message) {
    const text = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
    console.log(`::error title=Authorized contributors::${text}`)
    process.exitCode = 1
}

function eventRange() {
    const name = process.env.GITHUB_EVENT_NAME
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))

    if (event.pull_request) {
        return { base: event.pull_request.base.sha, head: event.pull_request.head.sha }
    }
    if (event.merge_group) {
        return { base: event.merge_group.base_sha, head: event.merge_group.head_sha }
    }
    if (name === "push" && !event.deleted) {
        const branch = event.repository.default_branch
        if (event.ref !== `refs/heads/${branch}`) {
            // Trust the default branch, never the list of an earlier push to the same branch.
            return { base: `refs/remotes/origin/${branch}`, head: event.after }
        }
        if (!NO_COMMIT.test(event.before)) {
            return { base: event.before, head: event.after }
        }
    }
    throw new Error(`Cannot find the commits to check for this "${name}" event. Set both "base" and "head".`)
}

function commitId(ref) {
    try {
        return git("rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`).trim()
    } catch {
        throw new Error(`Commit "${ref}" was not found. Use actions/checkout with "fetch-depth: 0".`)
    }
}

// Read the list from the base commit, so that a pull request cannot approve its own author.
function authorizedContributors(base, file) {
    let content
    try {
        content = git("show", `${base}:${file}`)
    } catch {
        throw new Error(`"${file}" was not found in base commit ${base.slice(0, 7)}. Add it to the base branch first.`)
    }
    const people = content.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"))
    if (people.length === 0) {
        throw new Error(`"${file}" has no contributors.`)
    }
    return new Set(people)
}

function commitsBetween(base, head, mappingFile) {
    // Git also reads .mailmap from its working folder, which a pull request controls.
    // Running inside the .git folder leaves only the mapping file of the base commit.
    const gitFolder = git("rev-parse", "--absolute-git-dir").trim()
    const output = git(
        "-C", gitFolder, `--git-dir=${gitFolder}`,
        "-c", "mailmap.file=", "-c", `mailmap.blob=${base}:${mappingFile}`,
        "log", "-z", "--no-show-signature", "--format=%H%x00%aN <%aE>%x00%cN <%cE>", `${base}..${head}`, "--"
    )
    const fields = output.split("\0")
    const commits = []
    for (let i = 0; i + 2 < fields.length; i += 3) {
        commits.push({ id: fields[i], author: fields[i + 1], committer: fields[i + 2] })
    }
    return commits
}

function run() {
    const checkAuthor = booleanInput("check_author")
    const checkCommitter = booleanInput("check_committer")
    if (!checkAuthor && !checkCommitter) {
        throw new Error(`Turn on "check_author", "check_committer" or both.`)
    }

    const range = { base: input("base"), head: input("head") }
    if (Boolean(range.base) !== Boolean(range.head)) {
        throw new Error(`Set both "base" and "head", or neither.`)
    }
    const { base: baseRef, head: headRef } = range.base ? range : eventRange()
    const base = commitId(baseRef)
    const head = commitId(headRef)

    const people = authorizedContributors(base, input("contributors_file"))
    const commits = commitsBetween(base, head, input("contributors_mapping_file"))

    let refused = 0
    for (const { id, author, committer } of commits) {
        const problems = []
        if (checkAuthor && !people.has(author)) problems.push(`author ${author}`)
        if (checkCommitter && !people.has(committer)) problems.push(`committer ${committer}`)
        if (problems.length > 0) {
            refused += 1
            reportError(`Commit ${id.slice(0, 7)} is not authorized: ${problems.join(" and ")}.`)
        }
    }
    console.log(`Checked ${commits.length} commit(s), refused ${refused}.`)
}

try {
    run()
} catch (error) {
    reportError(error.message)
}

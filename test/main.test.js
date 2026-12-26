const { test, beforeEach, afterEach } = require("node:test")
const assert = require("node:assert/strict")
const { execFileSync, spawnSync } = require("node:child_process")
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { join, resolve } = require("node:path")

const ACTION = resolve(__dirname, "../src/main.js")
const ALICE = ["Alice", "alice@example.com"]
const BOB = ["Bob", "bob@example.com"]
const LIST = "# Team\nAlice <alice@example.com>\n"

let folder, repo, base

function git(...args) {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", env: gitEnv() }).trim()
}

function gitEnv([name, email] = ALICE, [committerName, committerEmail] = [name, email]) {
    return {
        PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: committerName, GIT_COMMITTER_EMAIL: committerEmail,
    }
}

function commit({ author = ALICE, committer = author, files = {} } = {}) {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content)
    const options = { cwd: repo, env: gitEnv(author, committer), encoding: "utf8" }
    execFileSync("git", ["add", "-A"], options)
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "Change"], options)
    return git("rev-parse", "HEAD")
}

function action(event, payload, inputs = {}) {
    const eventPath = join(folder, "event.json")
    writeFileSync(eventPath, JSON.stringify(payload))
    const settings = {
        contributors_file: "CONTRIBUTORS", contributors_mapping_file: ".mailmap",
        check_author: "true", check_committer: "false", base: "", head: "", ...inputs,
    }
    const env = { PATH: process.env.PATH, HOME: folder, GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: eventPath }
    for (const [name, value] of Object.entries(settings)) env[`INPUT_${name.toUpperCase()}`] = value
    const { status, stdout, stderr } = spawnSync(process.execPath, [ACTION], { cwd: repo, env, encoding: "utf8" })
    assert.equal(stderr, "")
    return { status, stdout }
}

function pullRequest(head, inputs) {
    return action("pull_request", { pull_request: { base: { sha: base }, head: { sha: head } } }, inputs)
}

function push(ref, before, after) {
    return action("push", { ref, before, after, deleted: false, repository: { default_branch: "main" } })
}

function assertRefused(result, text) {
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stdout, /^::error /m)
    assert.ok(result.stdout.includes(text), result.stdout)
}

function assertPassed(result, count) {
    assert.equal(result.status, 0, result.stdout)
    assert.equal(result.stdout, `Checked ${count} commit(s), refused 0.\n`)
}

beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "authorized-contributors-"))
    repo = join(folder, "repo")
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    base = commit({ files: { CONTRIBUTORS: LIST } })
})

afterEach(() => rmSync(folder, { recursive: true, force: true }))

test("accepts commits from a listed author", () => {
    commit()
    assertPassed(pullRequest(commit()), 2)
})

test("refuses an unknown author, even between accepted commits", () => {
    commit()
    commit({ author: BOB })
    const result = pullRequest(commit())
    assertRefused(result, "author Bob <bob@example.com>")
    assert.match(result.stdout, /Checked 3 commit\(s\), refused 1\./)
})

test("refuses an author who adds themselves to the list", () => {
    const head = commit({ author: BOB, files: { CONTRIBUTORS: `${LIST}Bob <bob@example.com>\n` } })
    assertRefused(pullRequest(head), "author Bob")
})

test("refuses an author who links themselves to a contributor", () => {
    const files = { ".mailmap": "Alice <alice@example.com> Bob <bob@example.com>\n" }
    assertRefused(pullRequest(commit({ author: BOB, files })), "author Bob")
})

test("uses the mapping file of the base commit", () => {
    base = commit({ files: { ".mailmap": "Alice <alice@example.com> Bob <bob@example.com>\n" } })
    assertPassed(pullRequest(commit({ author: BOB })), 1)
})

test("compares names and emails exactly", () => {
    assertRefused(pullRequest(commit({ author: ["Alice", "alice@exampleXcom"] })), "author Alice")
    assertRefused(pullRequest(commit({ author: ["Alic", "alice@example.com"] })), "author Alic ")
})

test("checks the committer only when asked", () => {
    const head = commit({ author: ALICE, committer: BOB })
    assertPassed(pullRequest(head), 1)
    assertRefused(pullRequest(head, { check_committer: "true" }), "committer Bob")
    assertRefused(pullRequest(head, { check_author: "false", check_committer: "true" }), "committer Bob")
})

test("checks a push to the default branch", () => {
    assertPassed(push("refs/heads/main", base, commit()), 1)
    assertRefused(push("refs/heads/main", base, commit({ author: BOB })), "author Bob")
})

test("compares a push to another branch with the default branch", () => {
    git("update-ref", "refs/remotes/origin/main", base)
    const first = commit({ author: BOB, files: { CONTRIBUTORS: `${LIST}Bob <bob@example.com>\n` } })
    const second = commit({ author: BOB })
    assertRefused(push("refs/heads/topic", first, second), "refused 2")
})

test("checks a merge queue", () => {
    const head = commit({ author: BOB })
    assertRefused(action("merge_group", { merge_group: { base_sha: base, head_sha: head } }), "author Bob")
})

test("uses the base and head settings", () => {
    commit({ author: BOB })
    assertRefused(action("workflow_dispatch", {}, { base, head: "main" }), "author Bob")
    assertRefused(action("workflow_dispatch", {}, { base }), `Set both "base" and "head"`)
})

test("fails instead of passing when it cannot check", () => {
    const head = commit()
    const missing = "1".repeat(40)
    assertRefused(pullRequest(missing), "fetch-depth: 0")
    assertRefused(push("refs/heads/main", "0".repeat(40), head), "Cannot find the commits")
    assertRefused(action("schedule", {}), "Cannot find the commits")
    assertRefused(pullRequest(head, { contributors_file: "MISSING" }), "was not found in base commit")
    assertRefused(pullRequest(head, { check_author: "false" }), "Turn on")
    assertRefused(pullRequest(head, { check_author: "yes" }), "must be true or false")
    base = commit({ files: { CONTRIBUTORS: "# Nobody\n" } })
    assertRefused(pullRequest(commit()), "has no contributors")
})

test("does not let a commit send commands to GitHub Actions", () => {
    const result = pullRequest(commit({ author: ["%0A::warning::Bob", "bob@example.com"] }))
    assertRefused(result, "%250A::warning::Bob")
    assert.equal(result.stdout.split("\n").filter(line => line.startsWith("::")).length, 1)
})

import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, realpath, stat } from "node:fs/promises"
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path"
import { parseNumstat, parseStatus, parseWorktrees, summarize, validFooter, type Change, type StatusEntry, type Worktree } from "./nimbus-model.ts"

export type GitError = "not-repo" | "missing" | "denied" | "timeout" | "limited" | "git-error"
export type FileDiff = { state: "ok"; staged: string; unstaged: string; partial: boolean } | { state: GitError }
export type Local = {
	state: "ok"
	root: string; observedAt: number; startedAt: number; fingerprint?: string; head?: string; branch?: string
	upstream?: string; ahead?: number; behind?: number; changeId?: string; coauthored?: boolean
	detached: boolean; unborn: boolean; submodule: boolean; partial: boolean; mixed: boolean
	changed: number; untracked: number; conflicts: number
	status: StatusEntry[]; index: Change[]; work: Change[]
	worktrees: Worktree[]; worktreeCount: number; otherScanned: number
	footer: { checked: number; passed: number; eligible: number; unavailable: number }
} | { state: GitError; observedAt: number }

class GitFailure extends Error {
	constructor(readonly state: GitError) { super(state) }
}

export function within(root: string, path: string): boolean {
	const rel = relative(root, path)
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

const source = new Set([".c", ".cc", ".cpp", ".h", ".hpp", ".java", ".js", ".jsx", ".ts", ".tsx", ".m", ".mm", ".pl", ".py", ".go", ".rs", ".sh", ".tf"])
const hashMark = new Set([".pl", ".py", ".sh", ".tf"])
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const gitEnv = { ...cleanEnv, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
const gitArgs = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "diff.renames=true"]

let active = 0
const waiting: Array<() => void> = []

async function permit<T>(work: () => Promise<T>): Promise<T> {
	if (active >= 4) {
		if (waiting.length >= 32) throw new GitFailure("limited")
		await new Promise<void>((resume) => waiting.push(resume))
	} else active++
	try { return await work() }
	finally {
		const next = waiting.shift()
		if (next) next()
		else active--
	}
}

const git = (directory: string, args: string[], deadline: number, config: string[] = [], signal?: AbortSignal) => permit(() => new Promise<string>((done, fail) => {
	const remaining = deadline - Date.now()
	if (remaining <= 0 || signal?.aborted) return fail(new GitFailure("timeout"))
	execFile("git", ["-C", directory, ...gitArgs, ...config, ...args], {
		shell: false, timeout: Math.min(3000, remaining), maxBuffer: 1024 * 1024,
		encoding: "utf8", env: gitEnv, signal,
	}, (error, output, stderr) => {
		if (!error) return done(output)
		if (error.killed || signal?.aborted) return fail(new GitFailure("timeout"))
		if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return fail(new GitFailure("limited"))
		if (error.code === "EACCES" || /permission denied|dubious ownership/i.test(stderr)) return fail(new GitFailure("denied"))
		if (/not a git repository/i.test(stderr)) return fail(new GitFailure("not-repo"))
		fail(Object.assign(new GitFailure("git-error"), { exit: error.code }))
	})
}))

function optional(error: unknown, exits: number[]) {
	if (error instanceof GitFailure && "exit" in error && exits.includes(Number(error.exit))) return undefined
	throw error
}

async function filters(root: string, deadline: number, signal: AbortSignal): Promise<string[]> {
	// Git's content comparisons can otherwise execute a repository-configured clean/process filter.
	const keys = await git(root, ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"], deadline, [], signal)
		.catch((error) => optional(error, [1]))
	return [...new Set(keys?.split("\0").filter(Boolean) ?? [])].flatMap((key) =>
		["-c", `${key}=${key.endsWith(".required") ? "false" : ""}`])
}

const statusCommand = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty"]
const headCommand = ["rev-parse", "--verify", "HEAD"]
const diffCommand = ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--numstat", "-z"]
const line = (value: string) => value.replace(/\r?\n$/, "")

async function tail(root: string, path: string): Promise<string | undefined> {
	const candidate = resolve(root, path)
	if (!within(root, candidate)) return
	try {
		// A symlink anywhere below this canonical root is excluded.
		const parent = dirname(candidate)
		if (await realpath(candidate) !== candidate || await realpath(parent) !== parent) return
		const expected = await lstat(candidate, { bigint: true })
		const handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
		try {
			const meta = await handle.stat({ bigint: true })
			if (!meta.isFile() || expected.ino !== meta.ino || expected.dev !== meta.dev ||
				await realpath(candidate) !== candidate || await realpath(parent) !== parent) return
			const length = Number(meta.size)
			const size = Math.min(4096, length)
			const data = Buffer.alloc(size)
			const { bytesRead } = await handle.read(data, 0, size, length - size)
			const lines = data.toString("utf8", 0, bytesRead).split(/\r?\n/)
			if (size < length) lines.shift()
			return lines.findLast((value) => value.trim() !== "") ?? ""
		} finally { await handle.close() }
	} catch { return undefined }
}

async function footerCoverage(root: string, status: StatusEntry[]): Promise<Extract<Local, { state: "ok" }>["footer"]> {
	const eligible = [...new Set(status.filter((entry) => entry.index !== "D" && entry.work !== "D")
		.map(({ path }) => path).filter((path) => source.has(extname(path))))]
	const result = { checked: 0, passed: 0, eligible: eligible.length, unavailable: 0 }
	for (const path of eligible.slice(0, 30)) {
		const text = await tail(root, path)
		result.checked++
		if (text === undefined) result.unavailable++
		else if (validFooter(text, hashMark.has(extname(path)) ? "#" : "//")) result.passed++
	}
	return result
}

async function fingerprint(
	root: string, head: string | undefined, raw: string, paths: StatusEntry[], index: string,
	work: string, stagedObjects: string | undefined, signal: AbortSignal,
) {
	if (paths.length > 300 || stagedObjects === undefined) return
	const hash = createHash("sha256").update(JSON.stringify([head, raw, index, work, stagedObjects]))
	for (const { path } of paths) {
		if (signal.aborted) throw new GitFailure("timeout")
		const candidate = resolve(root, path)
		if (!within(root, candidate)) return
		try {
			const meta = await lstat(candidate, { bigint: true })
			hash.update(`${meta.ino}:${meta.size}:${meta.mtimeNs}:${meta.ctimeNs}\0`)
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return
			hash.update("missing\0")
		}
	}
	return hash.digest("hex")
}

type Scope = { permits: (path: string) => boolean; identity: string }
const unrestricted: Scope = { permits: () => true, identity: "local-fixture" }

async function repositoryRoot(directory: string, deadline: number, signal: AbortSignal, scope: Scope) {
	if (!isAbsolute(directory) || directory.includes("\0") || directory.length > 4096) throw new GitFailure("missing")
	const canonical = await realpath(directory)
	if (!(await stat(canonical)).isDirectory()) throw new GitFailure("missing")
	if (!scope.permits(canonical)) throw new GitFailure("denied")
	const root = await realpath(line(await git(canonical, ["rev-parse", "--show-toplevel"], deadline, [], signal)))
	if (!scope.permits(root)) throw new GitFailure("denied")
	return root
}

function gitError(error: unknown): GitError {
	if (error instanceof GitFailure) return error.state
	const code = (error as NodeJS.ErrnoException).code
	if (code === "ENOENT" || code === "ENOTDIR") return "missing"
	return code === "EACCES" || code === "EPERM" ? "denied" : "git-error"
}

async function scan(root: string, deadline: number, signal: AbortSignal, scope: Scope): Promise<Local> {
	const startedAt = Date.now()
	const config = await filters(root, deadline, signal)
	const run = (args: string[]) => git(root, args, deadline, config, signal)
	const objects = () => run(["diff", "--cached", "--raw", "--abbrev=64", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "-z"])
		.catch((error) => { if (error instanceof GitFailure && error.state === "limited") return undefined; throw error })
	const head = (await run(headCommand).catch((error) => optional(error, [128])))?.trim()
	const before = await run(statusCommand)
	const status = parseStatus(before)
	const indexRaw = await run([...diffCommand, "--cached"])
	const workRaw = await run(diffCommand)
	const beforeObjects = await objects()
	const first = await fingerprint(root, head, before, status, indexRaw, workRaw, beforeObjects, signal)
	const branch = line(await run(["branch", "--show-current"]))
	const upstream = (await run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
		.catch((error) => optional(error, [128])))?.trim()
	const comparison = upstream && head ? (await run(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"])).trim().split(/\s+/).map(Number) : []
	const commit = head ? await run(["log", "-1", "--format=%B"]) : ""
	const changeId = /^Change-Id:\s*(I[0-9a-f]{40})\s*$/mi.exec(commit)?.[1]
	const superproject = await run(["rev-parse", "--show-superproject-working-tree"])
	const worktrees = parseWorktrees(await run(["worktree", "list", "--porcelain", "-z"]))
	let otherScanned = 0
	for (const entry of worktrees.filter((item) => item.path !== root && !item.prunable).slice(0, 8)) {
		if (Date.now() > deadline - 3000) break
		try {
			const canonical = await realpath(entry.path)
			if (canonical !== entry.path || !scope.permits(canonical)) continue
			const otherConfig = await filters(canonical, deadline - 1500, signal)
			const summary = summarize(parseStatus(await git(canonical, statusCommand, deadline - 1500, otherConfig, signal)))
			entry.changed = summary.changed
			entry.untracked = summary.untracked
			if (head && entry.head) {
				const divergence = (await git(root, ["rev-list", "--left-right", "--count", `${head}...${entry.head}`], deadline - 1500, config, signal)).trim().split(/\s+/).map(Number)
				if (divergence.length === 2 && divergence.every(Number.isSafeInteger)) {
					entry.behind = divergence[0]
					entry.ahead = divergence[1]
				}
			}
			otherScanned++
		} catch { /* The inventory remains available with unknown counts. */ }
	}
	const footer = await footerCoverage(root, status)
	const after = await run(statusCommand)
	const finalHead = (await run(headCommand).catch((error) => optional(error, [128])))?.trim()
	const finalIndex = await run([...diffCommand, "--cached"])
	const finalWork = await run(diffCommand)
	const afterObjects = await objects()
	const last = await fingerprint(root, finalHead, after, parseStatus(after), finalIndex, finalWork, afterObjects, signal)
	const mixed = head !== finalHead || before !== after || indexRaw !== finalIndex || workRaw !== finalWork || beforeObjects !== afterObjects || first !== last
	const index = parseNumstat(indexRaw)
	const work = parseNumstat(workRaw)
	return {
		state: "ok", startedAt, observedAt: Date.now(), root,
		...(first && !mixed ? { fingerprint: first } : {}),
		...(head ? { head } : {}), ...(branch ? { branch } : {}),
		...(upstream ? { upstream } : {}),
		...(comparison.length === 2 && comparison.every(Number.isSafeInteger) ? { behind: comparison[0], ahead: comparison[1] } : {}),
		...(changeId ? { changeId } : {}), coauthored: /^Co-authored-by:/im.test(commit),
		detached: !!head && !branch, unborn: !head, submodule: superproject !== "",
		mixed, partial: status.length > 300 || index.length > 300 || work.length > 300 || worktrees.length > 30,
		...summarize(status), status: status.slice(0, 300), index: index.slice(0, 300), work: work.slice(0, 300),
		worktrees: worktrees.slice(0, 30), worktreeCount: worktrees.length, otherScanned, footer,
	}
}

export class GitService {
	private pending = new Map<string, { request: Promise<Local>; controller: AbortController; users: number }>()

	async diff(directory: string, path: string, signal: AbortSignal, scope: Scope = unrestricted): Promise<FileDiff> {
		const deadline = Date.now() + 4000
		try {
			if (!path || path.includes("\0") || isAbsolute(path)) throw new GitFailure("denied")
			const root = await repositoryRoot(directory, deadline, signal, scope)
			const candidate = resolve(root, path)
			if (!within(root, candidate) || relative(root, candidate) !== path || await realpath(dirname(candidate)) !== dirname(candidate))
				throw new GitFailure("denied")
			const config = await filters(root, deadline, signal)
			const args = ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"]
			const read = (flags: string[]) => git(root, [...args, ...flags, "--", path], deadline, config, signal)
			const [staged, unstaged] = await Promise.all([read(["--cached"]), read([])])
			const max = 6400
			return { state: "ok", staged: staged.slice(0, max), unstaged: unstaged.slice(0, max), partial: staged.length > max || unstaged.length > max }
		} catch (error) {
			return { state: gitError(error) }
		}
	}

	async read(directory: string, signal = new AbortController().signal, scope: Scope = unrestricted): Promise<Local> {
		const deadline = Date.now() + 12_000
		try {
			const root = await repositoryRoot(directory, deadline, signal, scope)
			const key = JSON.stringify([root, scope.identity])
			let entry = this.pending.get(key)
			if (!entry || entry.controller.signal.aborted) {
				if (this.pending.size >= 12 && !entry) throw new GitFailure("limited")
				const controller = new AbortController()
				const request = scan(root, deadline, controller.signal, scope).finally(() => {
					if (this.pending.get(key)?.controller === controller) this.pending.delete(key)
				})
				entry = { request, controller, users: 0 }
				this.pending.set(key, entry)
			}
			const current = entry
			current.users++
			let cancel: () => void = () => {}
			try {
				return await new Promise<Local>((done, fail) => {
					cancel = () => fail(new GitFailure("timeout"))
					signal.addEventListener("abort", cancel, { once: true })
					void current.request.then(done, fail)
					if (signal.aborted) cancel()
				})
			} finally {
				signal.removeEventListener("abort", cancel)
				if (--current.users === 0) current.controller.abort()
			}
		} catch (error) {
			return { state: gitError(error), observedAt: Date.now() }
		}
	}
}
// last modified by AI tools on 2026-12-16

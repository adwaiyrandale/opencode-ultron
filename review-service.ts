import { display } from "./layout.ts"

export type Provider = "gerrit" | "bitbucket"
export type ReviewTarget = { provider: Provider; id?: string; project?: string; repo?: string; branch?: string }
export type Check = "pass" | "fail" | "run" | "unknown"
export type Review = {
	provider: Provider; origin: string; project: string; repo: string; id: string
	state: "open" | "merged" | "abandoned" | "declined" | "absent"
	revision?: string; patchset?: number; observedAt: number; expiresAt: number
	ci: Check; gate: Check; approval: Check; unresolved?: number; partial: boolean
	mergeable: boolean; inferred: boolean; blockers: string[]; threads: string[]; url: string
}
type ErrorKind = "unconfigured" | "auth" | "not-found" | "rate-limit" | "unreachable" | "partial" | "invalid"
export type ReviewResult = { review: Review } | { error: ErrorKind; retryAt?: number }
type Settings = { origin: string; authorization?: string }

export function reviewKey(review: Pick<Review, "provider" | "origin" | "project" | "repo" | "id">) {
	return JSON.stringify([review.provider, review.origin, review.project, review.repo, review.id])
}

export function nextAction(result: ReviewResult, now: number): string {
	if ("error" in result) {
		return {
			unconfigured: "Reviews not configured", auth: "Sign-in needed", "not-found": "Review not found",
			"rate-limit": "Rate limited", unreachable: "Review unavailable", partial: "Review evidence incomplete", invalid: "Review target invalid",
		}[result.error]
	}
	const { review } = result
	if (review.state !== "open" && review.state !== "absent") return review.state.toUpperCase()
	if (now >= review.expiresAt) return "STALE · refresh review"
	if (review.state === "absent") return review.partial ? "Checking for PR" : "Create PR on Bitbucket"
	if (review.ci === "fail") return "FAIL · Fix the build"
	if (review.gate === "fail") return review.inferred ? "FAIL inferred · Check quality gate" : "FAIL · Fix the quality gate"
	if (review.approval === "fail") return "Changes requested"
	if (review.unresolved) return `Reply to ${review.unresolved}${review.partial ? "+" : ""} open threads`
	if (review.ci === "run" || review.gate === "run") return "Wait for checks"
	if (review.blockers.length) return "Resolve merge blockers"
	if (!review.partial && !review.inferred && review.revision && review.mergeable &&
		review.ci === "pass" && review.gate === "pass" && review.approval === "pass" && review.unresolved === 0) return "READY"
	if (review.approval === "unknown" && !review.partial) return "Awaiting review"
	return "Checks unknown or incomplete"
}

function origin(value?: string): string | undefined {
	if (!value) return
	try {
		const url = new URL(value)
		if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/") return url.origin
	} catch { /* invalid explicit configuration */ }
}

export function reviewSettings(env: NodeJS.ProcessEnv, enabled: readonly Provider[]): Partial<Record<Provider, Settings>> {
	const configs: Partial<Record<Provider, Settings>> = {}
	if (env.ULTRON_LOCAL_ONLY === "1") return configs
	if (enabled.includes("gerrit")) {
		const base = origin(env.GERRIT_BASE_URL)
		const user = env.GERRIT_USER
		const pass = env.GERRIT_HTTP_PASSWORD
		if (base) configs.gerrit = {
			origin: base,
			...(user && pass && !user.includes(":") ? { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` } : {}),
		}
	}
	if (enabled.includes("bitbucket")) {
		const base = origin(env.BITBUCKET_HOST)
		const token = env.BITBUCKET_TOKEN
		if (base) configs.bitbucket = { origin: base, ...(token && /^[\x21-\x7e]+$/.test(token) ? { authorization: `Bearer ${token}` } : {}) }
	}
	return configs
}

export function pushTargets(output: string, origins: Partial<Record<Provider, string>>): ReviewTarget[] {
	const found = new Map<string, ReviewTarget>()
	for (const line of output.slice(-64 * 1024).split(/\r?\n/)) {
		if (!line.startsWith("remote:")) continue
		for (const match of line.matchAll(/https:\/\/[^\s<>"'()]+/g)) {
			try {
				const url = new URL(match[0])
				if (url.username || url.password) continue
				const gerrit = /^\/c\/(.+)\/\+\/([1-9]\d{0,11})(?:\/|$)/.exec(url.pathname)
				const bitbucket = /^\/(projects|users)\/([^/]+)\/repos\/([^/]+)\/pull-requests(?:\/([1-9]\d{0,11}))?\/?$/.exec(url.pathname)
				if (url.origin === origins.gerrit && gerrit) {
					const target: ReviewTarget = { provider: "gerrit", project: decodeURIComponent(gerrit[1]), id: gerrit[2] }
					found.set(JSON.stringify(target), target)
				}
				if (url.origin === origins.bitbucket && bitbucket) {
					const [, kind, owner, slug, id] = bitbucket
					const branch = url.searchParams.get("sourceBranch")?.replace(/^refs\/heads\//, "")
					if (!id && !branch) continue
					const target: ReviewTarget = { provider: "bitbucket", project: (kind === "users" ? "~" : "") + decodeURIComponent(owner), repo: decodeURIComponent(slug), ...(id ? { id } : {}), ...(branch ? { branch } : {}) }
					found.set(JSON.stringify(target), target)
				}
			} catch { /* ignore malformed evidence */ }
		}
	}
	return [...found.values()].slice(-20)
}

class ReviewFailure extends Error {
	constructor(readonly kind: ErrorKind, readonly retryAt?: number) { super(kind) }
}

const record = (value: unknown): Record<string, unknown> => {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewFailure("partial")
	return value as Record<string, unknown>
}
const maybeRecord = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
const list = (value: unknown) => Array.isArray(value) ? value : []
const text = (value: unknown) => typeof value === "string" ? value : undefined
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
const sha = (value: unknown) => typeof value === "string" && /^[0-9a-f]{40,64}$/i.test(value) ? value : undefined
const number = (value: string | undefined) => !!value && /^[1-9]\d{0,11}$/.test(value)
const segment = (value: string | undefined): value is string => !!value && /^~?[a-z0-9_.-]{1,100}$/i.test(value) && value !== "." && value !== ".."
const preview = (value: unknown) => display(text(value) ?? "", true).slice(0, 220)

function requirement(reqs: Record<string, unknown>[], name: RegExp): Check {
	const relevant = reqs.filter((req) => name.test(text(req.name) ?? ""))
	if (relevant.some((req) => req.status === "UNSATISFIED" || req.status === "ERROR")) return "fail"
	if (relevant.length && relevant.every((req) => req.status === "SATISFIED")) return "pass"
	return "unknown"
}

const POLL_MS = 300_000
type Get = (path: string) => Promise<unknown>

async function gerrit(get: Get, base: string, target: ReviewTarget, now: () => number): Promise<Review> {
	const id = target.id
	if (!id || !number(id) && !/^I[0-9a-f]{40}$/i.test(id)) throw new ReviewFailure("invalid")
	const options = new URLSearchParams()
	for (const option of ["CURRENT_REVISION", "DETAILED_LABELS", "MESSAGES", "SUBMIT_REQUIREMENTS", "SUBMITTABLE"]) options.append("o", option)
	const load = async () => {
		if (number(id)) return record(await get(`/a/changes/${id}?${options}`))
		const query = new URLSearchParams(options)
		query.set("q", `change:${id}`)
		query.set("n", "10")
		const matches = list(await get(`/a/changes/?${query}`)).map(record)
		const changes = matches.filter((change) => !target.project || change.project === target.project)
		if (!changes.length) throw new ReviewFailure("not-found")
		if (changes.length !== 1 || matches.some((change) => change._more_changes)) throw new ReviewFailure("partial")
		return changes[0]
	}
	const change = await load()
	const project = text(change.project)
	const changeNumber = integer(change._number)
	const revision = sha(change.current_revision)
	const state = change.status === "NEW" ? "open" : change.status === "MERGED" ? "merged" : change.status === "ABANDONED" ? "abandoned" : undefined
	if (!project || project.length > 300 || !changeNumber || !state || target.project && target.project !== project) throw new ReviewFailure("partial")
	const patchset = integer(change.current_revision_number) ?? integer(maybeRecord(maybeRecord(change.revisions)[revision ?? ""])._number)
	const reqs = list(change.submit_requirements).map(record)
	const labels = maybeRecord(change.labels)
	const vote = (key: string): Check => {
		const label = maybeRecord(labels[key])
		return label.rejected ? "fail" : label.approved ? "pass" : "unknown"
	}
	let ci = requirement(reqs, /^(ci|verified|build)$/i)
	if (ci === "unknown") ci = vote("Verified")
	let gate = requirement(reqs, /sonar|quality.gate/i)
	let inferred = false
	if (gate === "unknown" && patchset) {
		const messages = list(change.messages).map(record).filter((message) => message._revision_number === patchset)
		const match = messages.reverse().map((message) => /quality gate.{0,30}\b(passed|success|failed|error)\b/i.exec(text(message.message) ?? ""))
			.find(Boolean)
		if (match) {
			gate = /pass|success/i.test(match[1]) ? "pass" : "fail"
			inferred = true
		}
	}
	const approval = vote("Code-Review")
	const unresolved = integer(change.unresolved_comment_count)
	let threads: string[] = []
	let partial = !revision || unresolved === undefined || !Array.isArray(change.submit_requirements)
	if (state === "open" && revision && unresolved) {
		try {
			const comments = record(await get(`/a/changes/${changeNumber}/revisions/${revision}/comments`))
			const all = Object.entries(comments).flatMap(([file, values]) => list(values).map((item) => ({ file, comment: record(item) })))
			const parents = new Set(all.map(({ comment }) => comment.in_reply_to))
			threads = all.filter(({ comment }) => comment.unresolved && !parents.has(comment.id)).sort((a, b) =>
				String(b.comment.updated ?? "").localeCompare(String(a.comment.updated ?? "")))
				.slice(0, 2).map(({ file, comment }) => `${preview(file)}: ${preview(comment.message)}`.slice(0, 500))
		} catch (error) {
			if (error instanceof ReviewFailure && error.kind === "rate-limit") throw error
			partial = true
		}
		const current = await load()
		if (current.current_revision !== revision || current.updated !== change.updated) throw new ReviewFailure("partial")
	}
	const observedAt = now()
	return { provider: "gerrit", origin: base, project, repo: "", id: String(changeNumber), state,
		...(revision ? { revision } : {}), ...(patchset ? { patchset } : {}), observedAt, expiresAt: observedAt + POLL_MS + 30_000,
		ci, gate, approval, ...(unresolved === undefined ? {} : { unresolved }), partial, inferred, threads,
		mergeable: change.submittable === true && reqs.every((req) => ["SATISFIED", "NOT_APPLICABLE", "OVERRIDDEN"].includes(String(req.status))),
		blockers: reqs.filter((req) => req.status === "UNSATISFIED").slice(0, 3).map((req) => preview(req.name)),
		url: `${base}/c/${project.split("/").map(encodeURIComponent).join("/")}/+/${changeNumber}`,
	}
}

async function pages(get: Get, path: string, max = 3) {
	const values: Record<string, unknown>[] = []
	let start = 0
	for (let page = 0; page < max; page++) {
		const response = record(await get(`${path}${path.includes("?") ? "&" : "?"}limit=50&start=${start}`))
		if (!Array.isArray(response.values)) throw new ReviewFailure("partial")
		values.push(...response.values.slice(0, 50).map(record))
		if (response.isLastPage === true && response.values.length <= 50) return { values, partial: false }
		const next = integer(response.nextPageStart)
		if (next === undefined || next <= start) break
		start = next
	}
	return { values, partial: true }
}

function buildStatus(names: Record<string, unknown>[]): Check {
	if (names.some((build) => build.state === "FAILED" || build.state === "CANCELLED")) return "fail"
	if (names.some((build) => build.state === "INPROGRESS")) return "run"
	if (names.length && names.every((build) => build.state === "SUCCESSFUL")) return "pass"
	return "unknown"
}

async function bitbucket(get: Get, base: string, target: ReviewTarget, now: () => number): Promise<Review> {
	const { project, repo, branch } = target
	if (!segment(project) || !segment(repo) || target.id && !number(target.id) ||
		!target.id && (!branch || branch.length > 500 || /[\p{Cc}]/u.test(branch))) throw new ReviewFailure("invalid")
	const api = `/rest/api/1.0/projects/${encodeURIComponent(project)}/repos/${encodeURIComponent(repo)}/pull-requests`
	const web = project.startsWith("~") ? `/users/${encodeURIComponent(project.slice(1))}` : `/projects/${encodeURIComponent(project)}`
	const url = `${base}${web}/repos/${encodeURIComponent(repo)}/pull-requests`
	let id = target.id
	if (!id) {
		const query = new URLSearchParams({ at: `refs/heads/${branch}`, direction: "OUTGOING", state: "OPEN", order: "NEWEST" })
		const found = await pages(get, `${api}?${query}`)
		const matches = found.values.filter((pr) => maybeRecord(pr.fromRef).id === `refs/heads/${branch}`)
		if (matches.length > 1 || found.partial) throw new ReviewFailure("partial")
		const chosen = integer(matches[0]?.id)
		id = chosen ? String(chosen) : undefined
		if (!id) {
			const observedAt = now()
			return { provider: "bitbucket", origin: base, project, repo, id: `branch:${branch}`, state: "absent", observedAt,
				expiresAt: observedAt + POLL_MS + 30_000, ci: "unknown", gate: "unknown", approval: "unknown",
				partial: false, mergeable: false, inferred: false, blockers: [], threads: [], url }
		}
	}
	const pull = record(await get(`${api}/${id}`))
	const revision = sha(maybeRecord(pull.fromRef).latestCommit)
	const targetRevision = sha(maybeRecord(pull.toRef).latestCommit)
	const state = pull.state === "OPEN" ? "open" : pull.state === "MERGED" ? "merged" : pull.state === "DECLINED" ? "declined" : undefined
	if (!state || String(pull.id) !== id) throw new ReviewFailure("partial")
	let ci: Check = "unknown", gate: Check = "unknown", approval: Check = "unknown"
	let mergeable = false, partial = !revision, unresolved: number | undefined
	let blockers: string[] = [], threads: string[] = []
	if (state === "open" && revision) {
		const activity = await pages(get, `${api}/${id}/activities`)
		const merge = record(await get(`${api}/${id}/merge`))
		const builds = await pages(get, `/rest/build-status/1.0/commits/${revision}`)
		const latest = record(await get(`${api}/${id}`))
		if (latest.version !== pull.version || latest.updatedDate !== pull.updatedDate ||
			maybeRecord(latest.fromRef).latestCommit !== revision || maybeRecord(latest.toRef).latestCommit !== targetRevision) throw new ReviewFailure("partial")
		const tasks = new Map<number, Record<string, unknown>>()
		for (const { comment: value } of activity.values) {
			const comment = maybeRecord(value)
			const task = integer(comment.id)
			if (task !== undefined && !tasks.has(task)) tasks.set(task, comment)
		}
		const openTasks = [...tasks.values()].filter((task) => task.severity === "BLOCKER" && task.state === "OPEN")
		unresolved = openTasks.length
		threads = openTasks.slice(0, 2).map((task) => preview(task.text))
		blockers = list(merge.vetoes).slice(0, 3).map((veto) => preview(maybeRecord(veto).summaryMessage))
		const reviewers = list(pull.reviewers).map(record)
		approval = reviewers.some((reviewer) => reviewer.status === "NEEDS_WORK") ? "fail" :
			reviewers.length && reviewers.every((reviewer) => reviewer.approved === true && reviewer.lastReviewedCommit === revision) ? "pass" : "unknown"
		ci = buildStatus(builds.values.filter((build) => !/^sonar|quality.gate/i.test(text(build.key) ?? "")))
		gate = buildStatus(builds.values.filter((build) => /^(sonar|quality.gate)/i.test(text(build.key) ?? "")))
		mergeable = merge.canMerge === true && merge.conflicted === false && Array.isArray(merge.vetoes) && merge.vetoes.length === 0
		partial ||= activity.partial || builds.partial || !targetRevision || integer(pull.version) === undefined
	}
	const observedAt = now()
	return { provider: "bitbucket", origin: base, project, repo, id, state, ...(revision ? { revision } : {}), observedAt,
		expiresAt: observedAt + POLL_MS + 30_000, ci, gate, approval, ...(unresolved === undefined ? {} : { unresolved }),
		partial, mergeable, inferred: false, blockers, threads, url: `${url}/${id}/overview` }
}

let inFlight = 0

export class ReviewService {
	private running = new Map<string, Promise<ReviewResult>>()
	private cached = new Map<string, { due: number; failures: number; result: ReviewResult }>()

	constructor(
		private settings: Partial<Record<Provider, Settings>>,
		private request: (url: URL, options: RequestInit) => Promise<Response> = fetch,
		private now = Date.now,
		private lifetime = new AbortController().signal,
	) {}

	origins() {
		return Object.fromEntries(Object.entries(this.settings).map(([key, value]) => [key, value.origin])) as Partial<Record<Provider, string>>
	}

	async read(target: ReviewTarget, signal: AbortSignal): Promise<ReviewResult> {
		const config = this.settings[target.provider]
		if (!config) return { error: "unconfigured" }
		if (!config.authorization) return { error: "auth" }
		const key = JSON.stringify([target.provider, config.origin, target.project, target.repo, target.id, target.branch])
		const active = this.running.get(key)
		if (active) return this.wait(active, signal)
		const previous = this.cached.get(key)
		if (previous && this.now() < previous.due) return previous.result
		if (inFlight >= 2) return { error: "rate-limit", retryAt: this.now() + 60_000 }
		inFlight++
		const get: Get = async (path) => {
			const url = new URL(path, config.origin)
			if (url.origin !== config.origin || url.username || url.password) throw new ReviewFailure("invalid")
			const response = await this.request(url, {
				method: "GET", redirect: "error", headers: { accept: "application/json", authorization: config.authorization! },
				signal: AbortSignal.any([this.lifetime, AbortSignal.timeout(5000)]),
			})
			if (!response.ok) {
				void response.body?.cancel().catch(() => {})
				if (response.status === 429 || response.status === 503 && response.headers.has("retry-after")) {
					const value = response.headers.get("retry-after")
					const retry = value && /^\d+$/.test(value) ? this.now() + Number(value) * 1000 : Date.parse(value ?? "")
					throw new ReviewFailure("rate-limit", Number.isFinite(retry) ? retry : undefined)
				}
				throw new ReviewFailure(response.status === 401 || response.status === 403 ? "auth" : response.status === 404 ? "not-found" : "unreachable")
			}
			const reader = response.body?.getReader()
			if (!reader) throw new ReviewFailure("partial")
			try {
				const decoder = new TextDecoder()
				let body = "", size = 0
				for (;;) {
					const chunk = await reader.read()
					if (chunk.done) break
					size += chunk.value.byteLength
					if (size > 1024 * 1024) throw new ReviewFailure("partial")
					body += decoder.decode(chunk.value, { stream: true })
				}
				body += decoder.decode()
				return JSON.parse(body.replace(/^\)\]\}'\r?\n/, ""))
			} finally { void reader.cancel().catch(() => {}) }
		}
		const request = (async (): Promise<ReviewResult> => {
			let result: ReviewResult
			try {
				const adapter = target.provider === "gerrit" ? gerrit : bitbucket
				result = { review: await adapter(get, config.origin, target, this.now) }
			} catch (error) {
				result = error instanceof ReviewFailure
					? { error: error.kind, ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }) }
					: { error: "unreachable" }
			}
			if (this.lifetime.aborted) return result
			const failures = "error" in result ? (previous?.failures ?? 0) + 1 : 0
			const backoff = failures ? POLL_MS * 2 ** Math.min(failures - 1, 2) + Math.floor(Math.random() * 5000) : POLL_MS
			this.cached.set(key, { due: Math.max(this.now() + backoff, "retryAt" in result ? result.retryAt ?? 0 : 0), failures, result })
			if (this.cached.size > 20) this.cached.delete(this.cached.keys().next().value!)
			return result
		})().finally(() => { inFlight--; this.running.delete(key) })
		this.running.set(key, request)
		return this.wait(request, signal)
	}

	private wait(request: Promise<ReviewResult>, signal: AbortSignal): Promise<ReviewResult> {
		if (signal.aborted) return Promise.resolve({ error: "unreachable" })
		return new Promise((resolve) => {
			const cancel = () => resolve({ error: "unreachable" })
			signal.addEventListener("abort", cancel, { once: true })
			void request.then(resolve).finally(() => signal.removeEventListener("abort", cancel))
		})
	}
}
// last modified by AI tools on 2026-12-16

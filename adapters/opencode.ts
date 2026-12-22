import type { OpenCodeEvent, SessionMessageInfo } from "@opencode/client"
import type { Context } from "@opencode/plugin/tui/context"
import { createSignal } from "solid-js"
import { isAbsolute, relative, resolve } from "node:path"
import type { Local } from "../git-service.ts"
import { checkCommand, patchPaths } from "../nimbus-model.ts"
import { initialExecution, transition, type Execution, type Pending, type Transition } from "../state.ts"
import { mergeIntervals, natural, tokens, tree, turnBuckets, type Agent, type Interval, type Metric, type ToolRecord } from "../model.ts"
import { nextAction, pushTargets, reviewKey, type Provider, type Review, type ReviewResult, type ReviewTarget } from "../review-service.ts"
import { decoded, UltronRpc } from "../rpc.ts"
import type { QuotaWindow } from "../quota.ts"
import { parseOpenCodeLimits } from "../quota.ts"

export const defaults = {
	motion: "subtle" as "off" | "subtle" | "full",
	sprite: "auto" as "auto" | "show" | "hide",
	density: "auto" as "auto" | "full" | "compact",
	color: "auto" as "auto" | "mono",
	glyph: "unicode" as "unicode" | "ascii",
	theme: "auto" as "auto" | "charcoal" | "gruvbox",
	autoThemeMigrated: false,
	sections: true, footer: true, notifications: false,
	notifyThreads: true, notifyBuild: true, notifyReview: true, notifyGate: true,
	agentsCollapsed: false,
}
export type Preferences = typeof defaults
type MessageModel = { providerID: string; id: string }
type History = { metrics: Metric[]; partial: boolean; segments: Interval[]; tools: ToolRecord[]; context?: { used: number; limit: number; compactions: number; at: number; stale?: boolean }; requested?: MessageModel; lastAt?: number; age: number; stale?: boolean }
type LocalOK = Extract<Local, { state: "ok" }>
type LocalState = { current?: LocalOK; error?: string; stale?: string; nextDue: number }
type CheckRecord = { label: string; state: "PASS" | "FAIL" | "UNKNOWN" | "RUN"; at: number; root?: string; revision?: string; fingerprint?: string; session: string }
type ShellCheck = CheckRecord & { directory: string }
type Tracking = { target: ReviewTarget; addedAt: number; origin: string }
type ReviewCard = { key: string; result: ReviewResult; last?: Review; nextDue: number }
type Observation = { path: string; session: string; at: number }
type RequestEvent = { request: Pending; present: boolean; at: number }

const familyCap = 30
const reviewInterval = 300_000
const day = 86_400_000
const localInterval = 30_000

function blockerPriority(action: string) {
	if (action === "FAIL · Fix the build") return 0
	if (action.startsWith("FAIL")) return 1
	if (action.startsWith("Changes requested")) return 2
	if (action.startsWith("Reply")) return 3
	if (action.startsWith("Resolve")) return 4
	return 5
}

function bounded<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
	map.delete(key)
	map.set(key, value)
	if (map.size > max) map.delete(map.keys().next().value!)
}

function normalize(event: OpenCodeEvent): Transition | undefined {
	if (!("durable" in event) || !("created" in event)) return
	const base = { seq: Number(event.durable.seq), at: event.created }
	if (!Number.isSafeInteger(base.seq)) return
	switch (event.type) {
		case "session.execution.started": return { ...base, kind: "start" }
		case "session.execution.succeeded": return { ...base, kind: "success" }
		case "session.execution.failed": return { ...base, kind: "failed" }
		case "session.execution.interrupted": return { ...base, kind: "stop" }
		case "session.tool.input.started": return { ...base, kind: "tool-start", id: event.data.id, name: event.data.name }
		case "session.tool.success": return { ...base, kind: "tool-done", id: event.data.id }
		case "session.tool.failed": return { ...base, kind: "tool-failed", id: event.data.id }
		case "session.step.failed": return { ...base, kind: "step-failed" }
	}
}

function requestEvent(event: OpenCodeEvent): RequestEvent | undefined {
	switch (event.type) {
		case "permission.asked": return { present: true, at: event.created, request: { kind: "Permission", id: event.data.id, session: event.data.sessionID, label: event.data.action.slice(0, 120) } }
		case "permission.replied": return { present: false, at: event.created, request: { kind: "Permission", id: event.data.requestID, session: event.data.sessionID, label: "" } }
		case "form.created": return { present: true, at: event.created, request: { kind: "Question", id: event.data.form.id, session: event.data.form.sessionID, label: event.data.form.title.slice(0, 120) } }
		case "form.replied":
		case "form.cancelled": return { present: false, at: event.created, request: { kind: "Question", id: event.data.id, session: event.data.sessionID, label: "" } }
	}
}

function toolPaths(message: SessionMessageInfo, directory: string): Observation[] {
	if (message.type !== "assistant") return []
	return message.content.flatMap((part) => {
		if (part.type !== "tool" || part.state.status !== "completed" || !part.executed || !part.time.completed) return []
		const input = part.state.input
		const filenames = part.name === "patch" || part.name === "apply_patch"
			? typeof input.patchText === "string" ? patchPaths(input.patchText) : typeof input.patch === "string" ? patchPaths(input.patch) : []
			: /^(edit|write)$/.test(part.name) && typeof (input.filePath ?? input.path) === "string" ? [String(input.filePath ?? input.path)] : []
		const base = typeof input.workdir === "string" && isAbsolute(input.workdir) ? input.workdir : directory
		return filenames.filter((file) => file.length <= 4096 && !file.includes("\0"))
			.map((file) => ({ path: resolve(base, file), session: "", at: part.time.completed! }))
	})
}

function trackKey(target: ReviewTarget) {
	return JSON.stringify([target.provider, target.project, target.repo, target.id || target.branch])
}

const gitPush = /^git (?:-C [\w./-]+ )?push(?: [\w./=:+@%-]+)*$/u

export class Host {
	readonly tick = createSignal(Date.now())
	readonly animation = createSignal(Date.now())
	readonly change = createSignal(0)
	private sessions = new Map<string, Execution>()
	private compacting = new Set<string>()
	private retryAt = new Map<string, number>()
	private agentContext = new Map<string, number>()
	private requests = new Map<string, RequestEvent>()
	private boots = new Map<string, number>()
	private history = new Map<string, History>()
	private pendingHistory = new Set<string>()
	private historyDue = new Map<string, number>()
	private local: LocalState = { nextDue: 0 }
	private localPending = false
	private localEpoch = 0
	private localLastAttempt = 0
	private clock: ReturnType<typeof setTimeout> | undefined
	private lastTick = 0
	private session?: string
	private location?: string
	private epoch = new AbortController()
	private stopEvents: () => void
	private views = 0
	private faces = 0
	private origins: Partial<Record<Provider, string>> = {}
	private loadedOrigins = false
	private reviews = new Map<string, ReviewCard>()
	private reviewPending = false
	private reviewLastRefresh = 0
	private usageLimits: QuotaWindow[] = []
	private quotaObserved = new Map<QuotaWindow["provider"], number>()
	private quotaFailed = new Set<QuotaWindow["provider"]>()
	private usageDue = 0
	private usagePending = false
	private operations = new Map<string, ShellCheck>()
	private observations = new Map<string, Observation>()
	private candidates = new Map<string, Set<string>>()
	private latestCheck?: CheckRecord
	private inputKnown = new Set<string>()
	private reconcileDue = 0
	private reconcileGeneration = 0
	private returning = new Map<string, { session: string; panel?: string }>()
	private selection = new Map<string, string>()
	private readonly checks
	private readonly tracking
	private readonly choices
	readonly preferences
	readonly reducedMotion: boolean
	readonly mono: boolean

	constructor(readonly ctx: Context) {
		this.preferences = ctx.storage.store("preferences", { initial: defaults })
		if (!this.preferences[0].autoThemeMigrated) {
			void this.preferences[1]((draft) => {
				if (draft.theme === "charcoal") draft.theme = "auto"
				draft.autoThemeMigrated = true
			}).catch(() => {})
		}
		this.checks = ctx.storage.store("checks", { initial: { records: [] as CheckRecord[] } })
		this.tracking = ctx.storage.store("reviews", { initial: { items: [] as Tracking[] } })
		this.choices = ctx.storage.store("workspaces", { initial: {
			bySession: {} as Record<string, string>,
			origins: {} as Record<string, string>,
		} })
		this.reducedMotion = ctx.options.reducedMotion === true || process.env.ULTRON_REDUCED_MOTION === "1"
		this.mono = !!process.env.NO_COLOR || ctx.options.monochrome === true
		this.stopEvents = ctx.data.listen(({ details }) => this.onEvent(details))
	}

	private touch() { this.change[1]((version) => version + 1) }

	get motion() { return this.reducedMotion ? "off" : this.preferences[0].motion }

	mountView() {
		this.views++
		this.schedule()
		return () => { this.views = Math.max(0, this.views - 1) }
	}

	mountFace() {
		this.faces++
		this.schedule()
		return () => { this.faces = Math.max(0, this.faces - 1) }
	}

	mountAgentContext(ids: readonly string[]) {
		const owned = new Set(ids.slice(0, 5))
		for (const id of owned) {
			const readers = this.agentContext.get(id) ?? 0
			if (!readers && !this.history.get(id)?.context && id !== this.session) this.historyDue.delete(id)
			this.agentContext.set(id, readers + 1)
		}
		this.schedule()
		return () => {
			for (const id of owned) {
				const remaining = (this.agentContext.get(id) ?? 0) - 1
				if (remaining <= 0) this.agentContext.delete(id)
				else this.agentContext.set(id, remaining)
			}
			owned.clear()
		}
	}

	dispose() {
		this.stopEvents()
		this.epoch.abort()
		clearTimeout(this.clock)
	}

	current() {
		const route = this.ctx.ui.router.current()
		return route.type === "session" ? route.sessionID : undefined
	}

	switch(session: string | undefined, directory?: string) {
		if (session === this.session && directory === this.location) return
		const previous = this.session
		this.epoch.abort()
		this.epoch = new AbortController()
		this.session = session
		this.location = directory
		this.local = { nextDue: 0 }
		this.localEpoch++
		this.localPending = false
		this.localLastAttempt = 0
		this.loadedOrigins = false
		this.origins = {}
		this.reviews.clear()
		this.reviewPending = false
		this.reviewLastRefresh = 0
		this.usageDue = 0
		this.usagePending = false
		this.inputKnown.clear()
		this.reconcileGeneration++
		this.reconcileDue = 0
		this.latestCheck = undefined
		this.pendingHistory.clear()
		if (session && !this.boots.has(session)) bounded(this.boots, session, Date.now(), 64)
		if (previous !== session) this.operations.clear()
		this.touch()
		this.schedule()
	}

	directory(id: string) {
		const info = this.ctx.data.session.get(id)
		const directory = info?.location.directory ?? this.ctx.location?.directory
		const selected = this.choices[0].bySession[id]
		const origin = this.choices[0].origins?.[id]
		// Old choices have no origin; only retain them within the current workspace.
		if (selected && directory && (origin ? origin === directory : inside(directory, selected))) return selected
		return directory
	}

	boot(id: string, now: number) {
		this.change[0]()
		const born = this.boots.get(id)
		return born === undefined ? 1 : Math.min(1, Math.max(0, (now - born) / 1800))
	}

	async choose(id: string, directory: string) {
		const origin = this.ctx.data.session.get(id)?.location.directory ?? this.ctx.location?.directory
		await this.choices[1]((draft) => {
			delete draft.bySession[id]
			draft.bySession[id] = directory
			draft.origins ??= {}
			if (origin) draft.origins[id] = origin
			else delete draft.origins[id]
			for (const key of Object.keys(draft.bySession).slice(0, -64)) {
				delete draft.bySession[key]
				delete draft.origins[key]
			}
		})
		if (id === this.session) this.switch(id, this.directory(id))
	}

	repoCandidates(id: string): string[] {
		this.change[0]()
		return [...new Set(this.family(id).flatMap((item) => [...(this.candidates.get(item) ?? [])]))].slice(0, 30)
	}

	private candidate(id: string, directory: string) {
		if (!isAbsolute(directory) || directory.length > 4096) return
		const paths = new Set(this.candidates.get(id) ?? [])
		paths.add(directory)
		bounded(this.candidates, id, new Set([...paths].slice(-30)), 64)
	}

	private family(id: string) {
		return [...new Set([id, ...this.ctx.data.session.family(id)])]
	}

	private activeFamily() {
		if (!this.session) return []
		const id = this.session
		return this.family(id).sort((a, b) => Number(b === id) - Number(a === id) ||
			Number(this.ctx.data.session.status(b) === "running") - Number(this.ctx.data.session.status(a) === "running") ||
			(this.ctx.data.session.get(b)?.time.updated ?? 0) - (this.ctx.data.session.get(a)?.time.updated ?? 0) || a.localeCompare(b)).slice(0, familyCap)
	}

	private reconcile(signal: AbortSignal) {
		const started = Date.now()
		const generation = ++this.reconcileGeneration
		this.reconcileDue = started + 30_000
		const current = () => !signal.aborted && generation === this.reconcileGeneration
		const ids = this.activeFamily()
		void (async () => {
			for (let offset = 0; offset < ids.length && current(); offset += 4) {
				await Promise.allSettled(ids.slice(offset, offset + 4).map(async (id) => {
					await this.ctx.data.session.sync(id)
					if (!current()) return
					const execution = this.sessions.get(id)
					const info = this.ctx.data.session.get(id)
					if (execution && execution.updatedAt < started) {
						this.sessions.set(id, { ...execution, running: undefined, outcome: undefined, tools: new Map(), faultUntil: undefined })
					}
					try {
						const location = info?.location
						await Promise.all([this.ctx.data.session.permission.sync(id), this.ctx.data.session.form.sync(id, location)])
						if (!current()) return
						this.inputKnown.add(id)
						for (const [key, item] of this.requests) {
							if (item.request.session === id && item.at < started) this.requests.delete(key)
						}
					} catch {
						if (current()) this.inputKnown.delete(id)
					}
				}))
				if (current()) this.touch()
			}
		})().catch(() => {})
	}

	pending(id: string) {
		this.change[0]()
		const pending = new Map<string, Pending>()
		const family = this.family(id)
		const prefix = id === this.session ? this.activeFamily() : family.slice(0, familyCap)
		for (const session of prefix) {
			for (const permission of this.ctx.data.session.permission.list(session) ?? []) {
				pending.set(`${session}:Permission:${permission.id}`, { kind: "Permission", id: permission.id, label: permission.action, session })
			}
			for (const form of this.ctx.data.session.form.list(session, this.ctx.data.session.get(session)?.location) ?? []) {
				pending.set(`${session}:Question:${form.id}`, { kind: "Question", id: form.id, label: form.title, session })
			}
		}
		for (const [key, event] of this.requests) {
			if (!prefix.includes(event.request.session)) continue
			if (event.present) pending.set(key, event.request)
			else pending.delete(key)
		}
		const rows = [...pending.values()].map((row) => {
			const event = this.requests.get(`${row.session}:${row.kind}:${row.id}`)
			return event?.present ? { ...row, at: event.at } : row
		})
		return { rows: rows.map((row, index) => ({ row, index })).sort((a, b) =>
			a.row.at === undefined ? b.row.at === undefined ? a.index - b.index : 1 :
				b.row.at === undefined ? -1 : a.row.at - b.row.at || a.index - b.index).map(({ row }) => row),
			known: family.length === prefix.length && prefix.every((entry) => this.inputKnown.has(entry)) }
	}

	private rpcLocation() {
		return (this.session ? this.ctx.data.session.get(this.session)?.location : undefined) ?? this.ctx.location
	}

	private stale(reason: string, invalidateChecks = false) {
		this.localEpoch++
		const now = Date.now()
		this.local = { ...this.local, stale: reason, nextDue: Math.max(this.localLastAttempt + 15_000, Math.min(this.local.nextDue, now + 3000)) }
		if (invalidateChecks) {
			for (const [key, check] of this.operations) this.operations.set(key, { ...check, fingerprint: undefined })
			if (this.latestCheck) this.latestCheck = { ...this.latestCheck, fingerprint: undefined }
		}
		this.touch()
	}

	private onEvent(event: OpenCodeEvent) {
		if (event.type === "server.connected") {
			this.reconcileDue = 0
			this.inputKnown.clear()
			this.reconcileGeneration++
			for (const [id, execution] of this.sessions) this.sessions.set(id, { ...execution, running: undefined, outcome: undefined, tools: new Map(), faultUntil: undefined })
			this.loadedOrigins = false
			this.historyDue.clear()
			this.compacting.clear()
			this.retryAt.clear()
			for (const [key, card] of this.reviews) this.reviews.set(key, { ...card, nextDue: 0, result: { error: "unreachable" } })
			this.stale("reconnecting", true)
			return
		}
		if ("data" in event && event.data && typeof event.data === "object" && "sessionID" in event.data) {
			const data = event.data as { sessionID?: unknown; status?: { type?: string; next?: number } }
			if (typeof data.sessionID === "string") {
				if (event.type === "session.compaction.started") this.compacting.add(data.sessionID)
				if (event.type === "session.compaction.ended" || event.type === "session.compaction.failed") this.compacting.delete(data.sessionID)
				if (event.type === "session.status" && data.status?.type === "retry") {
					if (!this.retryAt.has(data.sessionID)) bounded(this.retryAt, data.sessionID, Date.now(), familyCap)
				} else if (event.type === "session.status" || event.type === "session.execution.succeeded" ||
					event.type === "session.execution.failed" || event.type === "session.execution.interrupted" || event.type === "session.step.started") {
					this.retryAt.delete(data.sessionID)
				}
				if (event.type === "session.execution.interrupted" || event.type === "session.execution.failed")
					this.compacting.delete(data.sessionID)
			}
		}
		const pending = requestEvent(event)
		if (pending) {
			const { session, kind, id } = pending.request
			const key = `${session}:${kind}:${id}`
			const prior = this.requests.get(key)
			if (!prior || pending.at > prior.at || pending.at === prior.at && !pending.present) bounded(this.requests, key, pending, 256)
			this.touch()
		}
		if (event.type === "filesystem.changed") {
			const root = this.local.current?.root
			const location = event.location?.directory
			if (root && location && inside(root, resolve(location, event.data.file))) this.stale("working tree changed", true)
			return
		}
		if (!("data" in event) || !event.data || typeof event.data !== "object" || !("sessionID" in event.data)) return
		const id = (event.data as { sessionID?: unknown }).sessionID
		if (typeof id !== "string" || !this.session || !this.activeFamily().includes(id)) return
		const next = normalize(event)
		const prior = this.sessions.get(id)
		if (next) bounded(this.sessions, id, transition(this.sessions.get(id) ?? initialExecution(), next), 64)
		switch (event.type) {
			case "session.shell.started": {
				const shell = event.data.shell
				const label = checkCommand(shell.command)
				this.candidate(id, shell.cwd)
				if (label) {
					const local = this.local.current
					const relevant = local && !this.local.stale && inside(local.root, shell.cwd) && localInterval + local.observedAt > Date.now()
					const check: ShellCheck = { label, state: "RUN", at: shell.time.started, directory: shell.cwd, session: id,
						...(relevant ? { root: local.root, revision: local.head, fingerprint: local.fingerprint } : {}) }
					bounded(this.operations, shell.id, check, 32)
					this.latestCheck = check
				}
				break
			}
			case "session.shell.ended": {
				const shell = event.data.shell
				const label = checkCommand(shell.command)
				this.candidate(id, shell.cwd)
				if (label) {
					const previous = this.operations.get(shell.id)
					this.operations.delete(shell.id)
					const check: CheckRecord = {
						label, state: shell.status === "exited" && typeof shell.exit === "number" ? shell.exit === 0 ? "PASS" : "FAIL" : "UNKNOWN",
						at: shell.time.completed ?? event.created, session: id,
						...(previous?.root ? { root: previous.root, revision: previous.revision, fingerprint: previous.fingerprint } : {}),
					}
					this.recordCheck(check)
				}
				if (shell.status === "exited" && gitPush.test(shell.command)) {
					for (const target of pushTargets(event.data.output.output, this.origins)) void this.track(target).catch(() => {})
				}
				// The pre-check fingerprint is compared with the next successful
				// scan. Filesystem events during the check clear it via stale().
				this.stale("shell completed")
				break
			}
			case "session.tool.called": {
				if (typeof event.data.input.workdir === "string") this.candidate(id, event.data.input.workdir)
				break
			}
			case "session.step.ended":
			case "session.tool.success":
			case "session.tool.failed":
			case "session.execution.succeeded":
			case "session.execution.interrupted":
			case "session.execution.failed":
				this.historyDue.set(id, Math.min((this.history.get(id)?.age ?? 0) + 2000, Date.now()))
				if (event.type === "session.tool.success") {
					const name = prior?.tools.get(event.data.id)
					if (name && /^(edit|write|apply_patch|patch|shell|bash)$/.test(name)) this.stale("tool completed", true)
				}
				break
		}
		if (next || event.type.startsWith("session.shell") || event.type === "session.status") this.touch()
	}

	private recordCheck(check: CheckRecord) {
		if (!this.latestCheck || check.at >= this.latestCheck.at) this.latestCheck = check
		if (!check.root) return
		void this.checks[1]((draft) => {
			draft.records = [...draft.records.filter((item) => item.root !== check.root && item.at > Date.now() - 90 * day), check].slice(-20)
		}).catch(() => {})
	}

	check(id: string) {
		this.change[0]()
		const local = this.local.current
		const current = this.latestCheck && this.family(id).includes(this.latestCheck.session) ? this.latestCheck : undefined
		const stored = this.checks[0].records.findLast((value) => value.root === local?.root && value.at > Date.now() - 90 * day)
		const item = current ?? stored
		return item ? {
			...item,
			stale: item.state !== "RUN" && (!current || !!this.statusLocal(Date.now()).stale || !item.fingerprint ||
				item.fingerprint !== local?.fingerprint || item.revision !== local?.head || item.root !== local?.root),
		} : undefined
	}

	private animated() {
		return this.motion !== "off" && (this.views > 0 || this.faces > 0)
	}

	private schedule() {
		if (this.clock || this.epoch.signal.aborted) return
		const delay = this.animated() ? (this.motion === "full" ? 50 : 100) : 1000
		this.clock = setTimeout(() => {
			this.clock = undefined
			try { this.run() }
			catch {
				this.local = { ...this.local, error: "scheduler unavailable", stale: "refresh failed" }
				this.touch()
				if (this.session) this.schedule()
			}
		}, delay)
	}

	private run() {
		const session = this.session
		if (this.epoch.signal.aborted || !session) return
		const now = Date.now()
		if (this.animated()) this.animation[1](now)
		if (now - this.lastTick >= 1000) {
			this.lastTick = now
			this.tick[1](now)
		}
		const signal = this.epoch.signal
		if (now >= this.reconcileDue) this.reconcile(signal)
		if (this.views || this.preferences[0].footer || this.agentContext.size) {
			const family = this.activeFamily()
			const next = [...new Set([session, ...this.agentContext.keys(), ...(this.views ? family : [])])]
				.find((id) => now >= (this.historyDue.get(id) ?? 0) && !this.pendingHistory.has(id))
			if (next && this.pendingHistory.size < 2) this.syncHistory(next, now, signal)
		}
		if (this.views && this.location) {
			if (now >= this.local.nextDue && !this.localPending) this.refreshLocal(now, signal)
			if (!this.reviewPending && (!this.loadedOrigins || now - this.reviewLastRefresh >= 15_000)) this.refreshReviews(now, signal)
		}
		if (this.views && now >= this.usageDue && !this.usagePending) this.refreshUsage(now, signal)
		for (const id of this.historyDue.keys()) if (!this.history.has(id) && !this.pendingHistory.has(id) && !this.activeFamily().includes(id)) this.historyDue.delete(id)
		this.schedule()
	}

	private syncHistory(id: string, now: number, signal: AbortSignal) {
		this.pendingHistory.add(id)
		this.historyDue.set(id, now + (this.ctx.data.session.status(id) === "running" ? 5000 : 30_000))
		void (async () => {
			const client = this.ctx.client
			const page = await client.message.list({ sessionID: id, order: "desc", limit: 100 }, { signal })
			const messages = new Map(page.data.map((message) => [message.id, message]))
			let cursor = page.cursor.next
			for (let batch = 1; cursor && batch < 3 && !signal.aborted; batch++) {
				const previous = await client.message.list({ sessionID: id, cursor, limit: Math.min(100, 256 - messages.size) }, { signal })
				for (const message of previous.data) if (!messages.has(message.id)) messages.set(message.id, message)
				if (previous.cursor.next === cursor) break
				cursor = previous.cursor.next
			}
			const needsContext = id === this.session || this.agentContext.has(id)
			const measured = needsContext ? await client.experimental.session.contextUsage({ sessionID: id }, { signal }).catch(() => undefined) : undefined
			if (signal.aborted) return
			const previousContext = this.history.get(id)?.context
			const context = measured?.window.limit ? { used: measured.window.measured, limit: measured.window.limit, compactions: measured.compactionCount, at: now }
				: previousContext && { ...previousContext, stale: needsContext || previousContext.stale }
			const usage = new Map(measured?.steps.slice(-256).map((step) => {
				const sum = tokens(step.input, step.cacheRead, step.cacheWrite, "exclusive")
				return [step.messageID, sum?.total === step.prompt ? sum : undefined]
			}))
			const metrics: Metric[] = []
			const segments: Interval[] = []
			const tools: ToolRecord[] = []
			const recent = [...messages.values()].slice(0, 256).sort((a, b) => b.time.created - a.time.created || b.id.localeCompare(a.id))
			const last = recent.find((message) => message.type === "assistant")
			const directory = this.ctx.data.session.get(id)?.location.directory
			for (const message of recent) {
				if (message.type === "user") metrics.push({ kind: "user", id: message.id, at: message.time.created })
				if (message.type !== "assistant") continue
				metrics.push({ kind: "assistant", id: message.id, at: message.time.created, complete: message.time.completed !== undefined,
					cost: natural(message.cost), prompt: usage.get(message.id),
					output: natural(message.tokens?.output), reasoning: natural(message.tokens?.reasoning),
					firstToken: message.time.firstToken, streamed: message.time.streamed, retry: !!message.retry })
				if (message.time.completed) segments.push({ start: message.time.created, end: message.time.completed })
				for (const part of message.content) {
					if (part.type !== "tool") continue
					const completed = part.state.status === "completed" || part.state.status === "error"
					const rawInput = completed ? part.state.input : undefined
					const input = rawInput && typeof rawInput === "object" ? rawInput as Record<string, unknown> : undefined
					const file = input && typeof (input.filePath ?? input.path) === "string" ? String(input.filePath ?? input.path) : undefined
					tools.push({
						name: part.name,
						outcome: !completed ? "RUN" : part.state.status === "error" ? "FAIL" : "OK",
						at: part.time.created,
						...(part.time.completed ? { duration: Math.max(0, part.time.completed - (part.time.ran ?? part.time.created)) } : {}),
						...(file ? { path: file } : {}),
						kind: /^(read|glob|grep|ls)$/.test(part.name) ? "read" : /^(edit|write|patch|apply_patch)$/.test(part.name) ? "edit" : "other",
						session: id,
					})
				}
				if (directory) {
					for (const observation of toolPaths(message, directory)) {
						const existing = this.observations.get(observation.path)
						if (!existing || observation.at > existing.at || observation.at === existing.at && id.localeCompare(existing.session) > 0) {
							bounded(this.observations, observation.path, { ...observation, session: id }, 256)
						}
					}
				}
			}
			bounded(this.history, id, { metrics, segments: mergeIntervals(segments), tools: tools.slice(-500), age: now, partial: !!cursor,
				...(context ? { context } : {}),
				...(last?.type === "assistant" ? { requested: last.model, lastAt: last.time.created } : {}) }, 32)
			this.touch()
		})().catch(() => {
			if (!signal.aborted) {
				const history = this.history.get(id)
				if (history) this.history.set(id, { ...history, stale: true })
				this.touch()
			}
		}).finally(() => { if (!signal.aborted) this.pendingHistory.delete(id) })
	}

	private refreshLocal(now: number, signal: AbortSignal) {
		if (!this.location) return
		const generation = this.localEpoch
		this.localPending = true
		this.localLastAttempt = now
		this.local = { ...this.local, nextDue: now + localInterval }
		const rpc = this.ctx.client.rpc(UltronRpc)
		void rpc.nimbusLocal({ directory: this.location }, { location: this.rpcLocation(), signal }).then((value) => {
			if (signal.aborted || generation !== this.localEpoch) return
			const result = decoded.local(value)
			if (result.state === "ok" && !result.mixed) this.local = { current: result, nextDue: now + localInterval }
			else if (result.state === "ok") this.local = { current: this.local.current ?? result, stale: "changed during scan", nextDue: now + 15_000 }
			else this.local = { ...this.local, error: result.state, stale: this.local.current ? "refresh failed" : undefined }
			this.touch()
		}).catch(() => {
			if (!signal.aborted && generation === this.localEpoch) {
				this.local = { ...this.local, error: "disconnected", stale: this.local.current ? "RPC unavailable" : undefined }
				this.touch()
			}
		}).finally(() => { if (!signal.aborted) this.localPending = false })
	}

	private refreshUsage(now: number, signal: AbortSignal) {
		this.usagePending = true
		this.usageDue = now + 60_000
		const rpc = this.ctx.client.rpc(UltronRpc)
		void Promise.all([
			rpc.usageLimits({}, { location: this.rpcLocation(), signal }).catch(() => undefined),
			this.ctx.client.experimental.usage.limits({}, { signal }).catch(() => undefined),
		]).then(([codexValue, openCodeValue]) => {
			if (signal.aborted) return
			const update = (provider: QuotaWindow["provider"], source: QuotaWindow[] | undefined) => {
				if (!source) {
					this.quotaFailed.add(provider)
					return
				}
				this.quotaFailed.delete(provider)
				this.quotaObserved.set(provider, now)
				this.usageLimits = [...this.usageLimits.filter((item) => item.provider !== provider), ...source]
			}
			update("Codex CLI", codexValue === undefined ? undefined : decoded.usageLimits(codexValue))
			update("OpenCode", openCodeValue === undefined ? undefined : parseOpenCodeLimits(openCodeValue))
			this.touch()
		}).catch(() => {
			if (!signal.aborted) this.touch()
		}).finally(() => { if (!signal.aborted) this.usagePending = false })
	}

	quotas() {
		this.change[0]()
		return this.usageLimits.slice()
	}

	quotaFreshness(provider: QuotaWindow["provider"], now: number) {
		this.change[0]()
		const at = this.quotaObserved.get(provider)
		return { at, stale: this.quotaFailed.has(provider) || (at !== undefined && now - at > 120_000) }
	}

	statusLocal(now: number) {
		this.change[0]()
		const overdue = this.local.current && now > this.local.current.observedAt + localInterval + 3000
		return { ...this.local, stale: this.local.stale ?? (overdue ? "refresh overdue" : undefined), refreshing: this.localPending }
	}

	async nimbusDiff(path: string) {
		if (!this.location || !this.session || !path || path.includes("\0") || path.startsWith("/")) return { state: "denied" as const }
		const rpc = this.ctx.client.rpc(UltronRpc)
		const signal = this.epoch.signal
		try {
			const value = await rpc.nimbusDiff(
				{ directory: this.directory(this.session) ?? this.location, path },
				{ location: this.rpcLocation(), signal },
			)
			return decoded.diff(value)
		} catch {
			return { state: "git-error" as const }
		}
	}

	attribution(id: string, root: string, file: string) {
		this.change[0]()
		const path = resolve(root, file)
		if (!inside(root, path)) return
		const entry = this.observations.get(path)
		if (!entry || !this.family(id).includes(entry.session)) return
		return { ...entry, label: entry.session === id ? "M" : this.ctx.data.session.get(entry.session)?.agent?.slice(0, 1).toUpperCase() ?? "?" }
	}

	async track(target: ReviewTarget) {
		const origin = this.origins[target.provider]
		if (!origin) return false
		await this.tracking[1]((draft) => {
			const same = (item: Tracking) => item.origin === origin && (trackKey(item.target) === trackKey(target) ||
				item.target.provider === target.provider && item.target.project === target.project && item.target.repo === target.repo &&
				!!target.branch && target.branch === item.target.branch)
			const previous = draft.items.find(same)?.target
			const normalized = { ...previous, ...target }
			draft.items = [...draft.items.filter((item) => !same(item) && item.addedAt > Date.now() - 14 * day),
				{ target: normalized, addedAt: Date.now(), origin }].slice(-20)
		})
		this.reviewLastRefresh = 0
		return true
	}

	reviewProviders() { this.change[0](); return Object.keys(this.origins) as Provider[] }

	private refreshReviews(now: number, signal: AbortSignal, manual = false) {
		this.reviewPending = true
		this.reviewLastRefresh = now
		const rpc = this.ctx.client.rpc(UltronRpc)
		const options = { location: this.rpcLocation(), signal }
		void (async () => {
			if (!this.loadedOrigins) {
				const origins = decoded.origins(await rpc.reviewOrigins({}, options))
				if (signal.aborted) return
				this.origins = origins
				this.loadedOrigins = true
				this.touch()
			}
			const items = this.tracking[0].items.filter((item) =>
				item.addedAt > now - 14 * day && item.origin === this.origins[item.target.provider]).map(({ target }) => target)
			const changeId = this.local.current?.changeId
			if (changeId && this.origins.gerrit && !items.some((item) => item.provider === "gerrit" && item.id === changeId)) {
				items.unshift({ provider: "gerrit", id: changeId })
			}
			const keys = new Set(items.map(trackKey))
			for (const key of this.reviews.keys()) if (!keys.has(key)) this.reviews.delete(key)
			for (const target of items.slice(0, 20)) {
				if (signal.aborted || !this.views) break
				const origin = this.origins[target.provider]
				if (!origin) continue
				const key = trackKey(target)
				const before = this.reviews.get(key)
				if (before && (now < before.nextDue && !manual || !manual && before.last && !["open", "absent"].includes(before.last.state))) continue
				const result = await rpc.nimbusReview({ ...target, origin }, options).then(decoded.review).catch((): ReviewResult => ({ error: "unreachable" }))
				if (signal.aborted) return
				const last = "review" in result ? result.review : before?.last
				this.reviews.set(key, { key: last ? reviewKey(last) : key, result, last,
					nextDue: "retryAt" in result && result.retryAt ? Math.max(now + 60_000, result.retryAt) : now + reviewInterval })
				if (before?.last && "review" in result) this.notify(before.last, result.review, now)
				this.touch()
			}
		})().catch(() => {
			if (!signal.aborted) { this.loadedOrigins = false; this.touch() }
		}).finally(() => { if (!signal.aborted) this.reviewPending = false })
	}

	private notify(previous: Review, current: Review, now: number) {
		const view = this.preferences[0]
		if (!view.notifications || previous.observedAt >= current.observedAt || current.expiresAt <= now) return
		const notice = view.notifyBuild && previous.ci !== current.ci && ["fail", "pass"].includes(current.ci) ? `CI ${current.ci.toUpperCase()}` :
			view.notifyGate && previous.gate !== current.gate && current.gate === "fail" ? "Quality gate FAIL" :
			view.notifyThreads && previous.unresolved !== undefined && current.unresolved !== undefined && current.unresolved > previous.unresolved ? "New open threads" :
			view.notifyReview && previous.state !== current.state && current.state === "merged" ? "Merged" :
			view.notifyReview && previous.approval !== current.approval ? "Approval changed" :
			view.notifyReview && nextAction({ review: current }, now) === "READY" && nextAction({ review: previous }, previous.observedAt) !== "READY" ? "Ready" : undefined
		if (notice) void this.ctx.attention.notify({ title: "Nimbus review", message: notice, notification: { when: "blurred" }, sound: false }).catch(() => {})
	}

	reviewCards(now: number) {
		this.change[0]()
		const cards = [...new Map([...this.reviews.values()].map((card) => [card.key, card])).values()]
		return {
			cards, configured: Object.keys(this.origins).length > 0, checked: this.loadedOrigins, refreshing: this.reviewPending,
			blockers: cards.filter(({ result }) => blockerPriority(nextAction(result, now)) < 5)
				.sort((a, b) => blockerPriority(nextAction(a.result, now)) - blockerPriority(nextAction(b.result, now))),
		}
	}

	refresh() {
		const now = Date.now()
		const signal = this.epoch.signal
		if (this.location && !this.localPending && now - this.localLastAttempt >= 15_000) this.refreshLocal(now, signal)
		if (this.location && !this.reviewPending && now - this.reviewLastRefresh >= 1000) this.refreshReviews(now, signal, true)
		this.touch()
	}

	sessionData(id: string) {
		this.change[0]()
		const info = this.ctx.data.session.get(id)
		const live = this.sessions.get(id)
		const hostRunning = this.ctx.data.session.status(id) === "running"
		const recentEvent = live && live.updatedAt + 2000 > Date.now()
		const running = recentEvent && live.outcome ? false : hostRunning || !!(recentEvent && live.running !== undefined)
		const outcome = running ? undefined : live?.outcome ?? (info?.outcome === "succeeded" ? "OK" : info?.outcome === "failed" ? "FAIL" : info?.outcome === "interrupted" ? "STOP" : undefined)
		const history = this.history.get(id)
		const model = id === this.session ? this.ctx.ui.model.current() : undefined
		const selected = model ? { id: model.modelID, providerID: model.providerID } : info?.model
		const requested = history?.requested
		const turns = turnBuckets(history?.metrics ?? [])
		const measured = history?.metrics.filter((message) => message.kind === "assistant" && message.complete) ?? []
		const chargeObserved = measured.length > 0 && !history?.partial && !history?.stale &&
			measured.every((message) => message.kind === "assistant" && message.cost !== undefined)
		const cost = chargeObserved || (info?.cost ?? 0) > 0 ? natural(info?.cost) : undefined
		const tool = running ? [...(live?.tools.values() ?? [])].at(-1) : undefined
		const metrics = history?.metrics ?? []
		const lastUser = [...metrics].reverse().find((item) => item.kind === "user")
		const turnMetrics = metrics.filter((item) => item.kind === "assistant" && (!lastUser || item.at >= lastUser.at))
		const steps = turnMetrics.filter((item): item is Extract<Metric, { kind: "assistant" }> => item.kind === "assistant")
		const toolRecords = history?.tools ?? []
		const allAssistant = metrics.filter((item): item is Extract<Metric, { kind: "assistant" }> => item.kind === "assistant")
		const completedAt = live?.outcome ? live.updatedAt : info?.time.idle
		return { info, live, running, outcome, tool, requested, selected, history, cost, turns,
			compacting: this.compacting.has(id), ...(this.retryAt.has(id) ? { retryAt: this.retryAt.get(id) } : {}),
			...(completedAt !== undefined ? { completedAt } : {}),
			steps, turnStart: lastUser?.at, toolRecords, analysis: {
				turns: metrics.filter((item) => item.kind === "user").length, steps: allAssistant.length,
				tools: toolRecords.length, failures: toolRecords.filter((item) => item.outcome === "FAIL").length,
				compactions: history?.context?.compactions ?? 0, retries: allAssistant.filter((item) => item.retry).length,
				duration: allAssistant.length ? Math.max(...allAssistant.map((item) => item.streamed ?? item.at)) - Math.min(...allAssistant.map((item) => item.at)) : 0,
			} }
	}

	agents(id: string, now: number) {
		const rootID = this.ctx.data.session.root(id)
		const family = this.family(rootID)
		const nodes = family.slice(0, 256).flatMap((child): Agent[] => {
			const state = this.sessionData(child)
			const info = state.info
			if (!info) return []
			const start = info.time.created
			const end = state.running ? now : info.time.idle ?? info.time.updated
			const segments = [...(state.history?.segments ?? []), ...(state.live?.intervals ?? [])]
			if (state.running) {
				const opened = state.live?.running ?? info.time.busy
				if (opened !== undefined) segments.push({ start: opened, end: now })
			}
			const usage = state.history?.metrics.filter((item) => item.kind === "assistant") ?? []
			const knownTokens = usage.reduce((sum, item) => sum + (item.output ?? 0) + (item.reasoning ?? 0), 0)
			return [{ id: child, parent: info.parentID, name: info.title ?? info.agent ?? "Agent",
				...(info.agent ? { agent: info.agent } : {}), start, end,
				...(state.selected?.id ? { model: state.selected.id } : {}),
				...(state.cost !== undefined ? { cost: state.cost } : {}),
				...(usage.length ? { tokens: knownTokens } : {}),
				state: state.running ? "RUN" : state.outcome ?? "IDLE", segments: mergeIntervals(segments) }]
		})
		return {
			root: nodes.find((node) => node.id === rootID), children: tree(nodes, rootID), total: family.length - 1,
			synced: nodes.filter((node) => this.history.has(node.id)).length, current: id,
		}
	}

	selectPanel(id: string, panel: string, key?: string) {
		const identity = JSON.stringify([id, panel])
		if (key !== undefined) bounded(this.selection, identity, key, 40)
		return this.selection.get(identity)
	}

	goTo(origin: string, target: string, panel?: string) {
		if (origin === target) return
		bounded(this.returning, target, { session: origin, panel }, 20)
		this.ctx.ui.router.navigate({ type: "session", sessionID: target })
	}

	returnTo(id: string) {
		const origin = this.returning.get(id)
		if (!origin) return false
		this.returning.delete(id)
		this.ctx.ui.router.navigate({ type: "session", sessionID: origin.session })
		if (origin.panel) this.ctx.ui.panel.open(origin.panel)
		return true
	}

	hasOrigin(id: string) { return this.returning.has(id) }
}

function inside(root: string, path: string) {
	const name = relative(root, path)
	return name !== ".." && !name.startsWith("../") && !isAbsolute(name)
}
// last modified by AI tools on 2026-12-16

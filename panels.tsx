import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { PanelInput } from "@opencode/plugin/tui/context"
import type { Host } from "./adapters/opencode.ts"
import { Ascii, asciiText, checkText, gitText, Heading, palette, reviewText, Row, summary, topChanges } from "./dashboard.tsx"
import { display } from "./layout.ts"
import { contextHealth, count, duration, healthBar, hotFiles, lane, parallel, speedStats, toolStats } from "./model.ts"
import { quotaTone, remainingPercent, trafficColor } from "./quota.ts"
import { nextAction, type Provider, type ReviewTarget } from "./review-service.ts"
import { ContextRadar } from "./context-radar.tsx"
import { agentEvidence } from "./agent-evidence.ts"

type Detail = { key: string; title: string; lines?: string[]; lineTints?: Array<string | undefined>; session?: string; action?: () => void | Promise<void> }
export type PanelKind = "dashboard" | "timeline" | "model" | "limits" | "context" | "cache" | "workspace" | "reviews" | "status" | "help" | "alerts"
const metricPanels: PanelKind[] = ["model", "limits", "context", "cache"]
type MetricLine = { text: string; tint?: string }
function metricDetail(key: string, title: string, rows: MetricLine[]): Detail {
	return { key, title, lines: rows.map((row) => row.text), lineTints: rows.map((row) => row.tint) }
}
const attentionCursor = new Map<string, string>()
const agentFilters = ["All", "Needs input", "Active"] as const
const inspectorViews = new WeakMap<Host, Map<string, { filter: typeof agentFilters[number]; search: string }>>()

export async function chooseReview(host: Host) {
	const ctx = host.ctx
	const providers = host.reviewProviders()
	if (!providers.length) {
		await ctx.ui.dialog.alert({ title: "Nimbus", message: "Reviews not configured. Local Workspace and Nimbus are available." })
		return
	}
	const provider = await ctx.ui.dialog.select<Provider>({ title: "Review provider", options: providers.map((item) => ({ title: item, value: item })) })
	if (!provider) return
	let target: ReviewTarget | undefined
	if (provider === "gerrit") {
		const input = await ctx.ui.dialog.prompt({ title: "Gerrit change", description: "Number or Change-Id; optional project before a space" })
		if (input === undefined) return
		const parts = input.trim().split(/\s+/)
		const id = parts.pop()!
		const project = parts.join(" ")
		if (/^(?:[1-9]\d{0,11}|I[0-9a-f]{40})$/i.test(id) && project.length <= 300) target = { provider, id, ...(project ? { project } : {}) }
	} else {
		const input = await ctx.ui.dialog.prompt({ title: "Bitbucket review", description: "PROJECT/repository followed by a PR number or source branch" })
		if (input === undefined) return
		const match = /^(~?[\w.-]{1,100})\/([\w.-]{1,100}) +(.{1,500})$/.exec(input.trim())
		if (match) {
			const [, project, repo, value] = match
			target = { provider, project, repo, ...(/^[1-9]\d{0,11}$/.test(value) ? { id: value } : { branch: value }) }
		}
	}
	if (!target) return ctx.ui.toast.show({ message: "Invalid review identifier", variant: "warning" })
	await host.track(target)
	host.refresh()
}

async function chooseRepo(host: Host, id: string) {
	const original = host.ctx.data.session.get(id)?.location.directory
	const candidates = [...new Set([...(original ? [original] : []), ...host.repoCandidates(id)])]
	if (!candidates.length) {
		await host.ctx.ui.dialog.alert({ title: "Choose repository", message: "No repository directories observed for this session." })
		return
	}
	const directory = await host.ctx.ui.dialog.select({
		title: "Choose repository", current: host.directory(id),
		options: candidates.map((path) => ({ title: display(path, true), value: path })),
	})
	if (directory) await host.choose(id, directory)
}

function workspace(host: Host, id: string, now: number): Detail[] {
	const slot = host.statusLocal(now)
	const local = slot.current
	const check = host.check(id)
	const rows: Detail[] = [
		{ key: "choose", title: "Choose repository", lines: [gitText(slot), `Selected: ${host.directory(id) ?? "unknown"}`], action: () => chooseRepo(host, id) },
	]
	if (!local) return rows
	const branch = local.branch ?? (local.detached ? "detached HEAD" : "unborn")
	rows.push({ key: "repo", title: `Repository · ${branch}`, lines: [
		local.root, `HEAD: ${local.head ?? "unborn"}`, `${local.changed} tracked changed · ${local.untracked} untracked · ${local.conflicts} conflicts`,
		`Upstream: ${local.upstream ?? "none observed"}`, `Local upstream comparison: ${local.ahead ?? "?"} ahead, ${local.behind ?? "?"} behind`,
		`Observed ${duration(now - local.observedAt)} ago${slot.stale ? ` · STALE: ${slot.stale}` : ""}`,
		...(local.submodule ? ["This checkout is a submodule."] : []),
		"Submodule working-directory dirt is not scanned; gitlink revisions may appear.",
		...(local.partial ? ["PARTIAL: file or worktree detail cap reached."] : []),
	] })
	rows.push({ key: "check", title: `Local · ${checkText(check, now)}`, lines: check ? [
		`Observed shell result: ${check.state}`, `Session: ${check.session}`, `Revision: ${check.revision ?? "unknown"}`,
		check.fingerprint ? "Worktree fingerprint was observed before this check." : "No matching pre-check worktree fingerprint.",
		...(check.stale ? ["Historical observation; current result is unknown."] : []),
	] : ["No recognized shell check result observed."] })
	rows.push({ key: "trees", title: `Worktrees · ${local.worktreeCount} present`, lines: [
		`${local.otherScanned} noncurrent worktrees scanned (maximum 8)`,
		...local.worktrees.map((entry) => `${entry.path} · ${entry.prunable ? "missing/prunable" : entry.branch ?? "detached"} · ${entry.changed === undefined ? "changes unknown" : `${entry.changed} changed · ${entry.untracked} untracked`}${entry.ahead !== undefined && entry.behind !== undefined ? ` · ${entry.ahead} ahead/${entry.behind} behind vs current HEAD` : ""}`),
	] })
	const ascii = host.preferences[0].glyph === "ascii"
	const top = new Map(topChanges(local, ascii).map((file) => [file.path, file]))
	rows.push({ key: "footer", title: local.footer.eligible ? `Source footers · ${local.footer.passed}/${local.footer.checked} pass` : "Source footers · no eligible files", lines: [
		`${slot.stale ? `STALE: ${slot.stale} · ` : ""}${local.footer.eligible} eligible · ${local.footer.eligible - local.footer.checked} unchecked · ${local.footer.unavailable} unavailable`,
	] })
	const paths = new Set([...local.status.map((entry) => entry.path), ...local.index.map((entry) => entry.path), ...local.work.map((entry) => entry.path)])
	const ordered = [...new Set([...top.keys(), ...paths])]
	for (const path of ordered.slice(0, 300)) {
		const status = local.status.find((entry) => entry.path === path)
		const index = local.index.find((entry) => entry.path === path)
		const work = local.work.find((entry) => entry.path === path)
		const author = host.attribution(id, local.root, path)
		const nums = (change: typeof index) => change?.binary ? "binary; lines unknown" : change ? `+${change.added ?? "?"} -${change.deleted ?? "?"}` : "no measured churn"
		const previous = status?.previous ?? index?.previous ?? work?.previous
		rows.push({
			key: `file:${path}`, title: top.get(path)?.label ?? path, session: author?.session,
			lines: [path, ...(slot.stale ? [`STALE: ${slot.stale} · observed ${duration(now - local.observedAt)} ago`] : []),
				`Status: ${status?.index ?? "?"}${status?.work ?? "?"}${status?.conflict ? " · conflict" : ""}`,
				`INDEX ${nums(index)}`, `WORK ${nums(work)}`, ...(previous ? [`Previous path: ${previous}`] : []),
				author ? `Last observed successful edit: ${author.label} · ${author.session} · ${duration(now - author.at)} ago` : "Last observed edit: unknown",
			],
			action: async () => {
				const diff = await host.nimbusDiff(path)
				const message = diff.state === "ok"
					? [
						"Git working-tree diff (separate from observed agent edit events).",
						diff.partial ? "PARTIAL: output was truncated." : "",
						"STAGED", diff.staged || "(no staged tracked diff)",
						"UNSTAGED", diff.unstaged || "(no unstaged tracked diff)",
					].filter(Boolean).join("\n")
					: `Could not read this file's Git diff: ${diff.state}`
				await host.ctx.ui.dialog.alert({ title: `Workspace diff · ${path}`, message })
			},
		})
	}
	return rows
}

function reviews(host: Host, now: number): Detail[] {
	const data = host.reviewCards(now)
	const rows: Detail[] = [{
		key: "track", title: data.configured ? "Track a review" : data.checked ? "Reviews not configured" : "Review service unavailable",
		lines: [data.refreshing ? "Refresh in progress" : "Press r to refresh; server polling limits apply."],
		action: () => chooseReview(host),
	}]
	for (const { key, last, result } of data.cards) {
		const action = nextAction(result, now)
		const active = "review" in result && result.review.expiresAt > now
		const lines = [action]
		if ("error" in result && result.error === "auth") lines.push("Restore the configured server-side review credentials, then refresh.")
		if ("retryAt" in result && result.retryAt) lines.push(`Provider permits the next attempt in ${duration(result.retryAt - now)}.`)
		if (last) {
			lines.push(
				...(active ? [] : ["Historical observation. Current checks and approval are unknown."]),
				`${last.provider} · ${last.project}${last.repo ? `/${last.repo}` : ""} · ${last.id}`,
				`Revision: ${last.revision ?? "unknown"}${last.patchset ? ` · patchset ${last.patchset}` : ""}`,
				`CI ${last.ci.toUpperCase()} · Gate ${last.gate.toUpperCase()}${last.inferred ? " (inferred)" : ""} · Approval ${last.approval.toUpperCase()}`,
				`Open ${last.provider === "bitbucket" ? "blocking tasks" : "threads"}: ${last.unresolved ?? "unknown"}${last.partial ? " (partial evidence)" : ""}`,
				`Age: ${duration(now - last.observedAt)}`,
				...last.blockers.map((reason) => `Blocker: ${reason}`), ...last.threads,
				`Evidence URL: ${last.url}`,
			)
		}
		rows.push({ key, title: reviewText({ key, last, result, nextDue: now }, now), lines })
	}
	return rows
}

const help = [
	"Palette: Ultron Dashboard, Agent Timeline, Workspace, Reviews, Model Details, Limits, Context, Cache, Status, View Settings, Refresh, Alerts, Help.",
	"Panel: Up/Down select; Home/End jump; Page Up/Down page; Right opens details, Left returns; Enter performs selected action.",
	"r refreshes, ? opens help, f changes panel presentation, Escape returns to the host prompt.",
	"Metric panels: m Model, l Limits, c Context, k Cache. Cache age is not an expiry countdown.",
	"Agent states: RUN running, OK completed, FAIL failed, STOP interrupted, IDLE no active execution.",
	"WAIT means a pending host permission or question. Answer in the host prompt.",
	"Unknown is unobserved; stale is historical; partial means the source was bounded or incomplete.",
	"INDEX means staged; WORK means unstaged. Churn is added/deleted lines; binary and untracked line counts are unknown.",
	"The host owns Context and MCP. Use /ultron-status for plain text.",
]

export function details(host: Host, id: string, kind: PanelKind, now: number): Detail[] {
	const data = summary(host, id, now, false)
	switch (kind) {
		case "workspace": return workspace(host, id, now)
		case "reviews": return reviews(host, now)
		case "help": return [{ key: "help", title: "Keyboard and labels", lines: help }]
		case "alerts": return [
			...data.pending.rows.map((entry) => ({ key: `${entry.session}:${entry.kind}:${entry.id}`, title: `${entry.kind} · ${entry.label}`, session: entry.session, lines: [`Session: ${entry.session}`, "Respond using the host prompt."] })),
			...(!data.session.running && data.session.outcome === "FAIL" ? [{ key: "exec-fail", title: "FAIL · Execution failed" }] : []),
			...(data.session.live?.previousFailure ? [{ key: "past-fail", title: "Previous execution failed", lines: [`Observed ${duration(now - data.session.live.previousFailure)} ago`] }] : []),
			...(data.session.running && (data.session.live?.faultUntil ?? 0) > now ? [{ key: "tool-fail", title: "Tool failed · execution continues" }] : []),
			...(data.check?.state === "FAIL" && !data.check.stale ? [{ key: "check-fail", title: `FAIL · ${data.check.label}`, action: () => { host.ctx.ui.panel.open("ultron.workspace") } }] : []),
			...data.reviews.blockers.map((card) => ({ key: card.key, title: reviewText(card, now), action: () => {
				host.selectPanel(id, "ultron.reviews", card.key)
				host.ctx.ui.panel.open("ultron.reviews")
			} })),
			...(!data.alerts.length ? [{ key: "empty", title: data.pending.known ? "No alerts observed" : "Input state not reconciled" }] : []),
		]
		case "model":
		case "limits":
		case "context":
		case "cache": {
			const session = data.session
			const context = contextHealth(session.history?.context?.used, session.history?.context?.limit)
			const mono = host.mono || host.preferences[0].color === "mono"
			const history = session.history
			const coverage = !history ? "Loading / unavailable: no history snapshot"
				: history.stale || now - history.age > 60_000 ? "STALE: historical snapshot"
					: history.partial ? "Partial / paginated history" : "Loaded history snapshot"
			if (kind === "context") {
				const measured = history?.context
				const stale = !!(history?.stale || measured?.stale || measured?.at !== undefined && now - measured.at > 60_000)
				return [metricDetail("context", "Context window", [
					{ text: `Context: ${context.pct === undefined ? "unavailable" : `${context.pct}% used · ${context.tone.toUpperCase()}${stale ? " · STALE" : ""}`}`,
						tint: stale || context.tone === "unknown" ? undefined : trafficColor(context.tone, mono) },
					{ text: measured ? `Measured tokens: ${count(measured.used)} / ${count(measured.limit)}` : "No measured context window available." },
					{ text: `Measurement age: ${measured?.at === undefined ? "unknown" : `${duration(now - measured.at)} ago`}` },
					{ text: `Compactions observed: ${measured ? measured.compactions : "unknown"}` },
					{ text: session.compacting ? "Compaction in progress (host event)." : "No active compaction observed." },
					{ text: "Context usage does not establish that a compaction occurred." },
					{ text: coverage },
				])]
			}
			if (kind === "limits") {
				const quotas = [...host.quotas()].sort((a, b) => b.usedPercent - a.usedPercent || a.resetsAt - b.resetsAt)
				return [metricDetail("limits", "Provider limits", [
					...quotas.flatMap((quota): MetricLine[] => {
						const freshness = host.quotaFreshness(quota.provider, now)
						const tone = quotaTone(quota)
						return [
							{ text: `${quota.provider} ${quota.name}: ${remainingPercent(quota)}% left · ${tone.toUpperCase()}${freshness.stale ? " · STALE" : ""}`,
								tint: freshness.stale ? undefined : trafficColor(tone, mono) },
							{ text: `${healthBar(remainingPercent(quota), 16, host.preferences[0].glyph === "ascii")} · reset ${quota.resetsAt <= now ? "time passed; awaiting refreshed allowance" : `in ${duration(quota.resetsAt - now)}`}` },
							{ text: `Observed: ${freshness.at === undefined ? "unknown" : `${duration(now - freshness.at)} ago`}` +
								`${quota.spent !== undefined && quota.limit !== undefined ? ` · $${quota.spent.toFixed(2)}/$${quota.limit.toFixed(2)}` : ""}` },
						]
					}),
					...(!quotas.length ? [{ text: "Provider limits: loading / unavailable. No measured allowance." }] : []),
					{ text: "Codex limits use the local Codex CLI account, which may differ from OpenCode's account." },
					{ text: "Missing provider measurements are not treated as unlimited allowance." },
					{ text: `Session context: ${context.pct === undefined ? "unavailable" : `${context.pct}% used`} · press c for Context` },
				])]
			}
			if (kind === "cache") {
				const request = [...(history?.metrics ?? [])].filter((metric) => metric.kind === "assistant" && metric.complete)
					.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))[0]
				const prompt = request?.kind === "assistant" ? request.prompt : undefined
				return [metricDetail("cache", "Measured prompt cache", [
					{ text: prompt ? `Cache reuse: ${prompt.total > 0 ? `${Math.round(prompt.cacheRead / prompt.total * 100)}%` : "unavailable (zero prompt tokens)"}` : "Cache reuse: unavailable; no measurement for the latest completed request." },
					{ text: `Cache read: ${prompt ? `${count(prompt.cacheRead)} tokens` : "unavailable"}` },
					{ text: `Cache write: ${prompt ? `${count(prompt.cacheWrite)} tokens` : "unavailable"}` },
					{ text: `Total prompt: ${prompt ? `${count(prompt.total)} tokens` : "unavailable"}` },
					{ text: `Request age (since start): ${request ? duration(now - request.at) : "unknown"}` },
					{ text: `Usage snapshot age: ${history ? duration(now - history.age) : "unknown"}` },
					{ text: "Cache expiry: unknown. Warm/cold state is not reported." },
					{ text: "Elapsed time does not prove cache validity; reuse is measured on completed requests." },
					{ text: "Source: host per-step prompt totals matched by message ID, not approximate turn grouping." },
					...(session.running ? [{ text: "Request in progress: measurements shown refer to the latest completed request, not the active one." }] : []),
					{ text: coverage },
				])]
			}
			const speed = speedStats(session.steps ?? [], session.turnStart, now)
			const records = session.toolRecords ?? []
			const tools = toolStats(records)
			const files = hotFiles(records)
			const family = host.agents(id, now)
			const knownCosts = [family.root, ...family.children].flatMap((agent) => {
				const cost = agent ? host.sessionData(agent.id).cost : undefined
				return cost === undefined ? [] : [cost]
			})
			const lines = [
				`Selected: ${session.selected ? `${session.selected.providerID}/${session.selected.id}` : "unknown"}`,
				`Last requested: ${session.requested ? `${session.requested.providerID}/${session.requested.id}` : "unknown"}`,
				"Selected source: composer/session. Last requested source: latest assistant request.",
				"Served model: not captured", "Pretty labels do not establish model identity.",
				`Request age: ${session.history?.lastAt === undefined ? "unknown" : duration(now - session.history.lastAt)}`,
				`Own spend: ${session.cost === undefined ? "unavailable" : `$${session.cost.toFixed(4)} · host session ledger`}`,
				`Speed: ${speed.tps === undefined ? "unknown" : `${speed.tps.toFixed(1)} output tok/s`} · TTFT ${speed.ttft === undefined ? "unknown" : `${speed.ttft.toFixed(2)}s`} · turn ${speed.turnMs === undefined ? "unknown" : duration(speed.turnMs)}`,
				`Session analysis: ${session.analysis?.turns ?? session.turns.length} turns · ${session.analysis?.steps ?? 0} assistant steps · ${session.analysis?.tools ?? records.length} tool calls · ${session.analysis?.failures ?? 0} failed · ${session.analysis?.compactions ?? 0} compactions · ${session.analysis?.retries ?? 0} retries · ${duration(session.analysis?.duration ?? 0)} observed`,
				`Tool activity: ${tools.slice(0, 5).map((tool) => `${tool.name} ${tool.count}×${tool.fail ? ` (${tool.fail} fail)` : ""}`).join(" · ") || "none observed"}`,
				...files.map((file) => `Hot file: ${file.path} · ${file.read} reads · ${file.edit} edits`),
				`Team ${knownCosts.length < family.total + 1 ? "partial subtotal" : "total"}: ${knownCosts.length ? `$${knownCosts.reduce((sum, item) => sum + item, 0).toFixed(4)}` : "unavailable"}`,
				...(session.running ? ["Active request charges pending."] : []),
				`Recent-turn coverage: ${coverage}`,
			]
			return [metricDetail("model", "Model identity and observations", lines.map((text) => ({ text })))]
		}
		case "status":
			return [{ key: "status", title: "Redacted status", lines: [
				data.state.replace(/Thinking \{[^}]+\}(?: · .+)?/, "Thinking · Active").replace(/RUN · .+/, "RUN · Active"),
				`Input requests: ${data.pending.rows.length}${data.pending.known ? "" : " observed; reconciliation pending"}`,
				`Host ledger: ${data.session.cost === undefined ? "unavailable" : `$${data.session.cost.toFixed(4)}`}${data.session.running ? " plus pending" : ""}`,
				`Cache: ${data.session.turns.some((turn) => turn.usageKnown && turn.total) ? "historical measurements in Cache details" : "unknown"}`,
				`Agents: ${host.agents(id, now).total} observed`,
				`Workspace: ${gitText(data.workspace)}`,
				`Check: ${data.check ? `${data.check.stale ? "STALE " : ""}${data.check.state}` : "No check observed"}`,
				`Reviews: ${data.reviews.cards.length} observed · ${data.reviews.blockers.length} blockers`,
			] }]
		case "dashboard": {
			const family = host.agents(id, now)
			const context = contextHealth(data.session.history?.context?.used, data.session.history?.context?.limit)
			const jumpAttention = () => {
				const pending = host.pending(id).rows
				const sessions = [...new Set(pending.map((item) => item.session).filter((session) => session !== id))]
				if (!sessions.length) {
					host.ctx.ui.toast.show({ message: pending.length ? "Input is waiting in this session" : "No blocked sessions observed" })
					return
				}
				const previous = attentionCursor.get(id)
				const currentIndex = sessions.indexOf(previous ?? "")
				const target = sessions[(currentIndex + 1) % sessions.length]
				attentionCursor.set(id, target)
				host.goTo(id, target, "ultron.dashboard")
			}
			const menu: Detail[] = [...([
				["alerts", data.alerts[0] ?? "Alerts · nothing pending"], ["timeline", `Agents · ${family.children.filter((agent) => agent.state === "RUN").length}/${family.total} active`],
				["model", "Model identity and performance"], ["limits", "Provider limits"],
				["context", `Context${context.pct === undefined ? " · unavailable" : ` · ${context.pct}% used`}`], ["cache", "Prompt cache measurements"],
				["workspace", `Workspace · ${gitText(data.workspace)}`], ["reviews", "Reviews and evidence"], ["help", "Keys and labels"],
			] as const).map(([key, title]) => ({ key, title, action: () => { host.ctx.ui.panel.open(`ultron.${key}`) } })), {
					key: "attention-jump", title: `Jump to next blocked session · ${data.pending.rows.length}`, action: jumpAttention,
				}, {
					key: "presets", title: "View presets · choose Auto, Focus, or Full", action: async () => {
						const selected = await host.ctx.ui.dialog.select({
							title: "Ultron view preset",
							options: [
								{ title: "Auto · adapt to terminal size", value: "auto" as const },
								{ title: "Focus · compact, hide detail sections", value: "focus" as const },
								{ title: "Full · show all available detail", value: "full" as const },
							],
						})
						if (!selected) return
						await host.preferences[1]((draft) => {
							if (selected === "focus") draft.density = "compact"
							else draft.density = selected
							draft.sections = selected !== "focus"
						})
					},
				}]
			return menu
		}
		default: return []
	}
}

export function Panel(props: { host: Host; input: PanelInput; kind: PanelKind }) {
	const terminal = useTerminalDimensions()
	const id = () => props.input.sessionID
	const width = () => Math.max(1, props.input.width - 3)
	const colors = createMemo(() => palette(props.host))
	const timestamp = () => props.host.tick[0]()
	const agents = createMemo(() => props.host.agents(id(), timestamp()))
	const timeline = () => props.kind === "timeline"
	const ascii = () => props.host.preferences[0].glyph === "ascii"
	const [selected, select] = createSignal(props.host.selectPanel(id(), props.input.name) ?? "")
	const [expanded, expand] = createSignal(false)
	const [removed, markRemoved] = createSignal("")
	const [viewportHeight, setViewportHeight] = createSignal(0)
	const savedViews = inspectorViews.get(props.host) ?? new Map()
	inspectorViews.set(props.host, savedViews)
	const [agentFilter, setAgentFilter] = createSignal<typeof agentFilters[number]>(savedViews.get(id())?.filter ?? "All")
	const [agentSearch, setAgentSearch] = createSignal<string>(savedViews.get(id())?.search ?? "")
	const [radar, showRadar] = createSignal(false)
	const [previewFocus, focusPreview] = createSignal(false)
	let scroll: ScrollBoxRenderable | undefined
	let preview: ScrollBoxRenderable | undefined
	const twoPanes = () => timeline() && width() >= 84
	const listWidth = () => twoPanes() ? Math.floor(width() * 0.42) : width()
	const previewWidth = () => twoPanes() ? width() - listWidth() - 1 : width()
	const laneWidth = () => Math.max(0, Math.min(140, previewWidth() - 18))
	const nodes = createMemo(() => {
		const family = agents()
		return [...(family.root ? [{ ...family.root, depth: 0 }] : []), ...family.children]
	})
	const pending = createMemo(() => timeline() ? props.host.pending(id()).rows : [])
	const pendingIds = createMemo(() => new Set(pending().map((item) => item.session)))
	const matchesAgent = (agent: ReturnType<typeof nodes>[number]) => {
		const query = agentSearch().trim().toLowerCase()
		if (query && !`${agent.agent ?? ""} ${agent.name} ${agent.id}`.toLowerCase().includes(query)) return false
		if (agentFilter() === "Needs input") return pendingIds().has(agent.id)
		return agentFilter() === "All" || agent.state === "RUN" || pendingIds().has(agent.id)
	}
	const entries = createMemo((): Detail[] => {
		if (!timeline()) return details(props.host, id(), props.kind, timestamp())
		return nodes().filter(matchesAgent).map((agent) => ({
			key: agent.id, session: agent.id,
			title: `${" ".repeat(Math.min(4, agent.depth))}${pendingIds().has(agent.id) ? "WAIT" : agent.state} ${agent.depth ? agent.agent ?? agent.name : "Main"} · ${duration(agent.end - agent.start)}${agent.depth && agent.name !== agent.agent ? ` · ${agent.name}` : ""}`,
		}))
	})
	const singleDetail = () => !timeline() && entries().length === 1
	const hiddenPending = createMemo(() => pending().filter((request) => !entries().some((entry) => entry.key === request.session)).length)
	const rosterIds = createMemo(() => nodes().slice(0, 5).map((agent) => agent.id), undefined,
		{ equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]) })
	const readings = createMemo(() => rosterIds().map((id, index) => {
		const history = props.host.sessionData(id).history
		const agent = nodes().find((item) => item.id === id)
		const name = agent?.depth ? agent.agent ?? agent.name : "Main"
		const repeated = nodes().filter((item) => (item.agent ?? item.name) === name).length > 1
		return { id, label: repeated ? `${name} ${index + 1}` : name, percent: contextHealth(history?.context?.used, history?.context?.limit).pct,
			stale: !!(history?.stale || history?.context?.stale || history && timestamp() - (history.context?.at ?? history.age) > 60_000) }
	}))
	const current = createMemo(() => entries().find((entry) => entry.key === selected()))
	const move = (offset: number) => {
		const all = entries()
		if (!all.length) return
		const index = all.findIndex((entry) => entry.key === selected())
		const next = Math.max(0, Math.min(index + offset, all.length - 1))
		select(all[next].key)
		expand(false)
		markRemoved("")
	}
	createEffect(() => {
		const all = entries()
		if (all.some((entry) => entry.key === selected()) || !all.length && !selected()) return
		if (selected()) markRemoved("Previous selection unavailable")
		select(all[0]?.key ?? "")
		expand(false)
	})
	createEffect(() => {
		const key = selected()
		if (!key) return
		scroll?.scrollChildIntoView(`ultron-entry-${key}`)
		preview?.scrollTo(0)
		props.host.selectPanel(id(), props.input.name, key)
	})
	createEffect(() => {
		if (!timeline() || !radar()) return
		onCleanup(props.host.mountAgentContext(rosterIds()))
	})
	createEffect(() => {
		if (!timeline()) return
		savedViews.set(id(), { filter: agentFilter(), search: agentSearch() })
		if (savedViews.size > 40) savedViews.delete(savedViews.keys().next().value!)
	})
	createEffect(() => {
		if (!twoPanes()) focusPreview(false)
	})
	onMount(() => {
		const release = props.host.mountView()
		onCleanup(release)
	})
	let pressedKey = ""
	const enter = async (item = current()) => {
		if (!item) return
		if (item.action) await item.action()
		else if (item.session && item.session !== id()) {
			const origin = props.input.name
			props.input.close()
			props.host.goTo(id(), item.session, origin)
		} else expand(!expanded())
	}
	const page = (direction: number) => {
		const lines = Math.max(1, (viewportHeight() || terminal().height - 6) - 2)
		if (twoPanes() && previewFocus()) preview?.scrollBy(direction * lines)
		else if (expanded() || singleDetail()) scroll?.scrollBy(direction * lines)
		else move(direction * lines)
	}
	const moveOrScroll = (direction: number) => {
		if (previewFocus()) preview?.scrollBy(direction)
		else if (singleDetail()) scroll?.scrollBy(direction)
		else move(direction)
	}
	const openEvidence = async () => {
		const agent = current()?.session
		if (!agent) return
		const options = agentEvidence(props.host, agent, timestamp()).flatMap((item) =>
			item.route ? [{ title: item.value ?? item.label, value: `file:${item.route.path}` }] : [])
		if (!options.length) {
			props.host.ctx.ui.toast.show({ message: "No matching workspace changes for this agent" })
			return
		}
		const key = await props.host.ctx.ui.dialog.select({ title: "Open observed edit in Workspace", options })
		if (!key) return
		props.host.selectPanel(id(), "ultron.workspace", key)
		props.host.ctx.ui.panel.open("ultron.workspace")
	}
	const previewContent = () => {
		const agent = nodes().find((entry) => entry.id === selected())
		if (!agent) return []
		const session = props.host.sessionData(agent.id)
		const from = nodes()[0]?.start ?? timestamp()
		const to = Math.max(from + 1, ...nodes().map((node) => node.end))
		const request = pending().find((item) => item.session === agent.id)
		const cuts = agentEvidence(props.host, agent.id, timestamp()).filter((item) => item.kind === "check" || item.kind === "edit")
		const tools = [...session.toolRecords].sort((a, b) => b.at - a.at).slice(0, 5)
		return [
			agent.name,
			`${request ? `Waiting for ${request.kind.toLowerCase()}` : agent.state} · ${duration(agent.end - agent.start)} elapsed`,
			...(session.tool ? [`Current tool: ${session.tool}`] : []),
			...(session.compacting ? ["Compacting context"] : []),
			...(session.retryAt !== undefined ? ["Retry in progress"] : []),
			...(laneWidth() > 0 ? [`${lane(agent.segments, from, to, laneWidth(), ascii())}  ${duration(to - from)}`] : []),
			`${duration(agent.segments.reduce((sum, item) => sum + item.end - item.start, 0))} observed busy (sampled)`,
			...tools.map((tool) => `${tool.outcome} ${tool.name} · ${duration(timestamp() - tool.at)} ago`),
			...(cuts.length ? ["Workspace evidence", ...cuts.map((item) => `${item.state === "stale" ? "STALE " : ""}${item.label}: ${item.value ?? "unknown"}`)] : []),
			...(agent.state === "OK" || agent.state === "FAIL" ? ["Enter opens the child session and its final response"] : []),
		]
	}
	const inspectorPreview = () => <For each={previewContent()}>{(line) =>
		<text width={previewWidth()} wrapMode="char" fg={colors().text}>{display(ascii() ? asciiText(line) : line, true)}</text>
	}</For>
	props.host.ctx.keymap.layer(() => ({
		enabled: props.input.focused,
		commands: [
			{ bind: "up", run: () => moveOrScroll(-1) }, { bind: "down", run: () => moveOrScroll(1) },
			{ bind: "home", run: () => move(-1000) }, { bind: "end", run: () => move(1000) },
			{ bind: "pageup", run: () => page(-1) }, { bind: "pagedown", run: () => page(1) },
			{ bind: "left", run: () => { expand(false) } }, { bind: "right", run: () => { expand(true) } },
			{ bind: "enter", run: () => enter().catch(() => props.host.ctx.ui.toast.show({ message: "Ultron action unavailable", variant: "warning" })) },
			{ bind: "f", run: props.input.toggleFullscreen },
			{ bind: "escape", run: props.input.close },
			{ bind: "r", run: () => props.host.refresh() },
			{ bind: "?", run: () => { props.host.ctx.ui.panel.open("ultron.help") } },
			...(metricPanels.includes(props.kind) ? [
				{ bind: "m", run: () => { props.host.ctx.ui.panel.open("ultron.model") } },
				{ bind: "l", run: () => { props.host.ctx.ui.panel.open("ultron.limits") } },
				{ bind: "c", run: () => { props.host.ctx.ui.panel.open("ultron.context") } },
				{ bind: "k", run: () => { props.host.ctx.ui.panel.open("ultron.cache") } },
			] : []),
			...(timeline() ? [
				{ bind: "/", run: async () => {
					const value = await props.host.ctx.ui.dialog.prompt({ title: "Search agents", description: "Name or session ID; leave blank to clear" })
					if (value !== undefined) { setAgentSearch(value); markRemoved("") }
				} },
				{ bind: "c", run: () => showRadar((open) => !open) },
				{ bind: "v", run: openEvidence },
				{ bind: "s", run: () => { setAgentFilter((value) => agentFilters[(agentFilters.indexOf(value) + 1) % agentFilters.length]); markRemoved("") } },
				{ bind: "tab", run: () => { if (twoPanes()) focusPreview((focus) => !focus) } },
			] : []),
		],
	}))
	const totals = createMemo(() => parallel(agents().children))
	return <Ascii.Provider value={ascii}><box flexDirection="column" flexGrow={1} backgroundColor={colors().surface}>
		<Heading name={`ULTRON / ${timeline() ? "AGENTS" : props.kind.toUpperCase()}`} size={width()} palette={colors()} />
		<Show when={timeline()}>
			<Row width={width()} palette={colors()} value={`${agentFilter()}${agentSearch() ? ` · Search: ${agentSearch()}` : ""} · ${entries().length}/${nodes().length} sessions`} />
			<Show when={hiddenPending()}><Row width={width()} palette={colors()} tint={colors().warn} value={`+${hiddenPending()} pending outside this filter`} /></Show>
			<Row width={width()} palette={colors()} value={`Peak ${totals().peak} · ${duration(totals().time)} child time · ${agents().synced}/${agents().total + 1} synced`} />
		</Show>
		<box flexDirection="row" flexGrow={1} minHeight={0}>
		<scrollbox ref={(value) => { scroll = value }} onSizeChange={() => setViewportHeight(scroll?.viewport.height ?? 0)}
			width={listWidth()} flexShrink={0} scrollX={false} scrollY>
					<Show when={twoPanes()}><Heading name={`${previewFocus() ? "" : "> "}Agents`} size={listWidth()} palette={colors()} /></Show>
					<Show when={timeline() && radar() && !twoPanes()}>
						<ContextRadar readings={readings()} selected={selected()} width={width()} ascii={ascii()} palette={colors()}
							mono={props.host.mono || props.host.preferences[0].color === "mono"} hidden={Math.max(0, nodes().length - 5)} />
					</Show>
					<Show when={timeline() && !entries().length}><Row width={listWidth()} palette={colors()} value="No matching agents" /></Show>
					<Show when={removed()}><Row width={width()} palette={colors()} value={removed()} /></Show>
					<For each={entries().map((entry) => entry.key)}>{(key) => {
						const entry = () => entries().find((item) => item.key === key)
						return <box id={`ultron-entry-${key}`} flexDirection="column" flexShrink={0}
							onMouseOver={() => { if (!timeline()) select(key) }}
							onMouseDown={(event) => { if (event.button === 0) pressedKey = key }}
							onMouseUp={(event) => {
								if (event.button === 0 && pressedKey === key) {
									pressedKey = ""
									select(key)
									enter(entry()).catch(() => props.host.ctx.ui.toast.show({ message: "Ultron action unavailable", variant: "warning" }))
								}
							}}
							onMouseOut={() => { if (pressedKey === key) pressedKey = "" }}>
							<Row width={listWidth()} palette={colors()} value={`${selected() === key ? ">" : " "} ${display(entry()?.title ?? "", true)}`}
								tint={selected() === key ? colors().info : undefined} />
							<Show when={key === selected() && timeline() && !twoPanes()}>{inspectorPreview()}</Show>
							<Show when={!timeline() && (singleDetail() || key === selected() && expanded())}>
								<For each={entry()?.lines ?? []}>{(line, index) =>
									<text width={width()} wrapMode="char" fg={entry()?.lineTints?.[index()] ?? colors().text}>{display(ascii() ? asciiText(line) : line, true)}</text>
								}</For>
							</Show>
						</box>
					}}</For>
		</scrollbox>
		<Show when={twoPanes()}>
			<box width={1} />
			<scrollbox ref={(value) => { preview = value }} width={previewWidth()} scrollX={false} scrollY>
				<Heading name={`${previewFocus() ? "> " : ""}Preview`} size={previewWidth()} palette={colors()} />
				{inspectorPreview()}
				<Show when={radar()}>
					<ContextRadar readings={readings()} selected={selected()} width={previewWidth()} ascii={ascii()} palette={colors()}
						mono={props.host.mono || props.host.preferences[0].color === "mono"} hidden={Math.max(0, nodes().length - 5)} />
				</Show>
			</scrollbox>
		</Show>
		</box>
		<Row width={width()} palette={colors()} value={timeline()
			? `${twoPanes() ? previewFocus() ? "Arrows scroll · Tab list · " : "Tab preview · " : ""}Enter child · s filter · / search · c radar · v edits · Esc back`
			: metricPanels.includes(props.kind) ? "m Model · l Limits · c Context · k Cache · Esc back" : "Up/Down · Enter · Right details · Esc back"} tint={colors().label} />
	</box></Ascii.Provider>
}
// last modified by AI tools on 2026-12-16

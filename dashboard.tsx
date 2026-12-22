import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, useContext, createContext, type JSX } from "solid-js"
import type { BoxRenderable, RGBA, StyleAttrs } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { basename } from "node:path"
import type { Host } from "./adapters/opencode.ts"
import { UltronFace, type UltronFaceProps } from "./face.tsx"
import { clip, display, layout, type Mode } from "./layout.ts"
import { contextHealth, duration, foregroundAgents, healthBar, modelLabel, treePrefix } from "./model.ts"
import { quotaTone, remainingPercent, resetHint, trafficColor, type QuotaWindow } from "./quota.ts"
import { churn, heat } from "./nimbus-model.ts"
import { nextAction } from "./review-service.ts"
import { quotes } from "./sprite.ts"
import { bouncePosition, stateLabel, type Pending } from "./state.ts"

export const measure = (text: string) => Bun.stringWidth(text)
export type Palette = { surface?: string; label?: string; text?: string; title?: string; info?: string; warn?: string; fail?: string; pass?: string }
export const Ascii = createContext<() => boolean>(() => false)
export const asciiText = (value: string) => value.replace(/ · /g, " | ").replace(/…/g, ".").replace(/[–—]/g, "-")

function hex(color: unknown): string | undefined {
	if (typeof color === "string") return /^#[0-9a-f]{6}$/i.test(color) ? color : undefined
	const ints = (color as RGBA | undefined)?.toInts?.()
	if (!ints?.length || ints[3] === 0) return undefined
	const scale = Math.max(...ints.slice(0, 3)) <= 1 ? 255 : 1
	return "#" + ints.slice(0, 3)
		.map((value) => Math.round(Math.min(255, Math.max(0, value * scale))).toString(16).padStart(2, "0")).join("")
}

const charcoal: Required<Palette> = {
	surface: "#101216", label: "#8a919a", text: "#d0d4da", title: "#ff2a2a",
	info: "#6ec6ff", warn: "#ffb000", fail: "#ff6666", pass: "#4ade80",
}

function visualizationColor(host: Host, tone: "green" | "yellow" | "red") {
	return trafficColor(tone, host.mono || host.preferences[0].color === "mono")
}

export function palette(host: Host): Palette {
	const settings = host.preferences[0]
	if (host.mono || settings.color === "mono") return {}
	if (settings.theme === "gruvbox") {
		return { surface: "#1d2021", label: "#bdae93", text: "#ebdbb2", title: "#fb4934", info: "#8ec07c", warn: "#fabd2f", fail: "#ff7065", pass: "#b8bb26" }
	}
	if (settings.theme === "auto") {
		const theme = host.ctx.theme
		const text = hex(theme?.text?.base)
		if (text) {
			return {
				// May be undefined for transparent host themes: no panel
				// background is painted, so the terminal/host shows through.
				surface: hex(theme.background.raised?.base) ?? hex(theme.background.base),
				label: hex(theme.text.muted) ?? charcoal.label,
				text,
				title: hex(theme.text.feedback.error.base) ?? charcoal.title,
				info: hex(theme.text.feedback.info.base) ?? charcoal.info,
				warn: hex(theme.text.feedback.warning.base) ?? charcoal.warn,
				fail: hex(theme.text.feedback.error.base) ?? charcoal.fail,
				pass: hex(theme.text.feedback.success.base) ?? charcoal.pass,
			}
		}
	}
	return charcoal
}

export function Row(props: {
	width: number; label?: string; value: string; tint?: string; palette: Palette; ascii?: boolean; middle?: boolean
	action?: () => void
}) {
	const asciiMode = useContext(Ascii)
	const ascii = () => props.ascii ?? asciiMode()
	const prefix = () => props.label && props.width >= 18 ? props.label + " ".repeat(Math.max(1, 8 - measure(props.label))) : ""
	const [hover, setHover] = createSignal(false)
	let pressed = false
	const tint = () => hover() && props.action ? props.palette.info ?? props.tint ?? props.palette.text : props.tint ?? props.palette.text
	return <box width={props.width} height={1} flexShrink={0}
		onMouseDown={props.action ? (event) => { if (event.button === 0) pressed = true } : undefined}
		onMouseUp={props.action ? (event) => {
			if (event.button === 0 && pressed) { pressed = false; props.action!() }
		} : undefined}
		onMouseOver={props.action ? () => setHover(true) : undefined}
		onMouseOut={props.action ? () => { pressed = false; setHover(false) } : undefined}>
		<text width={props.width} height={1} wrapMode="none" truncate>
			<span style={{ ...paint(props.palette.label), underline: hover() }}>{prefix()}</span>
			<span style={{ ...paint(tint()), underline: hover() }}>
				{clip(ascii() ? asciiText(props.value) : props.value, props.width - measure(prefix()), measure, props.middle, ascii() ? "." : "…")}
			</span>
		</text>
	</box>
}

function paint(fg?: string, bg?: string): StyleAttrs {
	return { fg, bg }
}

export function Heading(props: { name: string; size: number; palette: Palette; action?: () => void }) {
	return <Row width={props.size} value={`- ${props.name} ${"-".repeat(Math.max(0, Math.min(60, props.size - measure(props.name) - 3)))}`} tint={props.palette.info} palette={props.palette} action={props.action} />
}

export function summary(host: Host, id: string, now: number, boot = true) {
	const session = host.sessionData(id)
	const pending = host.pending(id)
	const workspace = host.statusLocal(now)
	const check = host.check(id)
	const reviews = host.reviewCards(now)
	const alerts = pending.rows.map((request) => `WAIT · ${request.session === id ? "Main" : host.ctx.data.session.get(request.session)?.agent ?? request.session.slice(-6)} ${request.kind.toLowerCase()}`)
	if (!session.running && session.outcome === "FAIL") alerts.push("FAIL · Execution failed")
	if (check?.state === "FAIL" && !check.stale) alerts.push(`FAIL · ${check.label}`)
	for (const card of reviews.blockers) alerts.push(reviewText(card, now))
	if (session.running && (session.live?.faultUntil ?? 0) > now) alerts.push("Tool failed · execution continues")
	const state = stateLabel(pending.rows, session.running, session.tool, session.outcome,
		boot && host.motion !== "off" && host.boot(id, now) < 1,
		{ at: now, motion: host.motion, ascii: host.preferences[0].glyph === "ascii" })
	return { session, pending, workspace, check, reviews, state, alerts }
}

function waitingText(host: Host, id: string, pending: Pending, more: number) {
	const name = pending.session === id ? "Main" : host.ctx.data.session.get(pending.session)?.agent ?? pending.session.slice(-6)
	const request = pending.kind.toLowerCase()
	const age = pending.at === undefined ? "age unknown" : duration(host.tick[0]() - pending.at)
	return `WAIT · ${name}${more > 0 ? ` · +${more} more` : ""} · ${request} · ${age}`
}

export function reviewText(card: ReturnType<Host["reviewCards"]>["cards"][number], now: number) {
	const action = nextAction(card.result, now)
	const prefix = card.last ? `${card.last.provider === "gerrit" ? "G" : "B"} ${card.last.id}${card.last.patchset ? ` PS${card.last.patchset}` : ""} · ` : ""
	return prefix + action
}

function diffText(kind: string, files: Parameters<typeof churn>[0], partial: boolean) {
	const total = churn(files)
	return `${files.length}${partial ? "+" : ""} ${kind} +${total.added} -${total.deleted}${total.binary ? ` · ${total.binary} binary` : ""}`
}

export function gitText(workspace: ReturnType<Host["statusLocal"]>) {
	if (workspace.error === "not-repo" && !workspace.current) return "Choose repository"
	if (!workspace.current) return workspace.error ? `Unavailable · ${workspace.error}` : "Reading repository"
	const { changed, conflicts, untracked } = workspace.current
	const details = conflicts ? `${conflicts} conflict · ${changed} changed` : changed || untracked ? `${changed} changed · ${untracked} untracked` : "clean"
	return `${workspace.stale ? "STALE · " : ""}${details}`
}

export function checkText(check: ReturnType<Host["check"]>, now: number) {
	if (!check) return "No check observed"
	return `${check.stale ? "STALE " : ""}${check.state} · ${check.label} · ${duration(now - check.at)} ago`
}

function Workspace(props: { host: Host; id: string; width: number; mode: Mode; palette: Palette }) {
	const data = createMemo(() => summary(props.host, props.id, props.host.tick[0](), false))
	const repo = () => data().workspace.current
	const prefs = () => props.host.preferences[0]
	const full = () => props.mode === "full"
	const width = () => props.width
	const color = () => props.palette
	const ascii = () => prefs().glyph === "ascii"
	const open = (key?: string) => {
		if (key) props.host.selectPanel(props.id, "ultron.workspace", key)
		if (!props.host.ctx.ui.panel.open("ultron.workspace"))
			props.host.ctx.ui.toast.show({ message: "Open an OpenCode session to use Ultron" })
	}
	return <>
		<Show when={props.mode !== "short"}><Heading name="WORKSPACE" size={width()} palette={color()} action={() => open()} /></Show>
		<Row label="REPO" width={width()} palette={color()} ascii={ascii()} middle action={() => open("repo")} value={repo()
			? `${basename(repo()!.root)} · ${repo()!.branch ?? (repo()!.detached ? "detached" : "unborn")}`
			: gitText(data().workspace)} />
		<Show when={full()}>
			<Row label="GIT" width={width()} palette={color()} ascii={ascii()} action={() => open("repo")} value={gitText(data().workspace)} />
			<Row label="SYNC" width={width()} palette={color()} ascii={ascii()} action={() => open("repo")} value={repo()?.upstream ?
				`${repo()?.ahead ?? "?"} ahead · ${repo()?.behind ?? "?"} behind (local)` : repo() ? "No upstream observed" : "Unknown"} />
			<Row label="LOCAL" width={width()} palette={color()} ascii={ascii()} action={() => open("check")} value={checkText(data().check, props.host.tick[0]())} />
			<Show when={repo()}>{(local) =>
				<Row label="TREES" width={width()} palette={color()} ascii={ascii()} action={() => open("trees")} value={`${local().worktreeCount} present · ${local().otherScanned} scanned${local().worktrees?.some((tree) => tree.ahead !== undefined) ? " · divergence" : ""}`} />
			}</Show>
		</Show>
		<Show when={props.mode !== "short"}><Heading name={data().workspace.stale ? "NIMBUS - STALE" : "NIMBUS"} size={width()} palette={color()} action={() => open()} /></Show>
		<Show when={full() && repo()} fallback={<Row label="NIMBUS" width={width()} palette={color()} ascii={ascii()} action={() => open()} value={gitText(data().workspace)} />}>
			<Show when={repo()}>{(local) => <>
				<Row label="INDEX" width={width()} palette={color()} ascii={ascii()} action={() => open("repo")} value={diffText("staged", local().index, local().partial)} />
				<Row label="WORK" width={width()} palette={color()} ascii={ascii()} action={() => open("repo")} value={`${diffText("unstaged", local().work, local().partial)} · ${local().untracked} new`} />
				<Row width={width()} palette={color()} ascii={ascii()} action={() => open("footer")} value={!local().footer.eligible ? "Source footers · no eligible files" :
					`Source footers · ${local().footer.passed}/${local().footer.checked} pass`} />
				<For each={topChanges(local(), ascii()).slice(0, 5)}>{(file) =>
					<Row width={width()} palette={color()} ascii={ascii()} middle action={() => open(`file:${file.path}`)} value={file.label} />}
				</For>
			</>}</Show>
		</Show>
		<Show when={props.mode === "compact" && repo()}>{(local) => <>
			<Row width={width()} palette={color()} ascii={ascii()} action={() => open("footer")}
				value={`Source footers · ${local().footer.passed}/${local().footer.checked} pass`} />
			<For each={topChanges(local(), ascii()).slice(0, 5)}>{(file) =>
				<Row width={width()} palette={color()} ascii={ascii()} middle action={() => open(`file:${file.path}`)} value={file.label} />}
			</For>
		</>}</Show>
	</>
}

type LocalOK = NonNullable<ReturnType<Host["statusLocal"]>["current"]>

export function topChanges(local: LocalOK, ascii = false) {
	const files = new Map<string, { path: string; count: number; added: number; deleted: number; binary: boolean }>()
	for (const item of [...local.index, ...local.work]) {
		const file = files.get(item.path) ?? { path: item.path, count: 0, added: 0, deleted: 0, binary: false }
		file.added += item.added ?? 0
		file.deleted += item.deleted ?? 0
		file.count = file.added + file.deleted
		file.binary ||= item.binary
		files.set(item.path, file)
	}
	const ranked = [...files.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
	const names = new Map<string, number>()
	for (const file of ranked) names.set(basename(file.path), (names.get(basename(file.path)) ?? 0) + 1)
	return ranked.slice(0, 5).map((file) => {
		const name = basename(file.path)
		const label = names.get(name) === 1 ? name : file.path
		return { ...file, label: `${heat(file.count, ranked[0]?.count ?? 0, ascii)} ${label} · ${file.binary ? "binary" : `+${file.added} -${file.deleted}`}` }
	})
}

type DashboardProps = {
	host: Host; id: string; width: number; height: number; columns: number; rows: number; chatFits?: boolean; inPanel?: boolean
	part?: "all" | "top" | "bottom"
}
const sidebarModes = new WeakMap<Host, Mode>()
export const sidebarMode = (host: Host) => sidebarModes.get(host)

function viewMode(host: Host, width: number, height: number, columns: number, rows: number, chatFits?: boolean): Mode {
	const automatic = layout(width, height, columns, rows, chatFits)
	return host.preferences[0].density === "compact" && automatic === "full" ? "compact" : automatic
}

export function Dashboard(props: DashboardProps) {
	return <Ascii.Provider value={() => props.host.preferences[0].glyph === "ascii"}><DashboardContent {...props} /></Ascii.Provider>
}

function DashboardContent(props: DashboardProps) {
	const [quoteIndex, setQuoteIndex] = createSignal(0)
	onMount(() => {
		const timer = setInterval(() => setQuoteIndex((index) => index + 1), 8_000)
		onCleanup(() => clearInterval(timer))
	})
	const data = createMemo(() => summary(props.host, props.id, props.host.tick[0]()))
	const agents = createMemo(() => props.host.agents(props.id, props.host.tick[0]()))
	const colors = createMemo(() => palette(props.host))
	const settings = () => props.host.preferences[0]
	const mode = createMemo(() => viewMode(props.host, props.width, props.height, props.columns, props.rows, props.chatFits))
	const ascii = () => settings().glyph === "ascii"
	const face = () => settings().sprite !== "hide" && !ascii() && !!colors().title &&
		props.width >= 32 && props.height >= 14
	const full = () => mode() === "full"
	const showTop = () => props.part !== "bottom"
	const showBottom = () => props.part !== "top"
	const current = () => data().session
	const context = () => contextHealth(current().history?.context?.used, current().history?.context?.limit)
	const contextTint = () => context().tone === "green" ? visualizationColor(props.host, "green") :
		context().tone === "yellow" ? visualizationColor(props.host, "yellow") :
			context().tone === "red" ? visualizationColor(props.host, "red") : colors().label
	const contextValue = () => {
		const measured = current().history?.context
		if (context().pct === undefined) return "Unavailable"
		const now = props.host.tick[0]()
		const stale = !!(current().history?.stale || measured?.stale || measured?.at !== undefined && now - measured.at > 60_000)
		const age = measured?.at === undefined ? "" : `${duration(now - measured.at)} ago · `
		return `${stale ? `STALE · ${age}` : ""}${context().pct}% used ${healthBar(context().pct!, Math.min(12, Math.max(3, props.width - 26)), ascii())}`
	}
	const relevantQuotas = createMemo(() => {
		const provider = current().selected?.providerID.toLowerCase() ?? ""
		const source = /openai|codex/.test(provider) ? "Codex CLI" :
			/opencode|zen|go/.test(provider) ? "OpenCode" : undefined
		const windows = source ? props.host.quotas().filter((item) => item.provider === source) : []
		return windows.sort((a, b) => b.usedPercent - a.usedPercent || a.resetsAt - b.resetsAt)
	})
	const shownQuotas = () => relevantQuotas().slice(0, full() ? 2 : 1)
	const quotaTint = (quota: QuotaWindow) => {
		const tone = quotaTone(quota)
		return visualizationColor(props.host, tone)
	}
	const quotaValue = (quota: QuotaWindow) => {
		const left = remainingPercent(quota)
		const reset = left <= 50 ? ` · ${resetHint(quota.resetsAt, props.host.tick[0]()).replace(/^resets (?:in )?/, "")}` : ""
		const freshness = props.host.quotaFreshness(quota.provider, props.host.tick[0]())
		const age = freshness.at === undefined ? "" : `${duration(props.host.tick[0]() - freshness.at)} ago`
		const value = freshness.stale
			? `STALE${age ? ` · ${age}` : ""} · ${left}% left · ${quota.name}`
			: `${left}% left · ${quota.name}${reset}${age ? ` · ${age}` : ""}`
		const cells = props.width - 9 - measure(value)
		return cells >= 4 ? `${value} ${healthBar(left, Math.min(8, cells), ascii())}` : value
	}
	const shortLimitContext = () => {
		const quota = relevantQuotas()[0]
		const left = quota && `${remainingPercent(quota)}% left${props.host.quotaFreshness(quota.provider, props.host.tick[0]()).stale ? " stale" : ""}`
		const measured = current().history?.context
		const contextText = context().pct === undefined ? "unavailable"
			: `${context().pct}%${current().history?.stale || measured?.stale || measured?.at !== undefined && props.host.tick[0]() - measured.at > 60_000 ? " stale" : ""}`
		return `${left ?? "Unavailable"} · CTX ${contextText}`
	}
	const blocked = createMemo(() => new Set(data().pending.rows.map((item) => item.session)))
	const waiting = () => data().pending.rows[0]
	const runningAgents = () => agents().children.filter((node) => node.state === "RUN" && !blocked().has(node.id))
	const treeLimit = () => mode() === "full" ? 6 : mode() === "compact" ? 3 : 2
	const treeRows = createMemo(() => {
		const rows = foregroundAgents(agents().children, treeLimit(), blocked())
		return rows.map((node, index) => ({ ...node, prefix: treePrefix(rows, index, ascii()) }))
	})
	const agentText = () => {
		const failed = agents().children.filter((node) => node.state === "FAIL" || node.state === "STOP").length
		const childWaiting = agents().children.filter((node) => blocked().has(node.id)).length
		return `${runningAgents().length}/${agents().total} active${childWaiting ? ` · ${childWaiting} wait` : ""}${failed ? ` · ${failed} failed/stopped` : ""}`
	}
	const reviews = () => data().reviews
	const activeReviews = () => reviews().cards.filter((card) => !card.last || ["open", "absent"].includes(card.last.state))
	const reviewSummary = () => {
		const latest = reviews().blockers[0] ?? activeReviews()[0]
		const count = `${activeReviews().length} active`
		if (latest) return `${count} · ${reviewText(latest, props.host.tick[0]())}`
		return `${count} · ${reviews().configured ? reviews().cards.length ? "history available" : "Choose review · /ultron-reviews" :
			reviews().checked ? "not configured" : "status unavailable"}`
	}
	const quote = () => {
		const configured = props.host.ctx.options.quotes
		const choices = Array.isArray(configured) ? configured.slice(0, 32).filter((item): item is string => typeof item === "string") : quotes
		return choices.length ? choices[(quoteIndex() + current().turns.length) % choices.length] : undefined
	}
	const title = () => "U L T R O N"
	const openPanel = (kind: string, key?: string) => {
		if (key) props.host.selectPanel(props.id, `ultron.${kind}`, key)
		if (!props.host.ctx.ui.panel.open(`ultron.${kind}`))
			props.host.ctx.ui.toast.show({ message: "Open an OpenCode session to use Ultron" })
	}
	const openRequest = () => {
		const request = waiting()
		if (request && request.session !== props.id) props.host.goTo(props.id, request.session, "ultron.dashboard")
		else openPanel("alerts")
	}
	const row = (label: string, value: () => string, tint?: () => string | undefined, action?: () => void): JSX.Element =>
		<Row label={label} width={props.width} palette={colors()} value={value()} tint={tint?.()} ascii={ascii()} action={action} />
	let titlePressed = false
	const brandColor = () => "#ff2a2a"
	const showBrandQuote = () => !!quote() && (face() || mode() === "compact" || full())
	const titleText = () => <text width={Math.min(props.width, 11)} height={1} alignSelf="center" fg="#ff9a2e"
		onMouseDown={(event) => { if (event.button === 0) titlePressed = true }}
		onMouseUp={(event) => { if (event.button === 0 && titlePressed) { titlePressed = false; faceAction() } }}
		onMouseOut={() => { titlePressed = false }}><b>{title()}</b></text>
	const brand = () => <>
		{titleText()}
		<Show when={showBrandQuote()}>
			<text width={props.width} height={1} alignSelf="center" textAlign="center" wrapMode="none" truncate fg={brandColor()}>
				<b>{clip(quote() ?? "", props.width, measure)}</b>
			</text>
		</Show>
	</>
	const faceAction = () => openPanel(waiting() ? "alerts" : "dashboard")
	const faceStatus = createMemo((): UltronFaceProps["state"] => {
		if (waiting()) return "waiting"
		if (current().compacting) return "compacting"
		if (current().running && current().retryAt !== undefined) return "retrying"
		if (current().running) return "thinking"
		if (current().outcome === "FAIL") return "failed"
		return current().outcome === "OK" ? "finished" : "idle"
	})
	const faceAt = () => faceStatus() === "retrying" ? current().retryAt : current().completedAt
	const compactEyes = () => !face() && settings().sprite !== "hide" && !ascii() && !!colors().title && props.width >= 22
	const caption = () => {
		switch (faceStatus()) {
			case "compacting": return "COMPACTING · summarizing context"
			case "retrying": return "RETRYING"
			case "thinking": return current().tool ? `THINKING · ${current().tool}` : "THINKING"
			case "failed": return "FAILED · execution failed"
			case "finished": return "DONE · turn completed"
			default: return current().outcome === "STOP" ? "STOPPED" : "ONLINE"
		}
	}
	const toggleAgents = () => {
		if (!settings().sections) return openPanel("timeline")
		void props.host.preferences[1]((draft) => { draft.agentsCollapsed = !draft.agentsCollapsed })
			.catch(() => props.host.ctx.ui.toast.show({ message: "Could not save Ultron view preference" }))
	}
	const statusRow = (request?: Pending) => <box flexDirection="row" height={1} flexShrink={0}>
		<Show when={compactEyes()}><UltronFace host={props.host} state={faceStatus()} stateAt={faceAt()}
			surface={colors().surface} compact action={faceAction} /></Show>
		<Row width={props.width - (compactEyes() ? 4 : 0)}
			value={request ? waitingText(props.host, props.id, request, data().pending.rows.length - 1) : caption()}
			palette={colors()} ascii={ascii()} action={request ? openRequest : faceAction}
			tint={request ? colors().warn : faceStatus() === "failed" ? colors().fail : colors().text} />
	</box>
	const centeredStatus = () => !ascii() && (caption() === "ONLINE" || faceStatus() === "thinking") && props.width >= 28 && mode() !== "short"
	const trackPosition = () => bouncePosition(props.host.animation[0](), props.host.motion, 9)
	const statusDisplay = () => <Show when={centeredStatus()} fallback={statusRow()}>
		<box flexDirection="column" alignItems="center" flexShrink={0}>
			<box flexDirection="row" height={1} flexShrink={0}>
				<Show when={compactEyes()}><UltronFace host={props.host} state={faceStatus()} stateAt={faceAt()}
					surface={colors().surface} compact action={faceAction} /></Show>
				<text height={1} fg={colors().text}><b>{faceStatus() === "thinking" ? "THINKING" : "ONLINE"}</b></text>
			</box>
			<text width={props.width} height={1} textAlign="center" wrapMode="none">
				<span style={paint(colors().label)}>{`(${"·".repeat(trackPosition())}`}</span>
				<span style={paint(colors().title)}>{`0`}</span>
				<span style={paint(colors().label)}>{`${"·".repeat(8 - trackPosition())})`}</span>
			</text>
			<Show when={faceStatus() === "thinking" && current().tool}>
				<text width={props.width} textAlign="center" height={1} truncate wrapMode="none" fg={colors().label}>
					{clip(current().tool ?? "", props.width, measure)}
				</text>
			</Show>
		</box>
	</Show>
	return <box flexDirection="column" backgroundColor={colors().surface} flexShrink={0}>
		<Show when={mode() !== "minimal" && mode() !== "narrow"} fallback={
			<Show when={showTop() && props.width >= 16}>
				<Show when={face()}>
					<UltronFace host={props.host} state={faceStatus()} stateAt={faceAt()} surface={colors().surface} action={faceAction} />
					{brand()}
				</Show>
				<Show when={waiting()} fallback={statusRow()}>
					{(request) => statusRow(request())}
				</Show>
			</Show>
		}>
			<Show when={showTop()}>
			<Show when={face()}>
				<UltronFace host={props.host} state={faceStatus()} stateAt={faceAt()} surface={colors().surface} action={faceAction} />
				{brand()}
			</Show>
			<Show when={waiting()} fallback={statusDisplay()}>{(request) => statusRow(request())}</Show>
			<Show when={!waiting() && data().alerts.length > 0 && faceStatus() !== "failed"}>
				<Row width={props.width} value={`${data().alerts.length > 1 ? `+${data().alerts.length - 1} · ` : ""}${data().alerts[0]}`}
					palette={colors()} tint={colors().fail} ascii={ascii()} action={() => openPanel("alerts")} />
			</Show>
			<Row label="AGENTS" width={props.width} palette={colors()} ascii={ascii()} action={toggleAgents}
				value={`${settings().sections ? settings().agentsCollapsed ? "+ " : "- " : ""}${agentText()}`} />
			<Show when={mode() === "short"} fallback={<>
				<For each={shownQuotas()} fallback={row("LIMITS", () => "Unavailable", () => colors().label, () => openPanel("limits"))}>{(quota) =>
					<Row label="LIMITS" width={props.width} palette={colors()} ascii={ascii()}
						value={quotaValue(quota)} tint={quotaTint(quota)} action={() => openPanel("limits")} />}
				</For>
				<Row label="CONTEXT" width={props.width} palette={colors()} ascii={ascii()} action={() => openPanel("context")}
					value={contextValue()} tint={contextTint()} />
			</>}>
				<Row label="LIMITS" width={props.width} palette={colors()} ascii={ascii()} action={() => openPanel("limits")}
					value={shortLimitContext()} tint={relevantQuotas().length ? quotaTint(relevantQuotas()[0]) : colors().label} />
			</Show>
			<Show when={settings().sections && !settings().agentsCollapsed && treeRows().length > 0 && (!face() || mode() === "compact" || full())}>
				<For each={treeRows()}>{(node) =>
					<Row width={props.width} palette={colors()} ascii={ascii()}
						action={() => props.host.goTo(props.id, node.id, "ultron.timeline")}
						value={`${node.prefix}${node.agent ?? node.name} ${blocked().has(node.id) ? "WAIT" : node.state} ${duration(node.end - node.start)}`}
						tint={blocked().has(node.id) ? colors().warn : node.state === "FAIL" ? colors().fail : colors().text} />
				}</For>
				<Show when={agents().total > treeRows().length}>
					{row("", () => `+${agents().total - treeRows().length} background · /ultron`, () => colors().label, () => openPanel("timeline"))}
				</Show>
			</Show>
			<Show when={!face()}>{brand()}</Show>
			<Show when={!face() || mode() === "compact" || full()}>{row("MODEL", () => current().selected ? modelLabel(current().selected!.id) : "Unknown", undefined, () => openPanel("model"))}</Show>
			</Show>
			<Show when={showBottom()}>
			<Show when={mode() === "full" || mode() === "compact"} fallback={row("WORKSPACE", () => {
				const local = data().workspace.current
				return local ? `${gitText(data().workspace)} · ${duration(props.host.tick[0]() - local.observedAt)} ago` : gitText(data().workspace)
			}, undefined, () => openPanel("workspace"))}>
				<Workspace host={props.host} id={props.id} width={props.width} mode={mode()} palette={colors()} />
			</Show>
			<Show when={full() && activeReviews().length > 0} fallback={row("REVIEW", reviewSummary, () => reviews().blockers.length ? colors().warn : undefined, () => openPanel("reviews"))}>
				<Heading name="REVIEWS" size={props.width} palette={colors()} action={() => openPanel("reviews")} />
				<For each={activeReviews().slice(0, 2)}>{(card) =>
					<Row width={props.width} value={reviewText(card, props.host.tick[0]())}
						palette={colors()} tint={nextAction(card.result, props.host.tick[0]()).startsWith("FAIL") ? colors().fail : undefined} ascii={ascii()}
						action={() => openPanel("reviews", card.key)} />
				}</For>
			</Show>
			</Show>
			<Show when={!props.inPanel && showTop()}>
				<Row width={props.width} palette={colors()} ascii={ascii()}
					action={() => props.host.hasOrigin(props.id) ? props.host.returnTo(props.id) : openPanel(data().alerts.length ? "alerts" : "dashboard")}
					value={props.host.hasOrigin(props.id) ? "/ultron-return · origin" : data().alerts.length ? "/ultron-alerts · details" : "/ultron-dashboard · details"}
					tint={colors().label} />
			</Show>
		</Show>
	</box>
}

export function Sidebar(props: { host: Host; id: string; part?: "top" | "bottom" }) {
	const terminal = useTerminalDimensions()
	const [width, setWidth] = createSignal(0)
	let box: BoxRenderable | undefined
	onMount(() => {
		const release = props.host.mountView()
		if (box) setWidth(box.width)
		onCleanup(release)
	})
	if (props.part !== "bottom") {
		createEffect(() => {
			const { width: columns, height: rows } = terminal()
			if (width() > 0) sidebarModes.set(props.host, viewMode(props.host, width(), rows - 6, columns, rows))
		})
		onCleanup(() => sidebarModes.delete(props.host))
	}
	return <box ref={(element) => { box = element }} onSizeChange={() => setWidth(box?.width ?? 0)}
		flexDirection="column" alignSelf="stretch" flexShrink={0}>
		<Dashboard host={props.host} id={props.id} width={width()} part={props.part ?? "top"}
			height={terminal().height - 6} columns={terminal().width} rows={terminal().height} />
	</box>
}

export function SidebarBottom(props: { host: Host; id: string }) {
	return <Sidebar host={props.host} id={props.id} part="bottom" />
}

export function Footer(props: { host: Host; id: string }) {
	const terminal = useTerminalDimensions()
	const snapshot = createMemo(() => summary(props.host, props.id, props.host.tick[0](), false))
	const value = () => {
		const { state, pending } = snapshot()
		if (pending.rows.length || state.startsWith("FAIL")) return pending.rows.length ? "Ultron WAIT" : "Ultron FAIL"
		if (props.host.hasOrigin(props.id)) return "/ultron-return"
		return "Ultron (Ctrl+P)"
	}
	return <Show when={props.host.preferences[0].footer && terminal().width >= 78 && value()}>
		<text height={1} flexShrink={1} truncate wrapMode="none" fg={palette(props.host).info}>{clip(value(), 20, measure)}</text>
	</Show>
}
// last modified by AI tools on 2026-12-16

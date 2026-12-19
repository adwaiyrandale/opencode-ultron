export type QuotaWindow = {
	provider: "Codex CLI" | "OpenCode"
	name: string
	usedPercent: number
	resetsAt: number
	spent?: number
	limit?: number
	unit?: string
}

export type TrafficTone = "green" | "yellow" | "red"

export function trafficColor(tone: TrafficTone, monochrome = false) {
	if (monochrome) return undefined
	return tone === "green" ? "#16a34a" : tone === "yellow" ? "#ca8a04" : "#dc2626"
}

type Obj = Record<string, unknown>
const object = (value: unknown): Obj | undefined =>
	value && typeof value === "object" && !Array.isArray(value) ? value as Obj : undefined
const finite = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined

function periodName(minutes: number | undefined, fallback: string) {
	if (minutes === 300) return "5h"
	if (minutes === 1440) return "Daily"
	if (minutes === 10080) return "Weekly"
	if (minutes === 43200) return "Monthly"
	return fallback
}

function codexWindow(value: unknown, fallback: string): QuotaWindow | undefined {
	const row = object(value)
	if (!row) return
	const usedPercent = finite(row.usedPercent ?? row.used_percent)
	const reset = finite(row.resetsAt ?? row.resets_at)
	if (usedPercent === undefined || reset === undefined) return
	const minutes = finite(row.windowDurationMins ?? row.window_duration_mins)
	return {
		provider: "Codex CLI",
		name: periodName(minutes, fallback),
		usedPercent: Math.max(0, usedPercent),
		resetsAt: reset * (reset < 10_000_000_000 ? 1000 : 1),
	}
}

function codexSnapshot(snapshot: unknown, label: string): QuotaWindow[] {
	const value = object(snapshot)
	if (!value) return []
	const primary = codexWindow(value.primary, `${label} primary`)
	const secondary = codexWindow(value.secondary, `${label} secondary`)
	return [primary, secondary].filter((item): item is QuotaWindow => !!item)
}

export function parseCodexLimits(input: unknown): QuotaWindow[] {
	const response = object(input)
	if (!response) return []
	const byId = object(response.rateLimitsByLimitId ?? response.rate_limits_by_limit_id)
	const windows = byId
		? Object.entries(byId).flatMap(([id, value]) => {
			const snapshot = object(value)
			const label = String(snapshot?.limitName ?? snapshot?.limit_name ?? id)
			return codexSnapshot(value, label)
		})
		: codexSnapshot(response.rateLimits ?? response.rate_limits, "Codex")
	return [...new Map(windows.map((item) => [`${item.name}:${item.resetsAt}`, item])).values()]
}

function openCodeWindow(value: unknown, name: string): QuotaWindow | undefined {
	const row = object(value)
	if (!row) return
	const usedPercent = finite(row.percent)
	const resetsAt = finite(row.resetsAt)
	if (usedPercent === undefined || resetsAt === undefined) return
	return { provider: "OpenCode", name, usedPercent: Math.max(0, usedPercent), resetsAt }
}

export function parseOpenCodeLimits(input: unknown): QuotaWindow[] {
	const response = object(input)
	const data = object(response?.data)
	if (!data) return []
	const go = object(data.go)
	const windows = go ? [
		openCodeWindow(go.rolling, "5h"),
		openCodeWindow(go.weekly, "Weekly"),
		openCodeWindow(go.monthly, "Monthly"),
	].filter((item): item is QuotaWindow => !!item) : []
	const budgets = Array.isArray(data.budgets) ? data.budgets : []
	for (const item of budgets) {
		const budget = object(item)
		const spent = finite(budget?.spent)
		const limit = finite(budget?.limit)
		const resetsAt = finite(budget?.resetsAt)
		if (spent === undefined || limit === undefined || resetsAt === undefined || limit <= 0) continue
		windows.push({
			provider: "OpenCode",
			name: "Budget",
			usedPercent: spent / limit * 100,
			resetsAt,
			spent,
			limit,
			unit: "USD",
		})
	}
	return windows
}

export function remainingPercent(window: QuotaWindow) {
	return Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)))
}

export function quotaTone(window: QuotaWindow) {
	const left = remainingPercent(window)
	return left > 50 ? "green" as const : left < 25 ? "red" as const : "yellow" as const
}

export function resetHint(resetsAt: number, now: number) {
	const remaining = Math.max(0, resetsAt - now)
	if (remaining >= 24 * 60 * 60 * 1000) {
		return `resets ${new Date(resetsAt).toLocaleDateString("en-US", { weekday: "short" })}`
	}
	const minutes = Math.ceil(remaining / 60_000)
	if (minutes >= 60) {
		const hours = Math.floor(minutes / 60)
		const rest = minutes % 60
		return `resets in ${hours}h${rest ? `${rest}m` : ""}`
	}
	return `resets in ${minutes}m`
}

export type Change = { path: string; previous?: string; added?: number; deleted?: number; binary: boolean }
export type StatusEntry = { path: string; previous?: string; index: string; work: string; conflict: boolean }

export function parseNumstat(text: string): Change[] {
	const fields = text.split("\0")
	const changes: Change[] = []
	for (let i = 0; i < fields.length - 1; i++) {
		const record = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i])
		if (!record) throw new Error("Invalid Git numstat")
		const [, added, deleted, name] = record
		const previous = name ? undefined : fields[++i]
		const path = name || fields[++i]
		if (!path || previous === "") throw new Error("Missing Git path")
		changes.push({
			path, ...(previous === undefined ? {} : { previous }),
			...(added === "-" ? {} : { added: Number(added) }),
			...(deleted === "-" ? {} : { deleted: Number(deleted) }),
			binary: added === "-" || deleted === "-",
		})
	}
	return changes
}

const conflicts = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"])

export function parseStatus(text: string): StatusEntry[] {
	const fields = text.split("\0")
	const entries: StatusEntry[] = []
	for (let i = 0; i < fields.length - 1; i++) {
		const entry = fields[i]
		if (entry[2] !== " " || entry.length < 4) throw new Error("Invalid Git status")
		const code = entry.slice(0, 2)
		const previous = /[RC]/.test(code) ? fields[++i] : undefined
		entries.push({
			path: entry.slice(3), ...(previous === undefined ? {} : { previous }),
			index: code[0], work: code[1], conflict: conflicts.has(code),
		})
	}
	return entries
}

export type Worktree = { path: string; branch?: string; head?: string; detached: boolean; prunable: boolean; changed?: number; untracked?: number; ahead?: number; behind?: number }

export function parseWorktrees(text: string): Worktree[] {
	return text.split("\0\0").flatMap((record) => {
		const fields = record.split("\0")
		const path = fields[0].startsWith("worktree ") ? fields[0].slice(9) : ""
		if (!path) return []
		const branch = fields.find((value) => value.startsWith("branch refs/heads/"))?.slice(18)
		const head = fields.find((value) => value.startsWith("HEAD "))?.slice(5)
		return [{ path, ...(branch ? { branch } : {}), ...(head ? { head } : {}), detached: fields.includes("detached"), prunable: fields.some((value) => value.startsWith("prunable")) }]
	})
}

export function summarize(status: readonly StatusEntry[]) {
	const untracked = new Set(status.filter(({ index }) => index === "?").map(({ path }) => path)).size
	const tracked = status.filter(({ index }) => index !== "?" && index !== "!")
	return { changed: new Set(tracked.map(({ path }) => path)).size, untracked, conflicts: new Set(tracked.filter((entry) => entry.conflict).map(({ path }) => path)).size }
}

export function churn(files: readonly Change[]) {
	return files.reduce((total, file) => ({
		added: total.added + (file.added ?? 0), deleted: total.deleted + (file.deleted ?? 0), binary: total.binary + Number(file.binary),
	}), { added: 0, deleted: 0, binary: 0 })
}

export function heat(value: number, max: number, ascii = false): string {
	const filled = max > 0 && Number.isFinite(value) && Number.isFinite(max) ? Math.min(8, Math.max(0, Math.round(8 * value / max))) : 0
	const dark = Math.round(filled * 0.6)
	return (ascii ? "#" : "▓").repeat(dark) + (ascii ? "+" : "▒").repeat(filled - dark) + (ascii ? "." : "░").repeat(8 - filled)
}

export function checkCommand(command: string): string | undefined {
	// Only one simple invocation; shell operators, substitutions and quotes are ambiguous.
	if (!/^[\w./ -]{1,240}$/.test(command)) return
	const [executable, action, ...args] = command.trim().split(/ +/)
	const runner = executable.replace(/^\.\//, "")
	if ([action, ...args].some((arg) => /^--?(?:h|v|help|version|watch|updateSnapshot|fix|list|list-tests|collect-only|co|dry-run|n|no-run|showConfig|print-config)$/i.test(arg ?? ""))) return
	if (/^(pytest|ctest|tox)$/.test(runner)) return runner
	if (/^(npm|pnpm|yarn|bun|make|cargo|go|mvnw?|gradlew?|gradle|dotnet|bazel)$/.test(runner)) {
		const goal = action === "run" ? args[0] : action
		if (/^(?:test|build|lint|check|verify|validate|compile|typecheck)$/.test(goal ?? "")) return `${runner} ${goal}`
	}
}

export function validFooter(line: string, marker: string): boolean {
	const match = /^(\/\/|#) last modified by AI tools on (\d{4}-\d{2}-\d{2})$/.exec(line)
	if (!match || match[1] !== marker || match[2].startsWith("0000")) return false
	const date = new Date(`${match[2]}T00:00:00.000Z`)
	return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === match[2]
}

export function patchPaths(patch: string): string[] {
	if (patch.length > 256 * 1024) return []
	return [...new Set(patch.split("\n").flatMap((line) => {
		const path = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/.exec(line)?.[1]
		return path && !path.includes("\0") ? [path] : []
	}))].slice(0, 100)
}
// last modified by AI tools on 2026-12-16

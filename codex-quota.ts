import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { parseCodexLimits, type QuotaWindow } from "./quota.ts"

type Reply = { id?: number; result?: unknown; error?: { message?: string } }

export async function codexLimits(command = process.env.ULTRON_CODEX_BIN || "codex"): Promise<QuotaWindow[]> {
	const child = spawn(command, ["app-server", "--listen", "stdio://"], {
		stdio: ["pipe", "pipe", "ignore"],
	})
	const lines = createInterface({ input: child.stdout })
	let nextID = 0
	const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
	let closed: Error | undefined
	child.once("error", (error) => { closed = error })
	child.once("exit", (code) => {
		closed = new Error(`Codex app-server exited (${code ?? "unknown"})`)
		for (const item of pending.values()) item.reject(closed)
		pending.clear()
	})
	lines.on("line", (line) => {
		let message: Reply
		try { message = JSON.parse(line) as Reply } catch { return }
		if (typeof message.id !== "number") return
		const item = pending.get(message.id)
		if (!item) return
		pending.delete(message.id)
		if (message.error) item.reject(new Error(message.error.message ?? "Codex app-server request failed"))
		else item.resolve(message.result)
	})
	const request = (method: string, params: unknown, timeout = 12_000) => {
		if (closed || child.stdin.destroyed) return Promise.reject(closed ?? new Error("Codex app-server is closed"))
		const id = ++nextID
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id)
				reject(new Error("Codex app-server request timed out"))
			}, timeout)
			pending.set(id, {
				resolve: (value) => { clearTimeout(timer); resolve(value) },
				reject: (error) => { clearTimeout(timer); reject(error) },
			})
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (error) => {
				if (!error) return
				pending.delete(id)
				clearTimeout(timer)
				reject(error)
			})
		})
	}
	try {
		await request("initialize", {
			clientInfo: { name: "ultron", title: "Ultron quota display", version: "0.1.0" },
			capabilities: { experimentalApi: false },
		})
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} })}\n`)
		return parseCodexLimits(await request("account/rateLimits/read", null))
	} catch {
		return []
	} finally {
		lines.close()
		child.kill()
	}
}

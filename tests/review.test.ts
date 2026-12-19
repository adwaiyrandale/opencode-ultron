import { expect, test } from "bun:test"
import fixture from "../fixtures/reviews.json"
import { nextAction, pushTargets, reviewKey, ReviewService, reviewSettings } from "../review-service.ts"
import { decoded } from "../rpc.ts"

const origin = "https://reviews.example.invalid"
const now = 1797400000000
const signal = new AbortController().signal

test("Gerrit XSSI and same-revision readiness; old message does not fail current gate", async () => {
	const captured: URL[] = []
	const request = async (input: URL, options: RequestInit) => {
		captured.push(input)
		expect(options.redirect).toBe("error")
		expect(input.origin).toBe(origin)
		return new Response(`)]}'\n${JSON.stringify(fixture.gerrit)}`)
	}
	const service = new ReviewService({ gerrit: { origin, authorization: "Basic fixture" } }, request, () => now)
	const result = await service.read({ provider: "gerrit", id: "451" }, signal)
	expect(captured).toHaveLength(1)
	expect(nextAction(result, now)).toBe("READY")
	expect(nextAction(result, now + 331_000)).toStartWith("STALE")
	expect(decoded.review(result)).toEqual(result)
	if (!("review" in result)) throw new Error("missing fixture review")
	expect(reviewKey(result.review)).not.toBe(reviewKey({ ...result.review, origin: "https://other.example.invalid" }))
})

test("Bitbucket paging, encoded branch, concurrent coalescing, coherent revision", async () => {
	const prefix = "/rest/api/1.0/projects/DEMO/repos/project/pull-requests"
	const calls: URL[] = []
	const request = async (url: URL) => {
		calls.push(url)
		if (url.pathname === prefix) {
			expect(url.searchParams.get("at")).toBe("refs/heads/topic/unicode-測")
			return Response.json(url.searchParams.get("start") === "0" ? { values: [], isLastPage: false, nextPageStart: 17 } :
				{ values: [fixture.bitbucket], isLastPage: true })
		}
		if (url.pathname.endsWith("/activities")) return Response.json({ values: [], isLastPage: true })
		if (url.pathname.endsWith("/merge")) return Response.json({ canMerge: true, conflicted: false, vetoes: [] })
		if (url.pathname.startsWith("/rest/build-status")) return Response.json({
			values: [{ key: "build", state: "SUCCESSFUL" }, { key: "sonar", state: "SUCCESSFUL" }], isLastPage: true,
		})
		return Response.json(fixture.bitbucket)
	}
	const service = new ReviewService({ bitbucket: { origin, authorization: "Bearer fixture" } }, request, () => now)
	const target = { provider: "bitbucket" as const, project: "DEMO", repo: "project", branch: "topic/unicode-測" }
	const [first, second] = await Promise.all([service.read(target, signal), service.read(target, signal)])
	expect(nextAction(first, now)).toBe("READY")
	expect(second).toEqual(first)
	expect(calls).toHaveLength(7)
})

test("local-only empty, auth/rate limit, redacted errors, candidate origin and schema", async () => {
	let count = 0
	const request = async () => {
		count++
		return new Response("private", { status: 429, headers: { "retry-after": "7200" } })
	}
	const configuration = { GERRIT_BASE_URL: origin, GERRIT_USER: "fixture", GERRIT_HTTP_PASSWORD: "fixture" }
	const target = { provider: "gerrit" as const, id: "451" }
	const disabled = new ReviewService(reviewSettings({ ...configuration, ULTRON_LOCAL_ONLY: "1" }, ["gerrit"]), request, () => now)
	expect(await disabled.read(target, signal)).toEqual({ error: "unconfigured" })
	expect(count).toBe(0)
	const enabled = new ReviewService(reviewSettings(configuration, ["gerrit"]), request, () => now)
	expect(await enabled.read(target, signal)).toEqual({ error: "rate-limit", retryAt: now + 7_200_000 })
	await enabled.read(target, signal)
	expect(count).toBe(1)
	expect(pushTargets(`remote: ${origin}/c/project/+/451\nremote: https://other.example.invalid/c/project/+/451`, { gerrit: origin }))
		.toEqual([{ provider: "gerrit", project: "project", id: "451" }])
	expect(() => decoded.target({ ...target, token: "fixture" })).toThrow("Invalid Ultron RPC payload")
})
// last modified by AI tools on 2026-12-16

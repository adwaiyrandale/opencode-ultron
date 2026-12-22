import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { GitService } from "../git-service.ts"
import { checkCommand, heat, parseNumstat, parseStatus, patchPaths, validFooter } from "../nimbus-model.ts"

const temporary: string[] = []
afterEach(async () => {
	for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true })
})

test("NUL parsers preserve tabs, newlines, rename destinations and unknown binary churn", () => {
	expect(parseNumstat("10\t2\ta\tb\0-\t-\tbin\0" + "0\t0\t\0old\nname\0new\0")).toEqual([
		{ path: "a\tb", added: 10, deleted: 2, binary: false },
		{ path: "bin", binary: true },
		{ path: "new", previous: "old\nname", added: 0, deleted: 0, binary: false },
	])
	expect(parseStatus("R  new\0old\0UU name\nx\0?? 測\0")).toEqual([
		{ path: "new", previous: "old", index: "R", work: " ", conflict: false },
		{ path: "name\nx", index: "U", work: "U", conflict: true },
		{ path: "測", index: "?", work: "?", conflict: false },
	])
	expect(checkCommand("npm run test")).toBe("npm test")
	expect(checkCommand("echo 'pytest'")).toBeUndefined()
	expect(checkCommand("npm test | cat")).toBeUndefined()
	expect(checkCommand("npm install")).toBeUndefined()
	expect(patchPaths("*** Update File: old\n*** Move to: new\n+*** Add File: noise")).toEqual(["old", "new"])
	expect(validFooter("// last modified by AI tools on 2024-02-29", "//")).toBe(true)
	expect(validFooter("// last modified by AI tools on 2026-02-29", "//")).toBe(false)
	expect(heat(0, 0)).toBe("░░░░░░░░")
})

test("actual Git: unborn, staged rename, binary diff, untracked, detached worktree and footer", async () => {
	const temp = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "nimbus-repo-"))
	temporary.push(temp)
	const root = join(temp, "repo")
	const other = join(temp, "second")
	await mkdir(root)
	const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" })
	const service = new GitService()
	expect((await service.read(root)).state).toBe("not-repo")
	git("init", "-q", "-b", "main")
	expect(await service.read(root)).toMatchObject({ state: "ok", unborn: true, branch: "main", changed: 0 })
	const nested = join(root, "src", "nested")
	await mkdir(nested, { recursive: true })
	expect(await service.read(nested)).toMatchObject({ state: "ok", root: await realpath(root), branch: "main" })
	await writeFile(join(root, "old\tname.ts"), "const a = 1\r\n// last modified by AI tools on 2024-02-29\r\n\r\n")
	await writeFile(join(root, "image"), Buffer.from([0, 1, 2]))
	git("add", ".")
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture")
	git("worktree", "add", "--detach", "-q", other)
	git("mv", "old\tname.ts", "new\nname.ts")
	await writeFile(join(root, "image"), Buffer.from([0, 1, 3]))
	await writeFile(join(root, "測.txt"), "new")
	await symlink(join(root, "new\nname.ts"), join(root, "link.ts"))
	const result = await service.read(root)
	expect(result).toMatchObject({
		state: "ok", unborn: false, mixed: false, changed: 2, untracked: 2, conflicts: 0, worktreeCount: 2, otherScanned: 1,
		index: [{ path: "new\nname.ts", previous: "old\tname.ts" }], work: [{ path: "image", binary: true }],
		footer: { checked: 2, passed: 1, unavailable: 1 },
	})
	expect(await service.read(other)).toMatchObject({ state: "ok", detached: true, worktreeCount: 2 })
	await writeFile(join(root, "測.txt"), "edit")
	const changed = await service.read(root)
	if (result.state !== "ok" || changed.state !== "ok") throw new Error("Git fixture did not scan")
	expect(changed.fingerprint).not.toEqual(result.fingerprint)
	const diff = await service.diff(root, "new\nname.ts", new AbortController().signal)
	expect(diff).toMatchObject({ state: "ok", staged: expect.stringContaining("const a = 1"), unstaged: "" })
	expect(await service.diff(root, "../outside", new AbortController().signal)).toEqual({ state: "denied" })
	expect(git("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0")).toHaveLength(6)
})
// last modified by AI tools on 2026-12-16

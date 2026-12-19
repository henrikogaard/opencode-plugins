import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { run } from "../src/server/exec"

function resolveRealFrom(specifier: string, fromFileOrDir: string): string {
  const dir = fromFileOrDir.endsWith(".js") || fromFileOrDir.endsWith(".cjs") || fromFileOrDir.endsWith(".mjs")
    ? dirname(fromFileOrDir)
    : fromFileOrDir
  return realpathSync(Bun.resolveSync(specifier, dir))
}

const pluginEntry = resolveRealFrom("@opencode/plugin", import.meta.dir)
const utilPkgDir = dirname(resolveRealFrom("@opencode/util/package.json", pluginEntry))
const pacoteEntry = resolveRealFrom("pacote", utilPkgDir)
const runScriptEntry = resolveRealFrom("@npmcli/run-script", pacoteEntry)
const solidPluginEntry = resolveRealFrom("vite-plugin-solid", import.meta.dir)

describe("workspace dependency overrides smoke", () => {
  test("executes tar, glob, and minimatch from overridden transitive consumers", async () => {
    const tarPath = resolveRealFrom("tar", pacoteEntry)
    const globPath = resolveRealFrom("glob", utilPkgDir)
    const minimatchPath = resolveRealFrom("minimatch", utilPkgDir)

    const tar = (await import(pathToFileURL(tarPath).href)) as {
      c: (opts: { file: string; cwd: string; gzip?: boolean }, files: string[]) => Promise<void>
      x: (opts: { file: string; cwd: string }) => Promise<void>
    }
    const { globSync } = (await import(pathToFileURL(globPath).href)) as {
      globSync: (pattern: string | string[], opts: { cwd: string; posix?: boolean }) => string[]
    }
    const { minimatch } = (await import(pathToFileURL(minimatchPath).href)) as {
      minimatch: (target: string, pattern: string) => boolean
    }

    expect(minimatch("packages/workbench/src/index.ts", "packages/**/*.ts")).toBe(true)
    expect(minimatch("packages/workbench/dist/gui.cjs", "packages/**/*.ts")).toBe(false)

    const workDir = mkdtempSync(join(tmpdir(), "workbench-overrides-"))
    try {
      const srcDir = join(workDir, "src")
      const outDir = join(workDir, "out")
      mkdirSync(join(srcDir, "nested"), { recursive: true })
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(srcDir, "nested", "hello.txt"), "override-smoke-ok\n", "utf8")
      writeFileSync(join(srcDir, "nested", "skip.log"), "ignored\n", "utf8")

      const matched = globSync("**/*.txt", { cwd: srcDir, posix: true })
      expect(matched).toEqual(["nested/hello.txt"])

      const archivePath = join(workDir, "bundle.tgz")
      await tar.c({ file: archivePath, cwd: srcDir, gzip: true }, matched)
      await tar.x({ file: archivePath, cwd: outDir })
      expect(readFileSync(join(outDir, "nested", "hello.txt"), "utf8")).toBe("override-smoke-ok\n")
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  test("resolves and executes overridden node-gyp --version", async () => {
    const nodeGypPkgPath = resolveRealFrom("node-gyp/package.json", runScriptEntry)
    const nodeGypPkg = JSON.parse(readFileSync(nodeGypPkgPath, "utf8")) as {
      version: string
      bin: string | { "node-gyp": string }
    }
    const binRelPath =
      typeof nodeGypPkg.bin === "string" ? nodeGypPkg.bin : nodeGypPkg.bin["node-gyp"]
    const nodeGypBin = join(dirname(nodeGypPkgPath), binRelPath)

    const result = await run("node", [nodeGypBin, "--version"], { timeout: 10_000 })
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe(`v${nodeGypPkg.version}`)
    expect(nodeGypPkg.version.startsWith("13.")).toBe(true)
  })

  test("keeps @babel/core compatible with overridden semver floor", () => {
    const solidRequire = createRequire(solidPluginEntry)
    const babelEntry = solidRequire.resolve("@babel/core")
    const babelRequire = createRequire(babelEntry)
    const semver = babelRequire("semver") as {
      satisfies: (v: string, range: string) => boolean
    }
    const babel = solidRequire("@babel/core") as {
      transformSync: (
        code: string,
        opts: { configFile: boolean; babelrc: boolean },
      ) => { code?: string | null } | null
    }

    expect(semver.satisfies("7.8.6", ">=7.8.6")).toBe(true)
    const transformed = babel.transformSync("const x = 1 + 2;", {
      configFile: false,
      babelrc: false,
    })
    expect(transformed?.code).toContain("const x = 1 + 2;")
  })
})

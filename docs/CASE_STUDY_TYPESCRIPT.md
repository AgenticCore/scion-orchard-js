# Case Study: Auditing the TypeScript Compiler, Go Version (`69,907` files) with Scion-orchard

To test Scion-orchard on a large codebase of a different shape, we ingested `TypeScript-main`, the Go version of the TypeScript compiler (`69,907` files, `221 MiB`), and ran `orchard graph build`, `orchard search`, `orchard affected`, and `orchard trace` on a Windows desktop.

---

## 1. Benchmark Results

| Step | Time | Result |
|---|---|---|
| `orchard graph build` | **4m 37s** (`277.5s`), peak RAM `3,053 MB` | Built **`232,802` pieces**, **`325,326` links**, and **`172,983` distinct words** across `69,870` files (`derived.sqlite`, `254 MiB` on disk) |
| `orchard search` (five patterns) | **3.1s to 19.7s** each | `exec.Command` `8.5s`, `eval` `19.7s`, `spawnProcess` `3.1s`, `RunExternalCode` `9.5s`, `ValidatePackageName` `4.2s`, all once the index was complete |
| `orchard affected "newContentMapperHost"` | **4.7s** | Returned `51` pieces |
| `orchard trace "spawnProcess" --inward` | **1.4s** | Followed the links inward from `spawnProcess` |

On intake, `6` secret-looking values were masked, all in test data; no file was held.

This build was measured **before** the final memory and word-helper fixes, so it does not show their gain. It also stops at the bound of `50,000` files for the word index in one build; the remaining files were indexed by the first searches.

---

## 2. Production Audit

We ran `orchard search` over the production code and read each production hit in the source. Result: **no real vulnerability**.

| Pattern | Where | Verdict |
|---|---|---|
| `eval` / `new Function` | only `lib.es5.d.ts` (a type declaration) | Not in real code |
| Program started from a package's `contentMapper.exec` | `tsc/internal/contentmapper/hostimpl.go:326` | Gated: the editor session runs it only when the workspace is trusted (`RunExternalCode`, `tsc/internal/project/session.go:206`). The command-line compiler runs it by design. |
| Automatic `npm install` of type packages | `tsc/internal/project/ata/ata.go:276` | Names are checked by `ValidatePackageName`, must be on the types registry list, and install runs with `--ignore-scripts`. |

---

## 3. Known Limit

`orchard affected` misses a caller that hands a function on as a value (`return spawnProcess` in `tsc/cmd/tsc/platform.go:33`). `orchard search` finds it. This is a known limit, planned for v1.1.

---

Machine for this run: Windows 11 desktop, `6` logical cores, `15.9 GB` RAM, Node `v24.16.0`.

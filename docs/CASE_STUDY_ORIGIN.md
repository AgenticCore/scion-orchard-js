# Case Study: Auditing OpenShift Origin (`50,578` files) with Scion-orchard

To test Scion-orchard on a second large Go monorepo, we ingested `origin-main` (`50,578` files, `572 MiB`, `38,654` of them in `vendor/`) into a fresh store and ran `orchard read`, `orchard graph build`, `orchard search`, and `orchard affected` on a Windows desktop.

---

## 1. Benchmark Results

| Step | Time | Result |
|---|---|---|
| `orchard read` | **3m 03s** (`182.7s`), peak RAM `625 MB` | Ingested all `50,578` files into a fresh store; masked `192` secret-looking values on intake (`183` in `vendor/`, `9` outside it) |
| `orchard graph build` | **18m 10s** (`1,076.5s` + `13.2s`), peak RAM `3,270 MB` | The first build stops at the bound of `50,000` files for the word index in one build; a second `orchard graph build` of `13.2s` finished it. Built **`1,000,508` pieces**, **`1,149,483` links**, and **`537,111` distinct words** (`derived.sqlite`, `967 MiB` on disk) |
| `orchard search` (10 security patterns) | **3.5s to 23s** each | Slower for very common words such as `filepath.Join` |
| `orchard affected` | **0.8s to 1.8s** each | Traced the callers used in the production audit below |

All `9` masked values outside `vendor/` sat in test, example or sample data (for example `test/extended/router/certs.go` and `examples/grafana/grafana.yaml`). No real secret was found in production code.

---

## 2. Production Audit

We ran `orchard search` over the production code only (`pkg/`, `cmd/`, with `vendor/` and tests filtered out) read each hit in the source, and ran `orchard affected` on the key functions. Result: **no real vulnerability**. Origin is a test suite; the risky spots are deliberate and guarded.

| Pattern | Where | Verdict | Blast radius (`orchard affected`) |
|---|---|---|---|
| `InsecureSkipVerify` | `pkg/monitor/backenddisruption/disruption_backend_sampler.go:284`; `pkg/monitortests/network/disruptionserviceloadbalancer/monitortest.go:479`; `pkg/monitortests/network/hostconnectionintegrity/poller/poller.go:108` | Deliberate, for connectivity probes only. A guard (`wrapWithAuth`, line `296`) refuses to send a bearer token when TLS is not verified. | `monitortest.go`: `2` callers. `sampler`: see the known limit below. |
| Token logging | `test/extended/util/client.go:1125` `RedactBearerToken` | The token is replaced before the options are logged with `klog.V(4)`. | `11` callers |
| Missing timeout | `pkg/riskanalysis/cmd.go:149` `&http.Client{}` | Each request carries a `30 s` context deadline, with retries. | |
| Running outside programs | `pkg/test/extensions/util.go:199` `runImageExtract` | Test binaries come from a fixed list of paths inside the release payload image. | `7` callers |

---

## 3. Known Limit

`orchard affected` reported `0` callers for `BackendSampler.getTLSConfig`, but it is called twice (`disruption_backend_sampler.go:315` and `:329`) inside a function literal. `orchard search` finds both. This is a known limit, planned for v1.1.

---

Machine for this run: Windows 11 desktop, `6` logical cores, `15.9 GB` RAM, Node `v24.16.0`.

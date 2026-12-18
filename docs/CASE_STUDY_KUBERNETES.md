# Case Study: Auditing Kubernetes (`32,119` files) with Scion-orchard

To test Scion-orchard on an enterprise-scale Go monorepo, we ingested `kubernetes-master` (`32,119` files, `275 MiB`) and ran `orchard read`, `orchard graph rebuild`, `orchard search`, and `orchard affected` on a Windows desktop.

---

## 1. Benchmark Results

| Step | Time | Result |
|---|---|---|
| `orchard read --line work` | **87.15s** | Ingested all `32,119` files; automatically masked test private keys and secrets on intake (measured in the first run, `v0.1.0`; these fixes do not change it) |
| `orchard graph rebuild --line work` | **7m 05s** (`425.1s`), peak RAM `2,306 MB` (`2.3 GB`) | Built **`444,819` pieces**, **`687,913` links**, and **`379,506` distinct words** (`derived.sqlite`, `447.7 MiB` on disk). Before the fixes: `16m 11s` (`971.09s`) in `v0.1.0` |
| `orchard search "NewAPIServer"` | **2.1s–2.7s** | Returned exact Go function contracts and call sites across `32,119` files |
| `orchard search "InsecureSkipVerify"` | **2.8s–3.6s** | Found `37` TLS-skip locations across `pkg/`, `cmd/`, `staging/`, and tests, including the silent fail-open TLS fallback in `staging/src/k8s.io/apimachinery/pkg/util/proxy/dial.go::DialURL` |
| `orchard affected DialURL` | **1.3s–1.4s** | Traced the callers of `DialURL` with a link score of 100% |

---

## 2. Verified Findings Using Orchard Graph Queries

### Finding 1: Fail-Open TLS in `kubectl proxy` Upgrade Path (`High`)
- **Location:** `staging/src/k8s.io/apimachinery/pkg/util/proxy/dial.go` (lines `66–72`, `DialURL`, `case "https"`)
- **What Orchard found:** `orchard search "InsecureSkipVerify"` surfaced `DialURL`, where `dialer != nil && tlsConfig == nil` logs a warning and falls back to `&tls.Config{InsecureSkipVerify: true}`.
- **Blast radius (`orchard affected`):** Traced with a link score of `100%` to `staging/src/k8s.io/apimachinery/pkg/util/proxy/upgradeaware.go::dial` and `UpgradeAwareHandler.DialForUpgrade`.
- **Real-world trigger:** When `kubectl proxy` (`staging/src/k8s.io/kubectl/pkg/proxy/proxy_server.go`) connects to an HTTPS API server using system root CAs + token/OIDC/exec auth (`insecure-skip-tls-verify: false`), `transport.TLSConfigFor` (`staging/src/k8s.io/client-go/transport/transport.go`) returns `nil, nil` while `DialContext != nil`. Upgraded connections (`exec`, `attach`, `port-forward`, WebSockets) then hit `DialURL` and silently skip TLS certificate verification.
- **Remediation:** Infer `ServerName` from `dialAddr` and verify against system root CAs (`InsecureSkipVerify: false`) instead of defaulting to `InsecureSkipVerify: true`.
- *(Note: `staging/src/k8s.io/streaming/pkg/httpstream/spdy/roundtripper.go::dialURLWithTransport` has a similar `tlsConfig == nil` fallback as library-level defense-in-depth, though current in-tree Kubernetes callers pass a non-nil `TLSClientConfig`.)*

### Finding 2: Unredacted Probe Headers & Bodies in Debug Logs (`Medium` / `Low`)
- **Location:** `pkg/probe/http/http.go` (lines `121–148`, `DoHTTPProbe`, called by `httpProber.Probe` and `httpProber.ProbeH2C`)
- **What Orchard found:** `klog.V(4).Infof("Probe failed for %s with request headers %v, response body: %v", url.String(), headers, body)` logs raw `req.Header` and up to `maxRespBodyLength` of the response body whenever an HTTP probe fails and `kubelet` runs at `-v=4` or higher.
- **Remediation:** Redact sensitive header values (`Authorization`, `Cookie`, API keys) before logging at `klog.V(4)`.

### Finding 3: Missing Client Timeout & Unbounded Read in `kubeadm` Discovery (`Reliability Edge Case`)
- **Location:** `cmd/kubeadm/app/discovery/https/https.go` (lines `39–54`, `RetrieveValidatedConfigInfo`)
- **What Orchard found:** `orchard search "io.ReadAll"` + `orchard affected` traced `RetrieveValidatedConfigInfo` to `kubeadm join --discovery-file https://...` (`DiscoverValidatedKubeConfig` → `TLSBootstrapCfg`). While `httpsURL` is admin-supplied, `http.Client` omits `Timeout` (even though `discoveryTimeout` is a parameter) and `io.ReadAll(response.Body)` has no `io.LimitReader` cap.
- **Remediation:** Set `Timeout: discoveryTimeout` on `http.Client` and wrap `response.Body` with `io.LimitReader`.
- *(A minor similar unbounded `io.ReadAll(resp.Body)` appears in `cmd/kubeadm/app/util/version.go` lines `190–202` `fetchFromURL`, which already sets `Timeout: timeout` and fetches from `dl.k8s.io`.)*

---

## 3. False-Positive Filtering (Checked & Ruled Out)

Orchard search + direct source inspection also confirmed several candidate patterns were **properly protected** in production:

| Area Checked | Location | Why Ruled Out |
|---|---|---|
| **`defer` inside `untarAll` loop** | `staging/src/k8s.io/kubectl/pkg/cmd/cp/cp.go` (`L561–572`) | `outFile.Close()` is explicitly called at the end of every loop iteration (`L569`), and `untarAll` returns immediately on `io.Copy` error (`L567`), so file descriptors do not leak |
| **Weak crypto imports** | `crypto/md5`, `crypto/des`, `crypto/rc4` | Zero occurrences in Kubernetes' own `pkg/`, `cmd/`, or `staging/` production code (only in `vendor/` and `hack/testdata/`) |
| **Windows SMB credentials** | `staging/src/k8s.io/mount-utils/mount_windows.go` (`MountSensitive`, `newSMBMapping`) | Uses `sanitizedOptionsForLogging` / `sensitiveOptionsRemoved` in error messages and passes `smbpassword` via `$Env:smbpassword`, not CLI arguments |
| **HTTP request/response dumps** | `httputil.DumpRequest` / `DumpResponse` | Only in `*_test.go` / `testing/http.go` and `apf_controller_debug.go` (dumps APF queue metadata, not `Authorization` headers or bodies) |
| **Path traversal / Tar-slip** | `staging/src/k8s.io/kubectl/pkg/cmd/cp/cp.go` (`untarAll`) | Enforces `isRelative(dest, destFileName)` and skips symlinks |
| **Impersonation headers** | `staging/src/k8s.io/apiserver/pkg/endpoints/filters/impersonation/impersonation.go` | Strips `Impersonate-User/Group/UID/Extra` headers after auth and writes audit events |
| **Command execution** | `pkg/kubelet/kubelet_server_journal_linux.go` | Invokes fixed `"journalctl"` binary with slice args via `exec.CommandContext` (no shell interpolation) |

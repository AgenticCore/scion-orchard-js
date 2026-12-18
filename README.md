<p align="center">
  <img src="docs/scion-orchard-logo.png" alt="Scion-orchard: every version kept, everything connected" width="640">
</p>

# Scion-orchard

> Looking for the Native Rust edition? See [scion-orchard-rs](https://github.com/AgenticCore/scion-orchard-rs).

> **One local, key-signed store for a project's files, full history, connected notes, and code knowledge graph.**
> `v0.1.0` · `Node.js >= 24` · `0 npm dependencies` · `21 AI tools`

[Quickstart](#try-it-in-two-minutes) · [Commands](docs/COMMANDS.md) · [Case Studies](#case-studies) · [AI Tools](#using-it-with-an-ai-tool) · [Licence & Commercial Use](#licence)

People and their AI tools use it through commands, and each one gets back only what they are allowed to see.

It does three jobs that are usually done by three separate tools:

- **It keeps files and history**, as a source-control system does: every version, every change with its reason and its signer, undo, lines of work, and bringing work from one line to another.
- **It connects notes**: links between notes, tags, and notes that are marked as out of date when the code they describe changes.
- **It builds a knowledge graph**: functions, files, headings and the links between them, so that you can ask "what uses this?" and "what breaks if this changes?".

There is no screen. Everything is a command: `orchard …`.

## Who it is for, and what it is not

Scion-orchard is a framework of commands. It is made for anyone: one person with one project, a small team, or a company with many teams, people and AI tools. It does not bring its own AI model, AI agent, tools or ways of working. You connect yours, and Orchard keeps the versions, says which is what, and connects the things to each other.

It works on **files**: code of any kind (a web app, an API, database scripts), notes, documents, settings. It does not read the rows of a running database and it does not call a running API. What is in a file, it can keep, connect and answer about.

This is an early release (0.1.0). What has been proven so far is narrower than what it is made for: one person, small teams, and projects of up to about 32,000 files. Read "What is not proven" before you rely on it.

## What you need

[Node.js](https://nodejs.org) 24 or newer. Nothing else: no package is installed.

`npm test` runs the tests with Node's own `node --test`; it installs nothing either.

## Try it in two minutes

Open a terminal in this folder. The examples use one key, one store and one project folder; these four settings save you from typing them every time.

```sh
export ORCHARD_KEYS=~/orchard-demo/keys      # where your key file lives
export ORCHARD_KEY=me                        # the name of your key
export ORCHARD_STORE=~/orchard-demo/store    # the store
export ORCHARD_FOLDER=~/my-project           # the project folder you work in
alias orchard='node --disallow-code-generation-from-strings bin/orchard.mjs'
```

On Windows PowerShell, in this folder:

```powershell
$env:ORCHARD_KEYS = "$HOME\orchard-demo\keys"
$env:ORCHARD_KEY = "me"
$env:ORCHARD_STORE = "$HOME\orchard-demo\store"
$env:ORCHARD_FOLDER = "$HOME\my-project"
function orchard { node --disallow-code-generation-from-strings bin\orchard.mjs @args }
```

(`bin\orchard.cmd` and `bin/orchard` start the program the same way, if you put the folder `bin` on your path.)

The examples need a small project to read. Make one (or point `ORCHARD_FOLDER` at a project of your own and use its names in the examples):

```sh
mkdir -p ~/my-project/src ~/my-project/notes
cat > ~/my-project/src/prices.js <<'EOF'
export function withTax(price) { return price * 1.2; }
export function totalPrice(items) { return items.reduce((sum, item) => sum + withTax(item.price), 0); }
EOF
cat > ~/my-project/src/app.js <<'EOF'
import { totalPrice } from './prices.js';
export function buy(cart) { return totalPrice(cart.items); }
EOF
cat > ~/my-project/notes/pricing.md <<'EOF'
# Pricing
The tax is added in `src/prices.js::withTax`. See also [[checkout]].
EOF
```

On PowerShell, make the same three files with any editor.

```sh
orchard key make me                          # make your key; it never leaves your computer
orchard init --name my-project --class code  # make an empty store; your key owns it
orchard read --line work --reason "the first version"   # read your folder into the store
orchard history --at work                    # see the change, with who and why
orchard graph build --line work              # build the knowledge graph and the word index
```

Now ask it things:

```sh
orchard search tax --line work                         # find by name, heading, tag, or words in the text
orchard explain "src/prices.js::withTax" --line work   # what a piece is, what it uses, what uses it
orchard affected "src/prices.js::totalPrice" --line work   # what is affected if it changes
orchard trace "src/app.js::buy" --line work            # follow the links outward
orchard note links notes/pricing.md --line work        # what a note links to and names
orchard note stale --line work                         # notes that name code which has changed
```

Change a file, then:

```sh
orchard status                               # what changed in your folder
orchard read --line work --reason "why I changed it"
orchard undo --line work                     # move the line back one step; nothing is erased
orchard checkout --at work                   # bring your folder to where the line stands now
orchard verify                               # check that the whole store is sound
```

`undo` moves the line, not your folder: `checkout` writes the files. `init` and `verify` warn that there is no spare owner key; for a first try you can leave that, and `orchard help key spare` says how to make one.

`orchard help` lists every command, `orchard help COMMAND` explains one, and [docs/COMMANDS.md](docs/COMMANDS.md) has all of them on one page.

One thing to know for a store with a single person: the line `main` of a code store is guarded. A change reaches it only after another person approved it. Work on a side line such as `work`, as the examples do.

## The words

| Word | What it means here |
|---|---|
| Store | The folder where Orchard keeps everything: every version of every file, the records and the logs |
| Line | A line of work with a name, such as `main` or `work`. Git calls it a branch |
| Guarded line | A line that takes a change only after other people approved it |
| Change | One step of a line: files, a reason, and the key that signed it |
| Key | Your signature. Each person has their own; an AI has its own too |
| Piece | One thing of the knowledge graph: a function, a class, a heading, a file |
| Contract | What a piece shows to the outside: its name, inputs and outputs |
| Door | The one place where every change is checked before it is stored |
| AI actor | An AI with its own key, which belongs to a named person |
| Builder | A person who works in a store |
| Playbook | The plan of a team's work, in phases and pieces of work |
| Skill, Connector, Plugin | Things a company gives its AI: instructions, a set of tools, a bundle of both. Orchard brings none; it keeps a register of which AI may use which |

## What it does

| Area | In short |
|---|---|
| Files and history | Every change is a signed record; every content is stored once, by its hash, compressed. Checkout gives back the files byte for byte. Undo, redo, lines, named versions, stored conflicts. Work of one line is brought to another by offering it there (`propose`), by `sync`, or by `pick` for single changes; there is no command named `merge` |
| Works with Git | Import a Git branch with its history, export, compare, and answer a plain `git clone`. The commit ids stay the same, up to the first commit that holds a secret-looking value: that value is stored masked, so the ids differ from there on, and the import names each such commit |
| Rights | Who may read and write which store and folder. Shares with an end date. Every read is written to an access log. A search or a graph answer never shows, counts or hints at what the asker may not read |
| Safety | A secret-looking value is masked before it is stored. A leaked file can be hidden and purged without breaking the history. Logs are chained, so a changed row is found |
| Server | One store can be served to clones, which fetch only what they need and can also work without a connection |
| Notes | Links between notes, tags on any file, notes marked as stale when their code changes. Words inside Word, PowerPoint and Excel files (`.docx`, `.pptx`, `.xlsx`), and the text fields of pictures (`.png`, `.jpg`), films and sound (`.mp4`, `.m4a`, `.mp3`, `.wav`, `.flac`, `.ogg`) and subtitles (`.vtt`, `.srt`). Nothing is seen or heard: only the text the file carries is read. Such a file that holds a secret-looking value is held at intake, not stored |
| Knowledge graph | Declarations and links for JavaScript, TypeScript, Python, Go, Java, C#, Rust, Ruby, Markdown, HTML and CSS, and the top-level keys of JSON and YAML files; links across layers (a screen, an API route, a handler, a table), each with a score |
| People and AI | An AI actor has its own key and belongs to a named person. Its change waits until that person signs the final version. A register says which Skills, Connectors and Plugins each AI may use, with a log of every tool call; each row of that log names the session, the run and the piece of work of the call. The owner can also list which of an AI's own tools (such as running a command) may run, with the rule `actors.own_tools`; one not on the list is refused |
| Work | Items given from person to person with boards, and Playbooks: the plan of a team's work in phases, with a record of every run: notes of what worked, what changed and what blocked, decisions with their reason, shared lessons, a note on a piece for a named person, and `run brief`, one answer that gives a person or an AI who comes back to a piece of work what they need, inside a size limit |
| Search | `search` finds a piece by its name and a file by its words, also the words inside office and media files. It splits code-style names (`totalPrice` is found by `total` and `price`), and a rare word weighs more than a common one. When few files hold all your words, files that hold some of them come too, ranked lower; with `--loose` any of the words may match. `graph measure` checks the graph and the search of a small project of your own against a list you write: the links that must be found, and questions with the pieces that must come back (`orchard help graph measure` says how the list is written; no such list comes with the program) |

## Using it with an AI tool

An AI coding tool that can run commands on your computer can use Orchard directly: it types the commands above and reads the answers, which are plain text, or JSON with `--json`. That is a comfortable way for one person to use Orchard without learning its commands.

Know what that means: the answers the AI reads go wherever that AI runs. Orchard is built so that notes do not leave a company through its own doors, but it cannot see what a tool on your computer does with what a command printed. For your own projects that is your choice.

`orchard tools serve` gives an AI tool a set of 21 tools over standard input and output. An AI actor can read the store, ask the knowledge graph by itself (search, explain, trace, context, affected, impact, the links of a note, the notes that are out of date) and offer a change. Every tool reads only what the person behind the actor may read, and every call is written into a log. A tool runs only when your own Connector definition in the register lists it; `orchard tools list` prints every tool with its inputs, in plain text or as JSON, and the exact lines such a definition needs.

To connect an AI agent of any kind, its helper programs report the moments of its session with one command, `orchard session event`: the start, before and after a call, a call the agent refused itself, a change of the agent's settings (the owner and the auditor are told), a loaded file of instructions, a finished task, and the shortening of its memory (a short state card is kept before and handed back after, with a small piece of the graph). An agent's own actions that are not in the register, such as running a command or editing a file, can be recorded and refused by a rule too. Know the limit: whether such an action reads or changes is what the agent itself reports; Orchard cannot check it. `orchard help session event` says what each event takes and gives back.

`orchard ask --dry-run` shows what would be sent to a model, its size, and what would be held back, and sends nothing.

## Case Studies

To test Orchard on an enterprise-scale Go monorepo, we ingested `kubernetes-master` (`32,119` files, `275 MiB`) and built its knowledge graph on a Windows desktop:

| Step | Time | Result |
|---|---|---|
| `orchard read --line work` | **87.15s** | Ingested all `32,119` files; automatically masked test private keys and secrets on intake |
| `orchard graph rebuild --line work` | **7m 05s** (`425.1s`), peak RAM `2.3 GB` | Built **`444,819` pieces**, **`687,913` links**, and **`379,506` distinct words** (`447.7 MiB` on disk); before the fixes: `16m 11s` (`971.09s`) |
| `orchard search "NewAPIServer"` | **2.1s–2.7s** | Returned exact Go function contracts and call sites across `32,119` files |
| `orchard search "InsecureSkipVerify"` | **2.8s–3.6s** | Found `37` TLS-skip locations, pinpointing the silent fail-open TLS fallback in `staging/src/k8s.io/apimachinery/pkg/util/proxy/dial.go::DialURL` |
| `orchard affected DialURL` | **1.3s–1.4s** | Traced callers with a link score of 100% in `upgradeaware.go` (`UpgradeAwareHandler.DialForUpgrade`, `dial`), reachable via `kubectl proxy` upgrade connections (`exec`/`attach`/`port-forward`) when using system CAs + token/OIDC auth |
| `orchard search` + `trace` (logging) | `trace`: **0.9s–1.4s** | Surfaced `pkg/probe/http/http.go::DoHTTPProbe` (`httpProber.Probe` / `ProbeH2C`), which logs unredacted `req.Header` and response body at `klog.V(4)` on failed Pod `httpGet` probes |

See [docs/CASE_STUDY_KUBERNETES.md](docs/CASE_STUDY_KUBERNETES.md) for the full findings and the false positives that were checked and ruled out.

Two more, in the same shape:

- [OpenShift Origin (`origin-main`, `50,578` files)](docs/CASE_STUDY_ORIGIN.md)
- [The TypeScript compiler, Go version (`TypeScript-main`, `69,907` files)](docs/CASE_STUDY_TYPESCRIPT.md)

## What is not proven

Said plainly, so that nobody is misled:

**Scale.** It was tried on three real projects, on an ordinary Windows desktop:

| Trial | Reading the folder | First build of the graph and word index | Answers after that |
|---|---|---|---|
| A real project of about 23,000 files, 158 MB (measured during development) | about 90 seconds; 54 MB in the store | 45 to 60 minutes: 166,000 pieces, 269,000 links, a file of about 310 MB (larger than the files themselves) | `explain` and `affected` 1 to 2 seconds; `search` and `status` about 9 seconds; `note links` about 22 seconds |
| `kubernetes-master`: 32,119 files, 275 MiB | 87 seconds | 7 minutes 05 seconds: 444,819 pieces, 687,913 links, 379,506 different words, 447.7 MiB on disk | `search` 2.1 to 3.6 seconds (15 to 21 seconds for the rare name `DoHTTPProbe`); `affected` 1.3 to 1.4 seconds |
| `origin-main`: 50,578 files, 572 MiB (38,654 in `vendor/`) | 3 minutes 3 seconds | 18 minutes 10 seconds from a fresh store (one build plus a 13-second second pass to finish the word index) at peak RAM 3,270 MB: 1,000,508 pieces, 1,149,483 links, 537,111 different words, 967 MiB on disk | `search` 3.5 to 23 seconds; `affected` 0.8 to 1.8 seconds |
| `TypeScript-main`: 69,907 files, 221 MiB | not measured | 4 minutes 37 seconds (277.5 s), measured before the final memory and word-helper fixes, at peak RAM 3,053 MB: 232,802 pieces, 325,326 links, 172,983 different words, 254 MiB on disk | `search` 3.1 to 19.7 seconds; `affected` 4.7 seconds |

So on a project of that size the first build is slow, and the answers after it are fast. A second build took 2 seconds. Writing all files of the 23,000-file project out again into an empty folder took between 1 and 8 minutes. Bringing in a long Git history is slow too: about 3 commits a second, so 29,000 commits take about 3 hours.

The other limits:

- **Byte for byte, with one exception.** In the 23,000-file trial, 22,916 of 22,945 files came out exactly as they went in. The other 29 hold a value that looks like a secret (most of them made-up passwords in tests). Such a value is stored masked, on purpose, so the file comes out with the mask in its place. `orchard read` names every such file and line. A project that keeps test passwords in its code will meet this. Four more files were not read at all, because the project's own `.gitignore` names them; `orchard read --no-gitignore` reads those too.
- **Secrets are found partly by guessing.** A key in a known format (a private key, a cloud key, a token with a known start) is found by its format. Any other secret is found by its shape: a name such as `password` followed by a value that looks made up. A guess can be wrong both ways: an unusual password may pass unmasked, and a harmless value may be masked. Do not treat the scanner as your only guard, and read what `orchard read` reports. The owner of a store can accept a value that was masked wrongly, by its fingerprint, with the rule `secrets.accepted` (`orchard rules set`).
- **A merge is one change.** A merge made inside Orchard is stored as one change with its reason. The history is therefore shorter than the history Git would show for the same work.
- **Platforms.** It was only ever run on Windows. It is written to run on Linux and macOS, but that was never tried.
- **Review.** No outside person has checked the code.
- **AI models and AI agents.** The link to a model and the commands for an AI agent are there, but no real model and no real agent was ever connected. Every command was tried by itself only.
- **Large companies.** Many people working at the same moment, and very large stores, were never measured.
- **Search and context numbers.** The figures in the [CHANGELOG](CHANGELOG.md) (the known answer first for 29 of 29 questions; the full main answer in the context 88% of the time) come from small test sets made for the tests, not from real projects.
- **Single users.** The rules are made for a team: a second person approves, admins come in pairs. A person alone works on side lines and meets warnings that are meant for companies.
- **Media files.** The readers of pictures, films, sound and subtitles were tried on small files made for the tests, not on a wide range of real files from many cameras and programs.
- **One known limit.** On a clone, a file so large that it travels in pieces cannot be fetched through a share.

## Licence

Scion-orchard is published under the **Scion-orchard Community Licence** (see [LICENSE](LICENSE)). In short:

- An individual may use, copy, change and pass it on for free.
- An organisation may do the same for free while its yearly revenue is not more than 1,000,000 US dollars.
- An organisation above that needs a separate commercial licence first.
- A person who uses it for an employer counts as that employer.

The licence holds more conditions than these four lines, among them: it may not be offered to others as a paid or hosted service without a commercial licence; a changed file must say that it was changed; there are rules about contributions and about patents; and there is a time of grace when an organisation grows past the limit. Read the licence itself before you rely on it.

Because of that limit, this is a source-available licence, not an "open source" licence in the strict sense of the word. The licence text decides, not this summary.

To ask for a commercial licence, write through [this repository](https://github.com/AgenticCore/Scion-orchard) (see [LICENSE](LICENSE), section 3c).

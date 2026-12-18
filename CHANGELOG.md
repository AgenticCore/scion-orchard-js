# Changelog

## Unreleased

- **Faster cold graph build:** the newest-log checks are read once per batch of `400` files instead of once per file, and the rows of the knowledge graph are packed with Brotli quality `5` instead of `9`. Stored files keep quality `9`, and every quality unpacks the same way.
- **Quieter derived store during a full build:** it skips its write-ahead-log checkpoints and secure delete, then does one `TRUNCATE` checkpoint at the end and turns both settings back on. The signed records store is not touched.
- **Word step spread out:** the helpers on the other cores of the computer now also split the words of files, not only read them.
- **Memory budget follows the computer:** `2.5%` of total RAM (about `205 MiB` on 8 GB, `408 MiB` on 16 GB, `1.6 GiB` on 64 GB), and never more than one eighth of the free memory. The cache of rows is emptied before the word step.
- **Go and Java:** the names a file offers to the other files of its folder are worked out once and kept for up to `4,096` files, instead of again for every file. On folders with hundreds of files (vendored code) this was most of the build time.
- **New option `--helpers NUMBER`** (0 to 32) for `graph build` and `graph rebuild`: how many helper threads read files; `0` for none; the default is worked out from the cores and the free memory.
- **The graph built is the same:** every row of the Kubernetes graph (`2,680,400` rows) unpacks to the same content, and the answers of `5` searches and `affected DialURL` are byte-for-byte the same as before. Only the byte-size counters of the packed rows differ.
- **Tests:** `npm test` passes `18` of `18`.

## v0.1.0 (Initial Public Release)

- **Versioned Store & Signed History:** Content-addressed, compressed storage with key-signed changes, side lines, `undo`, `revert`, `bisect`, `shelf`, and `verify`.
- **Git Interoperability:** `git import`, `git bundle`, `git compare`, `git commit`, `git map`, and local `git serve` gateway.
- **Knowledge Graph:** Multi-language symbol and link extraction (`explain`, `trace`, `affected`, `impact`), plus cross-note links and `note stale` detection.
- **Code-aware search (BM25F-CRRF):** `search` and `brain search` rank by name, tags and text fields over code-aware word parts (`loginCheck` → `login`, `check`), counted only over what the asker may read. When a question of several words finds few files that hold them all, files that hold some of the words come too, ranked under them. In the twin-world test of this repo the known answer stands first for `29/29` questions.
- **Asked-first context packing:** the bodies of the asked pieces come first, capped at `35%` of the budget, then the short list, then more bodies if room remains. On a set of 25 questions the full main answer is in the context `88%` of the time (`0%` with a plain short list), and rare facts are still found (`92%` at 8,000 characters, against `84%`).
- **Fast, zero-leak read check:** the inputs of the read rules are loaded once per search, and a file the asker may not read is checked before it is decoded. With 3,000 denied files the read check of a search takes about `60 ms` instead of about `1.95 s` (`32x`); a twin-world test shows the answers are the same with and without those files.
- **Files read by Node alone:** `.docx`, `.pptx` and `.xlsx` (sheet names and cell text); the text fields of `.png` (tEXt, zTXt, iTXt) and `.jpg` (EXIF, XMP, comment); `.mp4`, `.m4a` (tags, chapter titles); `.mp3` (ID3v2, ID3v1); `.wav` (INFO); `.flac`, `.ogg` (Vorbis comments); and the cues of `.vtt` and `.srt` without their times. Nothing is seen or heard: only the text the format carries. A secret-looking value is masked before anything is indexed; an office, picture, film or sound file holding one is held at intake.
- **AI Actor Governance:** `orchard tools serve` (21 scoped tools), `orchard session event`, and `orchard ask --dry-run`. Each row of `tool log` names the `session`, `run` and `piece` of the call; with several open pieces nothing is guessed. The owner-signed rule `actors.own_tools` lists the own tools of an AI agent that may run (empty means every own tool may run); a tool not on a list that is not empty is refused with `own-not-allowed`.
- **Security & Access Controls:** Secret masking on `read`, leak hiding/purging, chained logs, and per-folder read/write rights.
- **Tests:** `npm test` runs Node's own `node --test`; nothing is installed.
- **Benchmarks & Documentation:** [docs/CASE_STUDY_KUBERNETES.md](docs/CASE_STUDY_KUBERNETES.md) (`32,096` files, `444,542` pieces, `687,546` links) and [docs/COMMANDS.md](docs/COMMANDS.md).

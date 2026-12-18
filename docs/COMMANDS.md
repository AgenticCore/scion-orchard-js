# The commands of scion-orchard

This file is made from the command table of the program (`src\front\commands.mjs`), by the function `commandsDoc` in `src\front\help.mjs`. Do not edit it by hand: it must say exactly what the table says.

Every command is written `orchard COMMAND [ARGUMENTS] [OPTIONS]`. Options may stand before or after the arguments. `orchard help COMMAND` (or `orchard COMMAND --help`) shows the help of one command. A refusal says what was refused, why, and the next step, and ends the program with one of the exit values below. With `--json`, the result (or the refusal) is one JSON object.

## Options of every command

| Option | Environment variable | What it is |
|---|---|---|
| `--store PATH` | `ORCHARD_STORE` | the folder of the store |
| `--with TEXT` |  | the folder of a further store of the same company, opened beside the store of --store (which is the home store: it holds the list of stores); give it once for each store |
| `--folder PATH` | `ORCHARD_FOLDER` | the working folder (default: the current folder) |
| `--keys PATH` | `ORCHARD_KEYS` | the folder of your key files (default: .orchard-keys in your home folder) |
| `--key TEXT` | `ORCHARD_KEY` | the name of your key file in the key folder (default: the only one there) |
| `--json` |  | print the result as JSON, for a program |
| `--help` |  | show the help of the command |
| `--debug` | `ORCHARD_DEBUG` | show where in the program a fault happened |
| | `ORCHARD_KEY_PASSPHRASE` | the passphrase of your key files, when they have one (never given on the command line, where others could see it) |

A command never uses a folder in your home folder unless neither the option nor the environment variable is given.

## Exit values

| Exit | Meaning | Error codes |
|---|---|---|
| 0 | done |  |
| 1 | refused: the input, or who asks, is not right | `BAD_ID`, `BAD_PATH`, `BAD_SIGNATURE`, `DIRTY`, `EXISTS`, `HIDDEN_CONTENT`, `KEY_UNSAFE`, `NEEDS_REASON`, `NEVER_AUTOMATIC`, `NOT_ALLOWED`, `NOT_LOCAL`, `NO_CHANGE`, `NO_REASON`, `NO_STORE`, `ON_HOLD`, `PLAYBOOK_RULE`, `READ_ONLY`, `SECRET`, `STAYS_INSIDE`, `TOO_BIG`, `UNKNOWN`, `USAGE`, `WAITS` |
| 2 | try again: something changed meanwhile, or is busy | `BUSY`, `CAS`, `OFFLINE`, `OVERLOAD`, `STALE` |
| 3 | damaged: stored data failed a check | `BAD_ENCODING`, `BAD_FORMAT`, `DAMAGED` |
| 4 | a fault inside scion-orchard | `FAULT` |

## Error codes

| Code | Exit | What it means | The next step |
|---|---|---|---|
| `FAULT` | 4 | A fault inside scion-orchard, not a mistake in the input. | Run "orchard verify" and report the fault with its message. |
| `BAD_ENCODING` | 3 | Bytes are not in the fixed encoding. | Run "orchard repair plan". |
| `BAD_ID` | 1 | This is not a valid id for the kind of thing asked for. | Copy the id again from the command that printed it. |
| `CAS` | 2 | Something changed since you read it. | Read the newest state and try again. |
| `BUSY` | 2 | Another writer holds the store. | Wait a moment and try again. |
| `READ_ONLY` | 1 | The store is open read-only. | Open the store for writing, or ask its owner. |
| `DAMAGED` | 3 | Stored data failed its integrity check. | Run "orchard repair plan". |
| `NO_STORE` | 1 | This folder holds no store. Nothing was created. | Run "orchard init" first, or give the right folder. |
| `EXISTS` | 1 | It exists already and is never overwritten. | Choose another name or folder. |
| `USAGE` | 1 | The command or call was not given what it needs. | Read the message, correct the input and try again. |
| `UNKNOWN` | 1 | The change, line, key or item does not exist. | List what exists and use one of those names. |
| `BAD_PATH` | 1 | A file path breaks the path rules, or cannot be applied to the files that are there. | Correct the path named in the message and try again. |
| `NOT_LOCAL` | 1 | The bytes of a content are not in this store. | Store the content first, or fetch it from the store that holds it. |
| `NO_CHANGE` | 1 | The change touches no file. | Change, add or delete at least one file, then offer the change again. |
| `NO_REASON` | 1 | The change gives no reason. | Say in a sentence why the change is made. |
| `NEEDS_REASON` | 1 | The reason is too short. | Write a longer reason: say why the change is made. |
| `TOO_BIG` | 1 | Something is larger than a limit of the store. | Make it smaller or split it; or ask the owner to raise the limit in the rule book. |
| `SECRET` | 1 | A secret was found that is not masked. Nothing was stored. | Store the file through the normal read command, which masks the value; or remove the secret. |
| `NOT_ALLOWED` | 1 | This key may not do this. | Ask the person named in the message, or the owner of the store. |
| `NEVER_AUTOMATIC` | 1 | This needs the signature of the owner, or of two admins. | Ask the owner (or two admins) to sign it. |
| `STALE` | 2 | The thing you acted on has changed since you looked at it. | Look at it again and repeat the action on what is there now. |
| `BAD_SIGNATURE` | 1 | A signature does not verify, or a key file does not open. | Sign again with the right key, or give the right passphrase. |
| `KEY_UNSAFE` | 1 | A private key file is kept in an unsafe way. | Move the key file to your own key folder, outside every project, readable by you alone. |
| `DIRTY` | 1 | The folder holds files that were changed since they were written, or files that are in the way. Nothing was written. | Read the folder into the store first (so your changes are kept), or move the files named in the message away; then try again. To overwrite them, ask for it plainly (force). |
| `HIDDEN_CONTENT` | 1 | This content was hidden or purged in this store, or it holds text that was. Nothing was stored. | Take the hidden text out of the file; or ask an admin of the store why it was hidden. |
| `STAYS_INSIDE` | 1 | This may not leave the company. Nothing was sent. | Only a code store, asked by a key that is registered for that outside door, is sent; the message says which rule held it back. Ask the owner of the store. |
| `OFFLINE` | 2 | The server did not answer. | See that the server runs ("orchard server status") and that the address is right ("orchard remote list"); then try again. |
| `OVERLOAD` | 2 | The server is at one of its limits and took nothing of this call. | Wait a moment and try again; or send less in one call. |
| `ON_HOLD` | 1 | A hold stands on this: nothing of it is removed while the hold stands. | Ask the owner or an admin about the hold named in the message ("orchard hold list"). |
| `PLAYBOOK_RULE` | 1 | The folder of a Playbook breaks a rule of Playbooks (the detail names the rule, such as PLAYBOOK_NESTED or PLAYBOOK_FORMAT). | Correct the files as the message says ("orchard playbook check FOLDER" lists every problem) and try again. |
| `WAITS` | 1 | This waits: for an approval, or for a time that has not come yet. | See what it waits for in the message; "orchard todo list" shows what waits for you. |
| `BAD_FORMAT` | 3 | A stored format is newer than this program can read. | Use a newer scion-orchard to open this store. |

## All commands

| Command | Group | What it does |
|---|---|---|
| `init` | Start | Make a new, empty store. Your key becomes the key of its owner. |
| `key make` | Keys | Make a new key file in your key folder. It never leaves your computer. |
| `key files` | Keys | List the key files in your key folder, with their key ids. |
| `key add` | Keys | Register a key in the store: a person, an AI actor or a machine. |
| `key change` | Keys | Give or take roles and rights of a registered key. |
| `key revoke` | Keys | Revoke a key: it can sign nothing from now on. This is never undone. |
| `key handover` | Keys | Start a hand-over of the store to a new owner key. It waits 7 days (14 when two admins start it), can be stopped meanwhile, and takes effect only when the new key accepts it. |
| `key list` | Keys | List the keys registered in the store, with their roles and rights. |
| `handover accept` | Keys | As the holder of the new owner key, accept a hand-over of the store after its days of waiting. Only then does it take effect. |
| `handover stop` | Keys | Stop a hand-over of the store, or a replacement of the spare, while it waits. One person is enough: stopping only narrows. |
| `handover list` | Keys | List the spare owner key and the hand-overs that wait, with when each can take effect, when it lapses and who may stop it. |
| `key spare` | Keys | Register the spare owner key (the first one takes effect at once), or replace it (that waits 7 days, and the current spare can stop it). |
| `key revoke-owner` | Keys | With the spare owner key: revoke the owner key at once, when it is lost or stolen. Everything it signed before stays valid. |
| `key take` | Keys | Emergency path: take the admin role or a right from the key of another admin, at once, while no second admin can sign. Reviewed within 7 days. |
| `key restore` | Keys | Say "no" to an emergency use: give back exactly what it took, and nothing more. The one who used the path may not use it again until the owner allows it. |
| `key take-allow` | Keys | As the owner, let a person use the emergency path again after a "no" to their emergency use. |
| `key takes` | Keys | See the uses of the emergency path: what was taken from which key, by whom, until when it is decided, and what is late. |
| `rules show` | The rule book | Show the rule book in force: every setting, its value and what it means. |
| `rules set` | The rule book | Change settings of the rule book. Only the owner signs it. |
| `read` | The working folder | Read the working folder into the store: every changed file becomes part of one change. |
| `checkout` | The working folder | Write a version of the project into the working folder, byte for byte. |
| `status` | The working folder | Show what changed in the working folder since it was last read or checked out. |
| `conflict show` | The working folder | Show the files of a change that could not be put together with newer work: for each file what kind of conflict it is, and where both sides changed the same lines, those lines of the line, of the proposal and of the common start, with their line numbers (at most 20 files, 10 places and 12 lines a side; --json names the three sides by their content ids). |
| `conflict write` | The working folder | Write the three sides of a conflict next to your file, so you can make the version you want: FILE.line (the version of the line), FILE.proposal (the version of the proposal) and FILE.base (the version both started from). Your own file is not changed. |
| `bisect` | The working folder | Find the change that broke something by halving the history: start --good A --bad B, then good, bad or skip for each version it checks out, then reset. |
| `shelf put` | The working folder | Put half-done work aside: the changed files of this folder are saved to a private side line and the folder equals its last checkout again. |
| `shelf list` | The working folder | List the work you have put aside from this folder. |
| `shelf bring` | The working folder | Bring work you put aside back into this folder, byte for byte as it was. Nothing lands. |
| `shelf drop` | The working folder | Drop work you put aside and no longer want. No history is erased: the shelf's change and its moves stay. |
| `tidy plan` | The working folder | List the files in your folder that the project does not know. Nothing is removed. |
| `tidy` | The working folder | Remove from your folder the files the project does not know, only with --yes; without it, only list them. Never a file an ignore rule protects. |
| `skipped show` | The working folder | Say which rule made the reading skip a file: the ignore file, the line and the pattern, or "not ignored". |
| `folder add` | The working folder | Open one more working folder of this store, on its own line (or as a read-only view), and give it a short name. A second folder on a line that another folder on this computer edits is refused. |
| `folder list` | The working folder | See every working folder of this store on this computer and the line each one follows, so you can see why a line is taken. |
| `folder remove` | The working folder | End a working folder and free its line. It lists the files that were never saved first, and removes the folder only when asked plainly (--yes). |
| `history` | History | Show the changes of a line, newest first, with who made them and why. It shows the main path of the line (as "git log --first-parent"): a merge is one change, and the changes it brought in from the merged line are not listed; a line under the list says how many were left out. With --all it shows every change of the history (as "git log"). When --limit cuts the list (20 when not given), a line under it says how many of how many are shown. |
| `file show` | History | Show one file as it was at a version. |
| `file list` | History | List every file a line knows, with its colour: yellow live, red deleted, gray hidden. |
| `file versions` | History | Show every version one file had on a line, with its colour. |
| `diff` | History | Show which files differ between two versions. A renamed file is one line, "renamed old -> new", as Git shows it. |
| `file diff` | History | Show the changed lines of one file between two versions, as "git diff" shows them. |
| `blame` | History | Show, for each line of a file, the change that last changed it, with who and why. It follows the file across a rename. |
| `change show` | History | Show one landed change in full: its reason, who made it, its signature facts, its files and their changed lines. |
| `history summary` | History | Show how many changes each person made on a line, or between two versions, with the first and the last date. |
| `revert` | History | Undo one chosen change by a new change: the files go back to what they were before it. Nothing is erased; it passes the one door. |
| `propose` | Changes, votes and reviews | Offer the work of one line (your side line) as a change to another line (main). |
| `proposal change` | Changes, votes and reviews | Change a proposal that waits for votes, to what a line holds now. Its votes start again. |
| `vote` | Changes, votes and reviews | Vote yes or no on a proposal that waits for votes. |
| `proposal withdraw` | Changes, votes and reviews | Take back a proposal that waits for votes; or close a proposal in conflict, once you have solved the conflict (made the file on the line and read it in). |
| `proposal list` | Changes, votes and reviews | List what waits: proposals that wait for votes or are in conflict, and owed reviews. |
| `proposal show` | Changes, votes and reviews | Show one proposal: its files, its votes, and how the count stands. |
| `proposal tick` | Changes, votes and reviews | Let time pass: a round of voting that ran out opens a second round, or the proposal is rejected. |
| `review` | Changes, votes and reviews | Review a change that landed without votes: ok or not-ok. |
| `undo` | Changes, votes and reviews | Move a line back one step. Nothing is erased. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line. |
| `redo` | Changes, votes and reviews | Bring back what the newest undo of a line took away. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line. |
| `hide` | Hidden content and secrets (admins) | Hide one content: its bytes leave the store, a sealed copy stays for the admins. |
| `hide plan` | Hidden content and secrets (admins) | Show what a hide would do, without doing it: where the content stands, what shares its text. |
| `sweep` | Hidden content and secrets (admins) | Move to gray the files of a line that were deleted more than some days ago. |
| `sweep plan` | Hidden content and secrets (admins) | Show what a sweep would do, without doing it. |
| `purge ask` | Hidden content and secrets (admins) | Ask for the purge of a hidden content (step one of two; another admin agrees). |
| `purge` | Hidden content and secrets (admins) | Agree to an ask for a purge (step two): the sealed copy is gone for good. |
| `hidden list` | Hidden content and secrets (admins) | Show the hidden queue: every hidden or purged content, oldest first. Only for an admin, with the admin's own key. |
| `hidden read` | Hidden content and secrets (admins) | Open the sealed copy of one hidden content with your vault key, into a new file. It is never shown on the screen. |
| `secret list` | Hidden content and secrets (admins) | List the masked secrets: where, which rule, when. Never a value. Only for an admin, with the admin's own key. |
| `secret read` | Hidden content and secrets (admins) | Open the sealed value of one masked secret with your vault key, into a new file. It is never shown on the screen. |
| `secret drop` | Hidden content and secrets (admins) | Drop the sealed value of one masked secret. Two admins sign the one request. |
| `hold set` | Hidden content and secrets (admins) | Keep a store, a folder or a builder from being destroyed while a legal case runs: purge and the clean-up stop for it. Hiding still works. |
| `hold end` | Hidden content and secrets (admins) | Ask for the end of a hold. A second, different person decides it: another admin, or the owner. |
| `hold narrow` | Hidden content and secrets (admins) | Ask to make a hold smaller: a smaller place or a shorter time span. A second, different person decides it. |
| `hold list` | Hidden content and secrets (admins) | See every hold that stands: what it keeps, its case, who set it and since when, and the asks to end or narrow it. |
| `release` | Releases | Release a labelled change into this store: made from tighter material, kept here on purpose. |
| `publish release` | Releases | Step 1 of the public release path: release one exact version of one file for publishing. What was sent cannot be taken back: "publish withdraw" only stops further sending, and a withdrawn version is not released again. |
| `publish approve` | Releases | Step 2 (or 3) of the public release path: approve releases for publishing. What was sent cannot be taken back: "publish withdraw" only stops further sending, and a withdrawn version is not released again. |
| `publish withdraw` | Releases | Withdraw a release for publishing: nothing more of it is sent. |
| `publish list` | Releases | List the releases for publishing: the state of each, and whether its version is sent now, and if not, why. |
| `audit anchor` | The auditor and the logs | Sign the ends of all logs (an anchor), keep it in the store and in your outside copy. |
| `audit read` | The auditor and the logs | Read the rows of one log as the auditor. The read itself is written down. |
| `audit check` | The auditor and the logs | Check every log against every anchor (the store's, and those of your outside copy). |
| `admin log` | The auditor and the logs | Show the admin log: every act of the short list, with who did it and who is told. |
| `admin summary` | The auditor and the logs | A short summary of the admin log for the owner: how often each act happened, and by whom. |
| `outbound log` | The auditor and the logs | Show the outbound log: everything sent through an outside door, and every refusal. |
| `alerts` | Alerts | Show the alerts meant for you (owner, auditor, admins) that you have not marked as seen. |
| `alerts seen` | Alerts | Mark alerts as seen. This is kept in your key folder, never in the store. |
| `git import` | The Git door | Bring one branch of a Git repository into the store, each commit as one change signed by your key, its tags as named versions; one import record is written. The tags are part of the history that comes in: they are marked as Git tags, with who made them as written, "imported, not proved", and a machine key with the right door-git brings them in too. A new name is still given only with "orchard named add". |
| `git bundle` | The Git door | Write the lines of a code store into a Git bundle file, through the outbound check. The named versions of the lines in it go in as Git tags. Its HEAD is the newest change of the line "main" if that line is in the bundle, else of the line given with --line, else of the first line by name, so a plain "git clone FILE" checks those files out. (Git picks the branch name by that change: when several lines end at the same change, the clone may be on another of them, as with a bundle Git makes itself.) |
| `git compare` | The Git door | Compare a line with a branch of a Git repository and name what differs. |
| `git commit` | The Git door | For a change id, the Git commit it stands for (commit, tree, parents); for a Git commit id, the change it stands for. Worked out, never stored. |
| `git map` | The Git door | List the changes of a line, newest first, each with the Git commit it stands for. Worked out, never stored. It lists the main path of the line (as "git rev-list --first-parent"): the commits a merge brought in from the merged line are not listed; a line under the list says how many were left out. With --all it lists every commit of the history, in the order of "git rev-list". When --limit cuts the list, a line under it says how many of how many are shown. |
| `git serve` | The Git door | Answer "git clone", "git fetch" and "git push" on this computer (127.0.0.1), at an address with a secret of the run, until stopped (Ctrl+C, or the end of standard input). |
| `import list` | The Git door | See every import from Git that ever happened: who ran it and when, where it landed and how many changes came in. |
| `import show` | The Git door | Read one import record in full: where the history came from, its last commit, how many changes, the old authors, and whether old Git signatures were checked. |
| `author match` | The Git door | As the person who ran the import, or as an admin, propose that a name in old Git history is one of today's people. It does nothing until that person confirms it. |
| `author confirm` | The Git door | Confirm with your own key that an old Git name is you. Only then is your name shown. It gives no right and no vote. |
| `author unmatch` | The Git door | Take a wrong match of an old Git name back. The old record stays readable. |
| `ci changes` | The CI door | Show which files changed between two versions of a line, as the CI door answers a CI job. |
| `ci export` | The CI door | Write one version of a line into a new archive file (tar, tar.gz or zip), through the outbound check. |
| `ci fetch` | The CI door | Write file contents, named by their ids, into a new archive file, through the outbound check. |
| `ci released` | The CI door | Write what was released for publishing (a notes or internal store) into a new archive file. |
| `ci record` | The CI door | Record the result of a CI run on a version, signed by the CI machine. It changes nothing else. |
| `ci results` | The CI door | List the CI results recorded on a version. |
| `verify` | Upkeep | Check the whole store in one report: records, contents, the logs against the anchors, and hidden text left anywhere. |
| `health` | Upkeep | Show the health of a store: sizes, lines, what waits, hidden content, keys, anchors, alerts, and what needs a person. |
| `backup` | Upkeep | Make a backup of the store into a new or empty folder. It is checked before it counts. |
| `backup check` | Upkeep | Check a backup folder where it lies, and change nothing in it. |
| `restore` | Upkeep | Put a backup into a new or empty folder, as a store that verifies. It never writes over anything. |
| `cleanup plan` | Upkeep | Show what a clean-up would take away now, and what it would only mark for the next round. |
| `cleanup` | Upkeep | Take away contents nothing uses (a signed act of an admin). The first round only marks; what was unused for a whole round goes at the next. |
| `cleanup history` | Upkeep | List the clean-up rounds that were done: when, by whom, why, and what each took away. |
| `cold plan` | Upkeep | List the old versions that could go to a cold place. The move itself is not built yet: nothing is moved. |
| `repair plan` | Upkeep | See what is damaged in a store, where a proven copy would come from, and what would be set aside. It changes nothing. |
| `repair` | Upkeep | Carry out one repair plan, as an admin: only copies proven the same are put back, damaged bytes are set aside, never a record changed. Without --yes it only shows the plan. |
| `repair lost` | Upkeep | Sign a damaged part with no proven copy as lost, so the store can be written to again; every check keeps reporting the loss. Two different admins (the owner alone when the owner is the only admin). |
| `tools list` | The AI tool server | See every tool the AI tool server offers: its name, title, description, its mark (reads or changes) and its inputs, from the one table of the tool server. It opens no store and needs no key. It also prints the lines a Connector definition needs to list these tools. |
| `tools serve` | The AI tool server | Serve the store to an AI coding tool whose model runs inside the company, as tools, over standard input and output (until the input ends). It is an inside part: it needs --inside, for a store of every class; an AI app of another company is reached only through the outside AI door, which is off and not built yet. The tools read the store, ask the knowledge graph (search, explain, trace, context, affected, impact, the links of a note, the notes that are out of date) and offer a change. A tool runs only inside the session of an AI actor, and only when the Connector "orchard", version 1.0.0, in the register lists it with its mark: "reads" for a tool that only reads, "changes" for a tool that writes (orchard_offer, orchard_take_back, orchard_keep). The server names its tools when it is asked tools/list. |
| `tools plugin` | The AI tool server | Orchard brings no Plugin of its own, so this command writes nothing and says so. A company connects its own agent with its own Plugin: the tools come from "orchard tools serve" (orchard tools list prints them, with the lines for a Connector definition), the events of a session go to "orchard session event" (orchard help session event), and a Plugin runs only once it is in the register (orchard register add). The server enforces every rule either way. |
| `server start` | The server and clones | Serve this store to clones on this computer (127.0.0.1) until stopped (Ctrl+C, or the end of standard input). Every call must be signed by a registered key. |
| `server status` | The server and clones | Say whether a server runs for this store, and at which address. |
| `server limits` | The server and clones | Show the limits of the server and of its clients: each with its default, its range and the code a call gets that breaks it. |
| `server cert` | The server and clones | Make a certificate and its key for a server that listens beyond this computer, and print the fingerprint that clients pin. |
| `remote add` | The server and clones | Give a server a short name on this computer. |
| `remote list` | The server and clones | List the servers that have a short name on this computer, and the server this store follows when it is a clone. |
| `remote remove` | The server and clones | Forget the short name of a server on this computer. Clones made from it keep working. |
| `clone` | The server and clones | Make a thin copy of a store on a server: its records, and no file contents until they are needed. |
| `server link` | The server and clones | Make a link to a store on a server: a small folder that holds the id of the store, the address and the pinned certificate, and no record and no content. For a key that makes no clone: a right to one folder, a share only, or an outside asker (a CI machine). Commands that ask or act work with --store on that folder; a command that needs the records of the store needs a clone. |
| `link pull` | The server and clones | Through a link: bring the files your key may read at the head of a line into a folder of this computer, and remember what was brought. Files that are not for your key are not there and are not counted. A pull never overwrites your edits and never merges. |
| `link push` | The server and clones | Through a link: send the files of a pulled folder that differ from what was pulled, as one change on the head that was pulled. The server judges it as any change (your write rights, the rules of the line); when the line moved, the server puts the change onto the newer work or names the conflict. Nothing is merged on this computer. |
| `fetch` | The server and clones | Bring the records of this clone up to the server's: new changes, lines, keys and rules. File contents are fetched when they are needed. |
| `push` | The server and clones | Read the working folder and send its changes to the server as one change. (On a clone, "read" does the same: a change lands on the server or not at all.) |
| `fill` | The server and clones | Fetch file contents ahead of time, for work without a connection: everything of a line as it is now, or with its whole history. |
| `server key` | The server and clones | Name the machine key the server signs the hidden list with (then start the server with --server-key). Without it every cache and seed serves nothing. |
| `sync` | The server and clones | Bring this store and another one in line, file by file, both ways: edits on both sides are both kept (merged), or become a stored conflict. Every change goes through the door of the side it comes into. |
| `sync status` | The server and clones | See what this store and another one hold that the other lacks, line by line, before or after a sync. Nothing is changed. |
| `todo list` | The To-do board and approvals | Show your To-do board: Backlog, To Do, In Progress, In Review, Done, and the notices; what you asked for shows how long it has waited, and on whom. |
| `todo show` | The To-do board and approvals | Show one entry of your board in full: what it is about, who to ask, and where it stands. |
| `todo seen` | The To-do board and approvals | Mark a notice that is only "to know" as read, so it leaves your board. A thing you must still do stays until you did it. |
| `todo count` | The To-do board and approvals | Switch the one short line that every command prints when something waits for you on or off, for yourself; with no word, show the count. |
| `approval list` | The To-do board and approvals | See the approvals that wait for your decision, so nothing waits unseen. |
| `approval show` | The To-do board and approvals | See one approval: what exactly is to be approved (its id and exact version), who may decide, and what was decided. |
| `approval ask` | The To-do board and approvals | Ask for an approval of a thing by its id: named persons, or the holders of a named right, may then say yes or no. Nobody decides their own. |
| `approval decide` | The To-do board and approvals | Say yes or no to an approval, with your reason. Only a person who may decide can; a no needs a reason; an AI actor's key never can. |
| `line list` | Lines and named versions | List the lines of work of the store (Git calls them branches), with the change each points to. |
| `line make` | Lines and named versions | Start a new line of work at a version, so you can work without touching the main line. |
| `line remove` | Lines and named versions | Remove a line of work you no longer need. Its history is never erased; "line restore" brings it back. |
| `line restore` | Lines and named versions | Bring a removed line of work back, at the change it pointed to, with its history. |
| `line moves` | Lines and named versions | Show where a line of work pointed in the past, with who moved it, when and why. |
| `named add` | Lines and named versions | Give a landed change a name, such as v1.2, so a release can be found again. Git sees it as a tag. Once set, only the owner moves or removes it. |
| `named list` | Lines and named versions | List the named versions of the store and the change each points to. |
| `named move` | Lines and named versions | Point a named version at another change. Only the owner can; a name never moves by itself. |
| `named remove` | Lines and named versions | Remove a named version. Only the owner can; the change it pointed to stays. |
| `pick` | Lines and named versions | Take one change from one line of work onto another line, through the one door. On a guarded line it waits for its approval like any other. |
| `about` | Lines and named versions | Print the version of the Orchard program, the version of Node and the stored formats it writes, so a problem report says which program ran. |
| `builder add` | Builders, teams and who reports to whom | Add a builder: tie the keys of a person to a function, a team and a manager; their name goes into the person card. Nobody is given a level. |
| `builder list` | Builders, teams and who reports to whom | See the builders, each with function, teams, manager and the word worked out for them (Junior, Lead, Manager, Director). |
| `builder show` | Builders, teams and who reports to whom | See one builder: function, teams, manager, who reports to them, and what the worked-out word lets them decide. |
| `builder off` | Builders, teams and who reports to whom | Switch a builder off when they leave: every key tied to them is refused from now on. |
| `builder on` | Builders, teams and who reports to whom | Switch a builder on again who was switched off by mistake. Nothing is erased: the switch-off stays in the records. |
| `team add` | Builders, teams and who reports to whom | Make a team, so that what a team holds can be read by its members. |
| `team list` | Builders, teams and who reports to whom | See the teams and their members. |
| `team member` | Builders, teams and who reports to whom | Put a builder into a team (that only files a proposal one step up must approve) or take them out (that applies at once). |
| `tree show` | Builders, teams and who reports to whom | See who reports to whom, from the owner at the top down. |
| `tree propose` | Builders, teams and who reports to whom | Propose a change of a builder's manager, team or function. A second person one step up must approve; nobody approves their own. |
| `tree gaps` | Builders, teams and who reports to whom | List builders whose manager is missing or switched off. Such a gap gives nobody extra reading. |
| `tree top` | Builders, teams and who reports to whom | Name the builder at the top of the tree, who approves for the owner; your own person word sets it back to the owner. |
| `hr fact` | Builders, teams and who reports to whom | Bring in a signed fact from the HR system. It may narrow or switch off at once; anything that would widen reading opens a review. |
| `hr view` | Builders, teams and who reports to whom | Show who joined, moved and left, the HR facts and what each did, and the changes that wait. Facts only, no content. |
| `person report` | Builders, teams and who reports to whom | See where things about one person are: places and counts, never content. About yourself at any time; about someone else only HR or the owner, with a reason. |
| `person forget` | Builders, teams and who reports to whom | Ask for a builder who left to be forgotten: their person card and private material are hidden. A second person must decide. Signed records never change. |
| `person forget-list` | Builders, teams and who reports to whom | See the requests to forget a builder: asked, approved, carried out. |
| `person forget-early` | Builders, teams and who reports to whom | Order that an approved forgetting is carried out before the grace period of the leaver's workspace has ended. |
| `person forget-now` | Builders, teams and who reports to whom | Carry out an approved forgetting: hide the person card, the drafts, the AI memory and the personal notes of the builder. From then on every command shows the key id and "name removed". |
| `access show` | Who may read and write | See who may read and write which store and folder. |
| `access set` | Who may read and write | Give or take the right to read or write the store or a folder. Until the first right is set, every live registered key reads the store; from the first right on only the rights decide, so give yourself one too. |
| `access check` | Who may read and write | Ask whether one builder may read or write one thing, and for which reason: own, team, right, share, item or label. |
| `access history` | Who may read and write | See who changed an access right, when and why. The access log shows who read; this shows who changed the rules of reading. |
| `access log` | Who may read and write | See who read what: builder, AI actor, point, share and time; a refusal is a row too. A read that is not logged does not happen. |
| `restricted add` | Who may read and write | Mark an item, a folder or a file "restricted": it is then read only by those it was shared with by name, at every height, also at the top. |
| `restricted remove` | Who may read and write | Take the "restricted" mark off again. |
| `restricted list` | Who may read and write | See what you marked "restricted" (the owner, an admin or the auditor: every mark). |
| `readers list` | Who may read and write | See who can read an item, a folder or a file, with one reason for each reader; or, with --person, who reads the work of a builder and how. No content. |
| `readers review` | Who may read and write | The regular reviews open for you; with an id, keep the place (until a date) or remove it, or one reader of it, with a reason. A remove narrows at once. |
| `readers notice` | Who may read and write | The plain notice for staff: every way in which your work can be read, and by whom. |
| `goal set` | Goals and items | Set a goal at the top: the owner for the whole company, or a Director for their part. Every item below keeps a link up to it. |
| `goal close` | Goals and items | Close a goal you set, as met or as dropped, with your reason. A dropped goal ends its open items after you said yes to the list. |
| `goal replace` | Goals and items | Set a new goal in place of an old one. The words of a goal are never changed; the old one stays readable, with a link. |
| `item add` | Goals and items | Add an item of your own to your board: what is wanted and why. |
| `item give` | Goals and items | Give an item to a builder who reports to you directly; it lands in their Backlog. Its first line (the title) is seen by everyone in the chain. |
| `item ask` | Goals and items | Ask a builder of your own team to take an item. It does nothing until they say yes. Its first line is seen by everyone in the chain. |
| `item agree` | Goals and items | Say yes or no to an item a team-mate asked you to take, or to a correction of an item you work on. |
| `item plan` | Goals and items | Move an item from Backlog to To Do: you plan to do it next. |
| `item start` | Goals and items | Take an item into work: it moves to In Progress on your board. |
| `item hand` | Goals and items | Hand the result of an item back to its giver. It is In Review with the giver; only what you name here is opened to them. |
| `item accept` | Goals and items | Accept the result of an item you gave. Only then is it Done. |
| `item return` | Goals and items | Send an item back to its receiver and name the changes you ask for. |
| `item end` | Goals and items | As the giver, end an item before it is Done, with your reason. Nothing is erased; the open items below it end too, after you said yes to the list. |
| `item decline` | Goals and items | Hand an item back to the person who gave it, with your reason, instead of a flat no. The giver then decides what happens. |
| `item correct` | Goals and items | As the giver, correct the words of an item. The old words stay readable; once work has started, the receiver must say yes first. |
| `item list` | Goals and items | See the items you gave and the items given to you, with their state; with --all also the ones taken back, handed back or closed. |
| `item show` | Goals and items | See one item: what is wanted, who gave it, for whom, and the result that came back. |
| `item chain` | Goals and items | See the items above and below one item, up to the goal: title and state only, never their content. |
| `share give` | Named shares | Give named points (a folder, a file, an item) to one builder, with an end date. Never more than you reach yourself; with nobody reporting to you, only your own work. |
| `share list` | Named shares | See the shares you gave (or hold after confirming them): to whom, what, until when, and their state. |
| `share inbox` | Named shares | See everything that was shared with you by name, and nothing else. |
| `share pass` | Named shares | Pass a share on to another builder, when its giver marked it "may pass on". Each step only narrows: fewer points, an end no later. |
| `share end` | Named shares | End a share. Everything passed on from it ends too. (The same withdraws a request you made, or says no to one you got.) |
| `share confirm` | Named shares | Confirm a share that waits, after its giver moved or left (yes: you hold it from now on; no: it ends). Unconfirmed, it ends after the grace period. |
| `share ask` | Named shares | Ask for a point to be shared with you. It goes to the one who could share it (the giver of a share you hold, else the first one up your line who reaches it) and does nothing until they give it. |
| `cache add` | Caches near CI and seeds for new machines | Register a cache near CI, with its own machine key. It serves code only to keys it checks the same way as the server. |
| `cache list` | Caches near CI and seeds for new machines | See the registered caches, how fresh the hidden list of each is, and the hidden contents that copies still hold. A cache with an old hidden list serves nothing. |
| `cache remove` | Caches near CI and seeds for new machines | Take a cache out of the register, so that it is served nothing more and serves nothing. |
| `cache serve` | Caches near CI and seeds for new machines | Run a cache near CI until stopped: a copy of a store on a server that answers clones and reads through to the server. Made in FOLDER the first time. |
| `seed make` | Caches near CI and seeds for new machines | Make a signed starter for new machines: the records a reader gets and the live contents of one line. Code only, unless the owner names another store. |
| `seed list` | Caches near CI and seeds for new machines | See the registered seeds, what each holds, and the hidden contents that seeds still hold. |
| `seed use` | Caches near CI and seeds for new machines | Start a new machine from a seed, so that the first day needs no long download. The server first confirms that your key may read the store and that the seed is still registered. |
| `seed remove` | Caches near CI and seeds for new machines | Take a seed out of the register, so that it serves nothing more. An old seed may hold content that was hidden later. |
| `asset list` | The design asset store | See the design assets of this store with their state: working, approved or archived. Members of the team see the newest version; other teams see approved versions only. |
| `asset add` | The design asset store | Put one design file of the working folder into the asset store through the one door. The history holds its hash, so the big file is stored once; the new version starts as "working". |
| `asset open` | The design asset store | Open one version of a design file: its bytes are written into a file you name, and only now fetched. Other teams open approved versions only. |
| `asset state` | The design asset store | Set the state of one version of an asset: working, approved or archived. Approving and archiving are for a Lead or above of the team that holds the asset. |
| `asset lock` | The design asset store | Take the edit lock of a design file, so two people do not overwrite each other: while it stands, a change to the file by anyone else is refused at the door. It ends by itself after its time. |
| `asset unlock` | The design asset store | Release an edit lock before its time: your own, or, logged with an alert, one held by a builder of your line (a Lead or above), or any as an admin. |
| `asset locks` | The design asset store | See who holds which edit lock and until when. A lock ends by itself after its time. |
| `asset end` | The design asset store | Set the end date of an asset (the end of a licence or a campaign). Past that date it counts as archived and drops out of the normal list; nothing is deleted. |
| `graph measure` | The knowledge graph | Measure the graph against gold projects: small projects written by hand with every link that must and must not be found, and, if the gold file holds them, questions with the places a search must bring back. Shows precision and recall per rule, what was not resolved, and for the questions how many found all their places, the recall and each question that missed. The thresholds may only go up. |
| `graph build` | The knowledge graph | Bring the knowledge graph of a line up to its newest change, and with it the index of words that lets a search look inside the text of the files (a line that has none gets it here). Only the files that changed are read; a graph built with an older format of the reader is built again from the files, and the answer says so. One build brings up the words of at most 50000 files; past that it says "stopped" and the next build goes on. The graph is worked-out data: it is never a record. |
| `graph status` | The knowledge graph | See whether the graph of a line is up to date with the newest change, and why not when it is behind. It shows the two parts apart: the files of the line (Part 1) and the graph with the word index (Part 2), which stays on this computer and can be built again from the files at any time. Nothing is changed. |
| `graph rebuild` | The knowledge graph | Empty the whole graph and build the graph of a line again from the truth. It gives the same nodes and the same links as before. |
| `node match` | The knowledge graph | Tell Orchard that two pieces are the same one, renamed or moved, when it did not see that. The piece keeps its id and its versions. A person's correction wins. |
| `node unmatch` | The knowledge graph | Tell Orchard that two pieces are NOT the same one, when it joined them wrongly. The second piece becomes a node of its own. |
| `node corrections` | The knowledge graph | List the corrections of the graph that are in force: which pieces a person said are the same one, and which are not. |
| `search` | The knowledge graph | Search the graph of a line: a piece by its name, by a word inside its name (a heading, a function, a file), by its place, or by tags inside a folder; and a file by the words of its running text (notes, Markdown, code, plain text, also the words inside a quoted string of code) or by the words Orchard read out of it (the slides, pages and sheets of .pptx, .docx and .xlsx files; the text fields of pictures, films, sound and subtitle files: PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). For the text every word you give must stand somewhere in the same file, in any order and on any line; when a question of several words finds only a few such files you may read, files that hold some of the words come too, ranked under them (with --loose any of the words may match, a rare word weighs more, and each row says which words it holds); words that stand closer together rank higher, and the line shown is the first one where they stand side by side in your order, else the place where they stand nearest. The answer names the file, the line, the heading or function the line belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files other than the kinds whose text fields are read above (nothing is seen or heard: only the text the format carries). What you may not read is never ranked, counted or hinted at; --under and --not-under only narrow that. |
| `explain` | The knowledge graph | See what one piece is and how it hangs together with the rest: its contract, what it uses and what uses it. |
| `trace` | The knowledge graph | Follow the links from a piece, across layers: outward (what it uses, down to the table) or inward (what uses it, up to the screen). |
| `node history` | The knowledge graph | See the versions of one piece: each change that gave it another body, when, and by whom. A move or a rename makes no version. |
| `context` | The knowledge graph | Get the best allowed material around one or more pieces inside a token budget, for an AI agent: the code of the asked pieces first (at most 35% of the budget), then the contracts of the pieces around them, then more bodies while the budget lasts. It says what was left out. |
| `feature` | The knowledge graph | See everything that belongs to one feature, across files and layers: the screen, the call, the route, the handler, the table. |
| `affected` | The knowledge graph | Ask what is affected if this piece changes its contract, before you change it, with how sure the graph is. With --under or --not-under only the affected pieces of those folders are shown; the links are still followed through every folder you may read. |
| `impact` | The knowledge graph | See what one change affects. Who uses a piece is alerted when its contract changed (or it was removed or renamed), not when only its inside changed. |
| `local on` | The knowledge graph | Switch on the plain search over the code files this computer holds. For its own person only; the switch is kept in your key folder and never travels. |
| `local off` | The knowledge graph | Switch the local search of this computer off. |
| `local search` | The knowledge graph | Search the code files of your own working folder on this computer. Never notes, never internal content, never for an AI actor. It is partial: it knows only the files this computer holds. |
| `autosave on` | The knowledge graph | Switch the automatic saves of this working folder on. Each folder saves to a side line of its own; a save reaches another line only with a person's reason. |
| `autosave off` | The knowledge graph | Switch the automatic saves of this working folder off. |
| `autosave now` | The knowledge graph | Save the changed files of this working folder to its own side line (auto/<you>/<the folder's short name>), through the one door. The folder keeps following its line. |
| `actor define` | AI actors and the builder's signature | Make an actor definition, such as "researcher". Each builder gets an own actor from it, and those actors share nothing. |
| `actor add` | AI actors and the builder's signature | Register an AI actor with its own identity and the builder behind it: you. It has no access of its own; it reads only with a grant from you. |
| `actor list` | AI actors and the builder's signature | See the AI actors and the builder each works for: yours, or with --all every actor. |
| `actor show` | AI actors and the builder's signature | See one AI actor: its builder, its state, its grants and its own side line. |
| `actor off` | AI actors and the builder's signature | Switch an AI actor off, with a reason. It is also switched off, by itself, when the builder behind it leaves. |
| `grant give` | AI actors and the builder's signature | Give your AI actor a short-lived grant, so it can work with your access for a limited time and never with more. A new grant ends the one before it. |
| `grant list` | AI actors and the builder's signature | See the open grants of your AI actors and when each ends. |
| `grant end` | AI actors and the builder's signature | End a grant now. The actor reads nothing from that moment. |
| `grant check` | AI actors and the builder's signature | Ask whether the key that runs this may read a folder or a file now. For the key of an AI actor: only with a live grant, inside it, and never more than its builder. The read is logged. |
| `sign list` | AI actors and the builder's signature | See the changes your AI actors made that wait for your signature. |
| `sign show` | AI actors and the builder's signature | See the final version of a change your AI actor made, before you sign it: its line, its reason, its files, and every decision so far. |
| `sign` | AI actors and the builder's signature | Sign a change your AI actor made, so a named person carries it. The signature can hold your reason, the options the actor offered and the one you picked. No actor change lands without it; the code store adds a second person. |
| `sign refuse` | AI actors and the builder's signature | Say no to a change of an AI actor, with your written reason. The change never lands and stays readable with the decision. The reason reaches the actor only when its builder asks for another try, as a note to read. |
| `sign tries` | AI actors and the builder's signature | See the tries of your AI actor for a piece of work; lower the number of tries it gets, allow one more try with a reason, or pass the reason of a refusal on to it. The owner sets the usual number in the rule book (3 to start). |
| `register add` | The register of Skills, Connectors and Plugins | Enter a Skill, a Connector or a Plugin into the one register, fixed to one version and its hash. It waits for two reviewers; nothing outside the register runs or loads. |
| `register review` | The register of Skills, Connectors and Plugins | Sign a register entry as one of its two reviewers, or refuse it with a reason. You must hold the reviewer role, and you may not be the one who proposed it or who wrote it. |
| `register reviewers` | The register of Skills, Connectors and Plugins | See the pool of reviewers and how many are in it. It warns when fewer than two are left, because then no new entry can enter. |
| `register waiting` | The register of Skills, Connectors and Plugins | See the entries that wait for a review, so a reviewer who is free can take one. Orchard never assigns a reviewer. |
| `register list` | The register of Skills, Connectors and Plugins | See every Skill, Connector and Plugin in the register, with version and state. |
| `register show` | The register of Skills, Connectors and Plugins | See one entry: its files, its members, its version, its reviewers, for a Connector which tools read and which change, and whether it is blocked, with the history of its blocks. |
| `register file` | The register of Skills, Connectors and Plugins | Read one file of an entry, as it is pinned: a review reads the code and the descriptions. |
| `register deny` | The register of Skills, Connectors and Plugins | Block one exact version of an entry at once, with a reason: any admin, any reviewer of the register, or the owner, alone. The deny list always wins. |
| `register undeny` | The register of Skills, Connectors and Plugins | Lift a block from the deny list. It always takes two different people: an admin or the owner, plus a second admin, the owner or a reviewer. The block stays readable in the list. |
| `register denied` | The register of Skills, Connectors and Plugins | See every block and every lift: who, when, which entry and version, and why. |
| `register allow` | The register of Skills, Connectors and Plugins | As the Director of a part of the tree, pick a register entry for the AI actors under you. You can only pick what is in the register. |
| `register take` | The register of Skills, Connectors and Plugins | Take an entry away from the AI actors under you. |
| `register picks` | The register of Skills, Connectors and Plugins | See what the Director above you picked from the register: what your AI actors may use. |
| `register check` | The register of Skills, Connectors and Plugins | Ask whether an entry may be used now, by one AI actor or at all: in the register, reviewed, not blocked, its content unchanged, picked. |
| `register remove` | The register of Skills, Connectors and Plugins | Remove an entry from the register. If something still uses it, the removal is refused and the users are listed. |
| `register reviewer-give` | The register of Skills, Connectors and Plugins | Give the role "reviewer" to a key of a person: the owner (two admins only if the rule book allows it). Every giving is logged. |
| `register reviewer-take` | The register of Skills, Connectors and Plugins | Take the role "reviewer" away from a key at once, with a reason: one admin or the owner. What that person signed before stays. |
| `tool log` | The register of Skills, Connectors and Plugins | See the tool calls: builder, AI actor, entry, version, tool, reads or changes, time, allowed or denied. Yours, or with --all every call. |
| `uses` | The register of Skills, Connectors and Plugins | Ask "who uses this?" for a Skill, a Connector or a Plugin: the Plugins that bundle it and the AI actors that may use it. So a thing in use is never removed without its users being named. |
| `model add` | Models and the link to the LLM | Name an LLM in the model register as inside or outside the company, with its address. Context is handed out only as this register allows. |
| `model list` | Models and the link to the LLM | See the registered models and where each runs. With no model registered, nothing is sent. |
| `model remove` | Models and the link to the LLM | Take a model out of the register, so nothing is sent to it any more. |
| `ask` | Models and the link to the LLM | Ask a question in plain words. Orchard builds the allowed context, hands it to a registered model (the LLM, the brain), and brings the answer back with its sources. Orchard holds no model of its own. |
| `workspace save` | Drafts and the memory of AI actors | Save a draft in your workspace on the server. It is private to you and carries the label of what it was made from. |
| `memory save` | Drafts and the memory of AI actors | Save a memory entry of one of your AI actors. It belongs to you: the same actor run for another builder never sees it. |
| `workspace list` | Drafts and the memory of AI actors | See your drafts and your AI actors' memory entries, each with its label. They are private to you. |
| `workspace show` | Drafts and the memory of AI actors | Open one draft or memory entry of your own workspace (or one a builder shared with you by name). |
| `workspace edit` | Drafts and the memory of AI actors | Change the text of an entry of your workspace. Its sources are kept, and new ones are added. |
| `memory edit` | Drafts and the memory of AI actors | Correct what your AI actor remembers. The builder can see and change every memory entry. |
| `workspace delete` | Drafts and the memory of AI actors | Delete an entry of your workspace. It is hidden, not purged; a hold does not stop it. |
| `memory delete` | Drafts and the memory of AI actors | Delete a memory entry of your AI actor. It is hidden, not purged; a hold does not stop it. |
| `workspace restore` | Drafts and the memory of AI actors | Bring a hidden or expired entry of your workspace back, while an admin has not hidden its bytes. |
| `workspace pin` | Drafts and the memory of AI actors | Keep a draft or a memory entry past its keeping time, with a reason. Unpinned items go to hidden when their time ends. |
| `workspace use` | Drafts and the memory of AI actors | Say that an entry was used now: its keeping time is counted from this moment again. |
| `workspace expire` | Drafts and the memory of AI actors | Move the entries whose keeping time ended to hidden: yours, or for an admin everyone's. Nothing is purged. Without --yes it only shows them. |
| `workspace handover` | Drafts and the memory of AI actors | Hand a leaver's workspace over as a recorded HR process. It is logged and raises an alert; nobody reads a workspace quietly. |
| `session event` | The sessions of AI actors | Report one event of an AI actor's session to the server (start, before a call, after a call, stop, end). The programs of a company's own agent call it; the server checks and logs, and its rules hold without them too. At the start it hands over the count of what waits for the builder and, when the builder asked for another try, their note about a refused change, marked as data to read. A call of an own tool of the agent (not in the register) is reported with --own NAME --mark reads\|changes. Three things to know about own tools: the mark reads or changes is what the agent says, and Orchard cannot check it, so a tool that changes something but is reported as "reads" passes a read-only phase; an own tool marked "changes" does NOT ask the builder for a yes, only the rule actors.own_tools and the read-only phase of a run judge it, and the kinds of action a Playbook names do not gate it; and while the rule actors.own_tools is empty (the default), every own tool is allowed and recorded. An own tool may not take the name of a tool of Orchard's own tool server (orchard_…). More moments are recorded: compacted (the memory was shortened; the state card comes back with a small piece of the graph), settings (the agent's settings changed; the owner and the auditor are told), declined (the agent refused a call itself), task-done, instructions (a file of instructions was loaded). WHAT EACH EVENT TAKES AND GIVES BACK, for whoever connects an agent of any kind (with --json the answer is one JSON object that always holds "event" and "stands"): start, prompt: take nothing; give the session, its grant and when it ends, the count of what waits, the notes of the builder (data to read), the Plugins that load, and "work" (the pieces of a run this actor is at). task: takes nothing; gives "work". load: takes --entry and --hash; pre-tool: takes --entry and --tool, or --own and --mark, and --piece (with --run when that piece is in more than one run) for the piece of work the call is made for: the row of the tool log then names the session, the run and the piece (without --piece it names the piece only when the AI actor is at work on exactly one); both give ok true with the entry and its mark, or the command ends with a refusal (exit code not 0) whose words say why, and the call must then not run; a refusal with the code WAITS means the builder was asked and has not answered yet. permission: takes --entry and --tool; gives "state": yes, asked, no or refused. post-tool: takes what pre-tool took, and --failed when the call failed; gives the row of the tool log ("ok", "seq"). declined: takes the call and --text; gives the record of the moment. question, stop, notice: take --text; give the card that was put on the board of the builder. helper-start, helper-stop: take --helper; give the helpers of the session. idle: takes nothing; gives the helpers that were stopped. compact: takes nothing; says that what must be kept is handed over with orchard_keep. compacted: takes --line; gives "card" (the state card, or null), "context" (the piece of the graph for it) and "left" (what was left out, and why). settings: takes --text; instructions: takes --file; task-done: takes --piece, --run and --text; each gives the record of the moment. end: takes nothing; says whether the session was ended. Every refusal names what was refused, why, and the next step. |
| `session list` | The sessions of AI actors | See the sessions of your AI actors: open, ended, or over because their grant ended. |
| `session show` | The sessions of AI actors | See one session event by event: what was loaded, what was called, what was refused, what the builder was asked, what was handed to you. |
| `store add` | The stores of a company | Put a store on the list of the stores of this company, with its kind. Its class is the one it was made with (orchard init --class) and decides whether its content may ever leave. Give the folder of the store with --with as well: the store then gets its own mark of the kind, so that it knows its kind when it is opened alone. For a store the list names already with the same kind, this writes only the missing mark. |
| `store list` | The stores of a company | List the stores of this company, each with its kind and class. An archived store is shown only with --all, or when it is asked for by name. |
| `store show` | The stores of a company | Show one store of the list: its kind, its class, its names, and which outside doors refuse it. |
| `store rename` | The stores of a company | Give a store another name on the list. Its id, its history, its class and its access rules stay as they are. |
| `store archive` | The stores of a company | Put a store away: it becomes read-only and leaves normal search. Nothing in it is removed, and it can be brought back. |
| `store restore` | The stores of a company | Bring an archived store back: it takes writes again and is in normal search again. |
| `store links` | The stores of a company | See the links the main knowledge base found between two stores: a note of one store that names a piece of another. They are worked out on the server and never written into a store. |
| `note links` | Notes, tags and the words inside office files | See what a note links to and what links to it. A link to a note that is not there is shown as missing, never dropped. A design note that names a function appears in that function's AI context. A name in backticks with its file (`src/a.js::login`) or its owner (`User.login`) names that piece. A bare name (`login`) names a piece only when one piece of that name is there, or when the note names the file of one of them somewhere; a bare name that several pieces share is tied to none of them and is listed once, with how many pieces share it. --under and --not-under narrow the names and the notes that link here, never the links the note writes to other notes. |
| `note stale` | Notes, tags and the words inside office files | List the notes that name a function whose inputs or outputs changed, so they can be brought up to date. The writer of such a note also gets a notice. |
| `note search` | Notes, tags and the words inside office files | Search the notes, the tagged files and the words inside PowerPoint, Word and Excel files and the text fields of picture, film, sound and subtitle files. A note and a heading are found by their name and by a word inside it, and a note also by the words of its running text: every word you give must stand somewhere in the note, and the answer names the line, the heading it stands under and a short piece of the line. The order is fixed: (1) a name or a heading that is your words, (2) a name or a heading that holds all your words, (3) a note whose own name is one of your words, whole, (4) a match in the text of a note that other notes link to, more linking notes first, (5) the other matches in the text, the closer together your words stand the higher, (6) a heading or a note that holds only some of your words; then the path, so the same question gives the same order every time. Not looked at: hidden content, notes larger than the setting graph.max_file_bytes. What you may not read is never ranked, counted or hinted at (a note you may not read is not counted as a linking note); --under and --not-under only narrow that. A secret is masked before anything is indexed or shown. |
| `tag add` | Notes, tags and the words inside office files | Put a tag on any file, also a design file or a deck, through a small companion note beside it (deck.pptx.note.md). The note is an ordinary versioned file and goes into the store through the one door. |
| `tag list` | Notes, tags and the words inside office files | See the tags of a file, or all tags of the stores that are open, each with the number of files you may read that carry it. |
| `tag find` | Notes, tags and the words inside office files | Find every file that carries a tag: notes, and through their companion notes also decks, PDFs, images and films. |
| `file words` | Notes, tags and the words inside office files | See the words Orchard read out of a PowerPoint, Word or Excel file for search, slide by slide or sheet by sheet; or the text fields of a picture, film, sound or subtitle file (PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). Nothing is seen or heard: only the text the format carries is read. A secret inside the text is masked first; a file that is not safe (a zip bomb, a path that leaves the archive) or not of its kind is refused and none of its words are indexed. |
| `playbook check` | Playbooks and team places | Check a Playbook folder on this computer before it is offered: an exact version for each Plugin, no circle in the phases, no Playbook inside another, one accountable builder per phase. |
| `playbook publish` | Playbooks and team places | Publish a version of a Playbook: the files of its folder at exactly one change. Only its owner or a reviewer can; a published version never changes. The first version makes you its owner. |
| `playbook list` | Playbooks and team places | See the Playbooks you may read, each with its owner and newest version, and which have no owner or are retired. |
| `playbook show` | Playbooks and team places | See one Playbook: its phases in order, its team places, the exact versions of its Plugins, and where it came from. |
| `playbook derive` | Playbooks and team places | Start a new Playbook from an existing one: its files are written into a new folder of your working folder, with the key "from", so its origin is always known. Read the folder in and publish it as a Playbook of its own. |
| `playbook reviewers` | Playbooks and team places | See the owner and the reviewers of a Playbook. Only they may publish a version of it. It also shows a Playbook with no owner, a retired one, and a hand-over that waits. |
| `playbook reviewer-add` | Playbooks and team places | As the owner of a Playbook, name a person as one of its reviewers. A reviewer is always a person, never an AI actor. |
| `playbook reviewer-remove` | Playbooks and team places | Take a reviewer off a Playbook at once: its owner, or any admin. |
| `playbook owner-set` | Playbooks and team places | Name a new owner for a Playbook. It counts only when that person says yes (orchard approval decide); when a manager does it for an owner who is away, the person one step up must approve too. |
| `playbook retire` | Playbooks and team places | Retire a Playbook that is no longer used, with a reason, or bring it back (--back). No new run starts on a retired one; nothing is deleted. By its owner, or by the owner's manager when it has none; never by an admin. |
| `playbook graph` | Playbooks and team places | See a Playbook as the graph holds it: its phases, its Plugins, its team places and its pieces of work, each with its source; with a piece (phase/piece), what depends on that piece. |
| `playbook users` | Playbooks and team places | Who uses this? For a Plugin: the Playbooks whose newest version names it, before anyone changes or removes it. |
| `teamplace list` | Playbooks and team places | See the team places of a Playbook and who fills each: a registered builder or a registered AI actor. |
| `teamplace fill` | Playbooks and team places | Fill a team place with a registered builder (a builder place) or a registered AI actor of the allotted builder (an AI actor place). A builder place is never filled by an AI actor. |
| `teamplace clear` | Playbooks and team places | Empty a team place. It goes on the list of places to fill. |
| `teamplace empty` | Playbooks and team places | List the empty team places that someone must fill, each with the Playbook and the person it waits for. |
| `card add` | Feature cards, release cards and the lens per role | Write a feature card: the product in plain words, for marketing and sales. A card that holds code, a file path or a secret is refused. The same name again is the next version of the card. |
| `card list` | Feature cards, release cards and the lens per role | List the feature cards. This is how marketing and sales learn the product without reading code. |
| `card show` | Feature cards, release cards and the lens per role | Read one feature card. |
| `releasecard draft` | Feature cards, release cards and the lens per role | Draft a release card from the titles of tickets and changes only, never from the code: by an AI actor (with its key), or by a person without code rights. The draft is no card yet: it keeps the label of its sources until a person with code rights reviewed it. |
| `releasecard add` | Feature cards, release cards and the lens per role | Write a release card yourself, as a person with code rights: what is in the release, in plain words, with its status. It is a card at once. |
| `releasecard approve` | Feature cards, release cards and the lens per role | Approve the draft of a release card as a person with code rights, or refuse it with a reason (--no). Without such an approver a draft never becomes a card. |
| `releasecard set` | Feature cards, release cards and the lens per role | Set the status of a release card (shipped, behind a switch, planned) and whether it may be said in public. The public mark publishes nothing: that goes through the release path. |
| `releasecard list` | Feature cards, release cards and the lens per role | List the release cards. Marketing learns a release from these, never from the code store. With --name: one card with its words. With --drafts: also the drafts you may see. |
| `lens show` | Feature cards, release cards and the lens per role | See what your role is shown: which kinds of node, in which layers, and which stores your machine should hold. With --line: the nodes of that line as your lens shows them. |
| `lens check` | Feature cards, release cards and the lens per role | Check that this machine holds the right stores for your role: a developer the code store, marketing and sales the product store and never the code store. It warns; the access rules of the server do the enforcing. |
| `persona list` | Personas: the lens and the Plugins of a function | See the personas (architect, developer, marketing, design, sales, and every other function one was set for) with the lens and the Plugins of each. |
| `persona show` | Personas: the lens and the Plugins of a function | See one persona: what it is shown and which Plugins its AI actors may use, with every tool that changes something. |
| `persona set` | Personas: the lens and the Plugins of a function | Set what a function is shown (its lens) and which Plugins of the register belong to it. The AI actors of a builder follow the builder's function; a Director can still only narrow. A persona that is shown no code is refused a Plugin with a writer tool. |
| `run open` | Runs, pieces of work and artifacts | Open a run from an item on your board: the record of you and your AI actors working through one exact Playbook version. A retired Playbook cannot be used for a new run. |
| `run list` | Runs, pieces of work and artifacts | See your runs and where each stands. |
| `run show` | Runs, pieces of work and artifacts | See the record of one run: phases, pieces, artifacts and judgments so far. |
| `run stop` | Runs, pieces of work and artifacts | Stop a run for now. Its state is kept in the store, so it can be taken up again later. |
| `run resume` | Runs, pieces of work and artifacts | Take a stopped run up again from its last finished piece, with the same Playbook version. |
| `run close` | Runs, pieces of work and artifacts | Close a run when its work is done. The result goes back on the item it was opened from, for its giver to review. |
| `run notes` | Runs, pieces of work and artifacts | Keep what a run showed: what worked, what the builder had to change, or what blocked the work. The notes carry the label of what they were made from. Without a text: see the notes of the run. |
| `run brief` | Runs, pieces of work and artifacts | Get what the next one at a run needs first, in one answer and a fixed order: the goal, the open piece (or the one named) with its "done when" line and its tries, the last notes, the decisions, the lessons of its Playbook, the notes on pieces for you, and a small piece of the graph around the piece, inside a token budget. It says what was left out and why. |
| `decision add` | Runs, pieces of work and artifacts | Keep a decision taken in a run, in a sentence, with its reason: tied to the run and, with --piece, to one piece of it. |
| `decision list` | Runs, pieces of work and artifacts | See the decisions kept in a run, with their reasons, oldest first; or only those about one piece. |
| `lesson add` | Runs, pieces of work and artifacts | Keep a lesson for everyone who may read it: what was learned, with tags, from a run or about a Playbook. Unlike "memory save" it is shared, not private. |
| `lesson list` | Runs, pieces of work and artifacts | See the shared lessons you may read, oldest first: all, or only those with a tag, of a Playbook, or from a run. |
| `piece open` | Runs, pieces of work and artifacts | Open a piece of work in a run. Orchard records it and checks the order of the phases; it does not do the work. |
| `piece list` | Runs, pieces of work and artifacts | List the pieces of work of a run: its phase, its state, its AI actor, its allotted builder and what it waits for. |
| `piece show` | Runs, pieces of work and artifacts | See one piece of work of a run: its AI actor, its allotted builder, what it depends on, its tries and judgments. |
| `piece note` | Runs, pieces of work and artifacts | Write a note on a piece of work of a run to one builder or one AI actor, without handing the piece over. It is a notice to know on their To-do board (for an AI actor, on the board of its builder), and "piece show" lists it. |
| `piece give` | Runs, pieces of work and artifacts | Give a piece that is for another builder to them as an item on their board. This is how Playbooks connect. |
| `piece check` | Runs, pieces of work and artifacts | Check the "done when" line of a piece of work. A piece is done only when the line is met and its builder has judged it. |
| `piece return` | Runs, pieces of work and artifacts | Send a piece of work back to your AI actor with the changes you ask for. It stays the same piece, and the try is counted. |
| `judge` | Runs, pieces of work and artifacts | Record your judgment of what your AI actor brought: the options, your pick, your reason, the changes you ask for. A piece is done only after it; an AI actor can never judge. |
| `artifact save` | Runs, pieces of work and artifacts | Save what a piece of work produced (a report, a design, code) through the one door, into the store that fits its label, linked to its piece, item and phase. |
| `artifact list` | Runs, pieces of work and artifacts | See the artifacts of a run, an item or a builder. |
| `artifact show` | Runs, pieces of work and artifacts | See one artifact with the piece, the item and the phase that made it. |
| `playbook score` | Runs, pieces of work and artifacts | See how a Playbook does: how often a run reached its goal, pieces done at the first try, how often a builder changed the AI actor's result. Also who uses it: its runs and the Playbooks made from it. |
| `playbook propose` | Runs, pieces of work and artifacts | Propose a next version of a Playbook from what the runs showed. A version by its owner or a reviewer lands at once and is reviewed afterwards; anyone else's waits for one of them; through an AI actor it also needs the signature of the builder behind it. |
| `playbook proposals` | Runs, pieces of work and artifacts | See the proposed next versions of the Playbooks, where each stands, and the list for a review afterwards of the versions their owner or a reviewer published alone. |
| `brain search` | The main knowledge base over several stores | Search all the stores you may read at once: code, notes, product, design. A thing is found by its name and by a word inside its name: a heading "Release plan 2027" by "2027", a function findUserById by "user". A file is also found by the words of its running text (notes, Markdown, code, plain text): every word you give must stand somewhere in the same file, in any order and on any line, and the answer names the line, the heading or function it belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files. Every answer names its store. What you may not read is never ranked, counted or hinted at, and a store that does not know your key is not looked at; --under and --not-under only narrow that. |
| `brain explain` | The main knowledge base over several stores | See what one piece is, which store it is in, how it hangs together with the rest of that store, and which notes of the other stores name it. |
| `brain context` | The main knowledge base over several stores | Get the best allowed material around one or more pieces from all the stores you may read, inside one token budget: each part under the name of its store, with the notes that name the pieces. It says what was left out. |
| `myfiles` | The Files space: everything you can open | See everything you can open, in one list: what you put in, the artifacts you or your AI actors made, what your teams hold, what was shared with you. It is a view and holds no copy. |
| `myfiles open` | The Files space: everything you can open | Open one file from your Files list. The read is checked and written into the access log of the store the file is in. |
| `myfiles add` | The Files space: everything you can open | Put a file in by hand through the one door. It is checked for secrets and gets its label. |

## Start

### `init`

Make a new, empty store. Your key becomes the key of its owner.

```
orchard init --name TEXT --class code|internal|notes
```

- Who may run it: you, on your own computer.
- Store: makes a new store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--name TEXT` | yes | the name of the store (letters, digits, spaces, dots, dashes) |
| `--class code|internal|notes` | yes | what the store holds: code (may leave through the outside doors), internal or notes (never leave). It is never changed later |

## Keys

### `key make`

Make a new key file in your key folder. It never leaves your computer.

```
orchard key make NAME [--with-vault]
```

- Who may run it: you, on your own computer.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the key file (letters, digits, dots, dashes, underscores) |

| Option | Needed | What it is |
|---|---|---|
| `--with-vault` | no | also make a vault key (needed by an admin, to read hidden content and secrets sealed for the admins) |

### `key files`

List the key files in your key folder, with their key ids.

```
orchard key files
```

- Who may run it: you, on your own computer.
- Store: no store.

### `key add`

Register a key in the store: a person, an AI actor or a machine.

```
orchard key add --public TEXT [--name TEXT] [--person TEXT] [--kind person|actor|machine] [--role TEXT]… [--right TEXT]… [--vault TEXT] [--also TEXT]…
```

- Who may run it: the owner, or two different admins together (--also); the roles admin and auditor need two different admins.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--public TEXT` | yes | the public key, 64 hex letters, as "orchard key make" printed it |
| `--name TEXT` | no | a label for the key (default: key). A real name belongs into the person card (orchard builder add --name), not here: this label stays in a signed record |
| `--person TEXT` | no | the person word (default for a new person: p- and the first 10 hex letters of this key id; for a further key of a person, an AI actor or a machine: the person word of the person it belongs to; for the machine key of a cache, a seed or the server: a new word of its own, such as cache-ci1, which only the owner registers). A real name belongs into the person card (orchard builder add --name), not here |
| `--kind person|actor|machine` | no | person (default), actor (an AI actor) or machine |
| `--role TEXT` | no | a role: admin or auditor (give it once for each) (may be given more than once) |
| `--right TEXT` | no | a right, such as code or door-git (give it once for each) (may be given more than once) |
| `--vault TEXT` | no | the public half of the vault key of an admin, 64 hex letters |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key (may be given more than once) |

### `key change`

Give or take roles and rights of a registered key.

```
orchard key change KEY [--give-role TEXT]… [--take-role TEXT]… [--give-right TEXT]… [--take-right TEXT]… [--also TEXT]…
```

- Who may run it: to give or take a right: the owner alone, or two different admins together (--also); one admin alone may take a right away from a key that holds no admin or auditor role. To give or take the role admin or auditor: two different admins together (--also); the owner alone only while the store has fewer than two admins, and the owner with one admin in an emergency (both raise an alert). Anyone may take a role or a right off their own key alone.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…), as "orchard key list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--give-role TEXT` | no | a role to give: admin or auditor (may be given more than once) |
| `--take-role TEXT` | no | a role to take away (may be given more than once) |
| `--give-right TEXT` | no | a right to give (the owner alone may, or two different admins together) (may be given more than once) |
| `--take-right TEXT` | no | a right to take away (may be given more than once) |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key (may be given more than once) |

### `key revoke`

Revoke a key: it can sign nothing from now on. This is never undone.

```
orchard key revoke KEY --why TEXT [--also TEXT]…
```

- Who may run it: the owner, or two different admins together (--also); the roles admin and auditor need two different admins.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…) |

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | yes | why the key is revoked (3 to 200 characters) |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key (may be given more than once) |

### `key handover`

Start a hand-over of the store to a new owner key. It waits 7 days (14 when two admins start it), can be stopped meanwhile, and takes effect only when the new key accepts it.

```
orchard key handover --public TEXT --reason TEXT [--also TEXT]…
```

- Who may run it: the owner key, the spare owner key, both, or two admins.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--public TEXT` | yes | the public key of the new owner, 64 hex letters (the key must be registered already) |
| `--reason TEXT` | yes | why the store is handed over |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key (may be given more than once) |

### `key list`

List the keys registered in the store, with their roles and rights.

```
orchard key list
```

- Who may run it: anyone.
- Store: reads the store.

### `handover accept`

As the holder of the new owner key, accept a hand-over of the store after its days of waiting. Only then does it take effect.

```
orchard handover accept HANDOVER
```

- Who may run it: the holder of the new owner key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `HANDOVER` | yes | the id of the hand-over (r_…), as "orchard handover list" shows it |

### `handover stop`

Stop a hand-over of the store, or a replacement of the spare, while it waits. One person is enough: stopping only narrows.

```
orchard handover stop HANDOVER --reason TEXT
```

- Who may run it: the owner key, the spare owner key or one admin (not the auditor).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `HANDOVER` | yes | the id of the hand-over or replacement (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `handover list`

List the spare owner key and the hand-overs that wait, with when each can take effect, when it lapses and who may stop it.

```
orchard handover list [--all]
```

- Who may run it: the owner, an admin or the auditor (the holder of a new key sees its own).
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the hand-overs that took effect, were stopped or lapsed |

### `key spare`

Register the spare owner key (the first one takes effect at once), or replace it (that waits 7 days, and the current spare can stop it).

```
orchard key spare [--public TEXT] [--reason TEXT] [--finish TEXT]
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--public TEXT` | no | the public key, 64 hex letters, as "orchard key make" printed it on the other computer |
| `--reason TEXT` | no | why the spare is replaced (needed for a replacement) |
| `--finish TEXT` | no | the id (r_…) of a replacement that waited its 7 days: the new spare takes effect now |

### `key revoke-owner`

With the spare owner key: revoke the owner key at once, when it is lost or stolen. Everything it signed before stays valid.

```
orchard key revoke-owner --reason TEXT [--since TEXT]
```

- Who may run it: the spare owner key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |
| `--since TEXT` | no | the date from which the owner key was likely misused, such as 2026-11-01 (the auditor reviews what it signed from then) |

### `key take`

Emergency path: take the admin role or a right from the key of another admin, at once, while no second admin can sign. Reviewed within 7 days.

```
orchard key take KEY WHAT… --reason TEXT
```

- Who may run it: one admin, or the owner (never for a purge, a secret drop, giving anything, the auditor role or the owner key).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…) of the other admin |
| `WHAT…` | yes | what is taken: admin (the role), and / or rights of that key (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `key restore`

Say "no" to an emergency use: give back exactly what it took, and nothing more. The one who used the path may not use it again until the owner allows it.

```
orchard key restore EMERGENCY --reason TEXT
```

- Who may run it: another admin or the owner (not the one who used the path, not the one it narrowed).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `EMERGENCY` | yes | the id of the emergency use (r_…), as "orchard key takes" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `key take-allow`

As the owner, let a person use the emergency path again after a "no" to their emergency use.

```
orchard key take-allow PERSON --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the one who used the path |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `key takes`

See the uses of the emergency path: what was taken from which key, by whom, until when it is decided, and what is late.

```
orchard key takes [--all]
```

- Who may run it: the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also what was ended or decided |

## The rule book

### `rules show`

Show the rule book in force: every setting, its value and what it means.

```
orchard rules show
```

- Who may run it: anyone.
- Store: reads the store.

### `rules set`

Change settings of the rule book. Only the owner signs it.

```
orchard rules set [SETTING…] [--file PATH]
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[SETTING…]` | no | NAME=VALUE, such as votes.required=2 or trusted=ann,bob (give one or more) (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--file PATH` | no | a JSON file with the settings to change, as one object |

## The working folder

### `read`

Read the working folder into the store: every changed file becomes part of one change.

```
orchard read [--line TEXT] [--reason TEXT] [--no-gitignore] [--all] [--replace] [--only TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line the change goes to (default: the line the folder follows, or main); a line that is not there yet starts with this change, on top of the version the folder holds |
| `--reason TEXT` | no | why the change is made (default: a plain one that counts the files) |
| `--no-gitignore` | no | do not follow .gitignore files (.orchardignore still counts) |
| `--all` | no | open every file, trust nothing the folder remembers |
| `--replace` | no | the folder is the new truth of the line: what the line holds and the folder does not is deleted |
| `--only TEXT` | no | only the changed files under this path (a file or a folder, with "/") go into the change; the other changed files stay changed in the folder (give it once for each) (may be given more than once) |

### `checkout`

Write a version of the project into the working folder, byte for byte.

```
orchard checkout [--at TEXT] [--prefix TEXT] [--only TEXT]… [--force] [--mine TEXT]… [--read-only]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name or a change id (default: the line the folder follows, or main) |
| `--prefix TEXT` | no | only this folder of the project |
| `--only TEXT` | no | only this file (give it once for each) (may be given more than once) |
| `--force` | no | overwrite and remove files you changed (they are lost) |
| `--mine TEXT` | no | a file you changed and want to keep as it is, as your change to this version (give it once for each) (may be given more than once) |
| `--read-only` | no | make this folder a view to read only, of a line, a named version or a past point (--at); any number of folders may hold one, and nothing is read from it into the store |

### `status`

Show what changed in the working folder since it was last read or checked out.

```
orchard status
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Works on the working folder (--folder).

### `conflict show`

Show the files of a change that could not be put together with newer work: for each file what kind of conflict it is, and where both sides changed the same lines, those lines of the line, of the proposal and of the common start, with their line numbers (at most 20 files, 10 places and 12 lines a side; --json names the three sides by their content ids).

```
orchard conflict show PROPOSAL
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) of the change in conflict |

### `conflict write`

Write the three sides of a conflict next to your file, so you can make the version you want: FILE.line (the version of the line), FILE.proposal (the version of the proposal) and FILE.base (the version both started from). Your own file is not changed.

```
orchard conflict write PROPOSAL [--remove]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) of the change in conflict |

| Option | Needed | What it is |
|---|---|---|
| `--remove` | no | take the .line, .proposal and .base files of this proposal away again, when the conflict is solved; a file you changed since it was written stays, and is named |

### `bisect`

Find the change that broke something by halving the history: start --good A --bad B, then good, bad or skip for each version it checks out, then reset.

```
orchard bisect STEP [CHANGE] [--good TEXT] [--bad TEXT]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `STEP` | yes | start, good, bad, skip, status or reset |
| `[CHANGE]` | no | with good, bad or skip: the version (default: the one the search checked out) |

| Option | Needed | What it is |
|---|---|---|
| `--good TEXT` | no | with start: a version that works: a line name, a named version or a change id |
| `--bad TEXT` | no | with start: a version that is broken: a line name, a named version or a change id (default: main) |

### `shelf put`

Put half-done work aside: the changed files of this folder are saved to a private side line and the folder equals its last checkout again.

```
orchard shelf put [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `shelf list`

List the work you have put aside from this folder.

```
orchard shelf list [--all]
```

- Who may run it: any registered key.
- Store: reads the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the shelves of your other folders, and the ones you dropped |

### `shelf bring`

Bring work you put aside back into this folder, byte for byte as it was. Nothing lands.

```
orchard shelf bring NUMBER
```

- Who may run it: any registered key.
- Store: reads the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `NUMBER` | yes | the number of the shelf, as "orchard shelf list" prints it |

### `shelf drop`

Drop work you put aside and no longer want. No history is erased: the shelf's change and its moves stay.

```
orchard shelf drop NUMBER [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `NUMBER` | yes | the number of the shelf, as "orchard shelf list" prints it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `tidy plan`

List the files in your folder that the project does not know. Nothing is removed.

```
orchard tidy plan
```

- Who may run it: you, on your own computer.
- Store: reads the store.
- Works on the working folder (--folder).

### `tidy`

Remove from your folder the files the project does not know, only with --yes; without it, only list them. Never a file an ignore rule protects.

```
orchard tidy [--yes]
```

- Who may run it: you, on your own computer.
- Store: reads the store.
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--yes` | no | do it; without this the command only shows what it would do |

### `skipped show`

Say which rule made the reading skip a file: the ignore file, the line and the pattern, or "not ignored".

```
orchard skipped show PATH [--no-gitignore]
```

- Who may run it: you, on your own computer.
- Store: no store.
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in the working folder |

| Option | Needed | What it is |
|---|---|---|
| `--no-gitignore` | no | do not follow .gitignore files (.orchardignore still counts) |

### `folder add`

Open one more working folder of this store, on its own line (or as a read-only view), and give it a short name. A second folder on a line that another folder on this computer edits is refused.

```
orchard folder add NAME [PATH] [--at TEXT] [--read-only]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | a short name for the folder: small letters, digits, ".", "_" or "-" (it is shown in the history of the changes made there) |
| `[PATH]` | no | the new folder (default: the working folder, --folder or the current folder) |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | the line the folder follows (default: main); with --read-only also a named version or a change id |
| `--read-only` | no | a view to read only: nothing can be read from it into the store; any number of folders may hold one |

### `folder list`

See every working folder of this store on this computer and the line each one follows, so you can see why a line is taken.

```
orchard folder list
```

- Who may run it: anyone.
- Store: reads the store.

### `folder remove`

End a working folder and free its line. It lists the files that were never saved first, and removes the folder only when asked plainly (--yes).

```
orchard folder remove NAME [--yes]
```

- Who may run it: anyone.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the short name of the folder (orchard folder list) |

| Option | Needed | What it is |
|---|---|---|
| `--yes` | no | do it; without this the command only shows what it would do |

## History

### `history`

Show the changes of a line, newest first, with who made them and why. It shows the main path of the line (as "git log --first-parent"): a merge is one change, and the changes it brought in from the merged line are not listed; a line under the list says how many were left out. With --all it shows every change of the history (as "git log"). When --limit cuts the list (20 when not given), a line under it says how many of how many are shown.

```
orchard history [--at TEXT] [--limit NUMBER] [--all]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--limit NUMBER` | no | show at most this many rows |
| `--all` | no | show every change of the history, also those that came in through merged lines (as "git log" shows them), newest first by their time; without it only the main path is shown |

### `file show`

Show one file as it was at a version.

```
orchard file show PATH [--at TEXT] [--out PATH]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in the project (with "/") |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--out PATH` | no | write the bytes into this new file instead of showing them |

### `file list`

List every file a line knows, with its colour: yellow live, red deleted, gray hidden.

```
orchard file list [--at TEXT]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |

### `file versions`

Show every version one file had on a line, with its colour.

```
orchard file versions PATH [--at TEXT]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in the project (with "/") |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |

### `diff`

Show which files differ between two versions. A renamed file is one line, "renamed old -> new", as Git shows it.

```
orchard diff FROM TO [--no-renames]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `FROM` | yes | the older version: a line name, a named version or a change id |
| `TO` | yes | the newer version: a line name, a named version or a change id |

| Option | Needed | What it is |
|---|---|---|
| `--no-renames` | no | do not pair renamed files: a rename is shown as "deleted" and "added" (as git diff --no-renames); without it a deleted and an added file are one renamed file when their content is the same or at least 50% the same |

### `file diff`

Show the changed lines of one file between two versions, as "git diff" shows them.

```
orchard file diff PATH [--from TEXT] [--to TEXT] [--context NUMBER]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in the project (with "/") |

| Option | Needed | What it is |
|---|---|---|
| `--from TEXT` | no | the older version: a line name, a named version or a change id (default: the change before --to) |
| `--to TEXT` | no | the newer version: a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--context NUMBER` | no | how many unchanged lines are shown around each change (default: 3) |

### `blame`

Show, for each line of a file, the change that last changed it, with who and why. It follows the file across a rename.

```
orchard blame PATH [--at TEXT]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in the project (with "/") |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |

### `change show`

Show one landed change in full: its reason, who made it, its signature facts, its files and their changed lines.

```
orchard change show CHANGE [--context NUMBER]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | a change id (or a line or a named version: its newest change) |

| Option | Needed | What it is |
|---|---|---|
| `--context NUMBER` | no | how many unchanged lines are shown around each change (default: 3) |

### `history summary`

Show how many changes each person made on a line, or between two versions, with the first and the last date.

```
orchard history summary [--at TEXT] [--from TEXT]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--from TEXT` | no | count only the changes after this version: a line name, a named version or a change id, of the history of --at |

### `revert`

Undo one chosen change by a new change: the files go back to what they were before it. Nothing is erased; it passes the one door.

```
orchard revert CHANGE [--line TEXT] [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change to undo (a change id) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line the undo lands on (default: the line the folder follows, or main) |
| `--reason TEXT` | no | why, in a sentence |

## Changes, votes and reviews

### `propose`

Offer the work of one line (your side line) as a change to another line (main).

```
orchard propose --from TEXT [--to TEXT] --reason TEXT [--break-glass TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--from TEXT` | yes | the line that holds the work |
| `--to TEXT` | no | the line the change goes to (default: main) |
| `--reason TEXT` | yes | why the change is made |
| `--break-glass TEXT` | no | land at once in an emergency, with this typed reason (code store; reviewed afterwards) |

### `proposal change`

Change a proposal that waits for votes, to what a line holds now. Its votes start again.

```
orchard proposal change PROPOSAL --from TEXT [--reason TEXT]
```

- Who may run it: the person who offered it.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) |

| Option | Needed | What it is |
|---|---|---|
| `--from TEXT` | yes | the line that holds the new version of the work |
| `--reason TEXT` | no | a new reason (default: the reason it has) |

### `vote`

Vote yes or no on a proposal that waits for votes.

```
orchard vote PROPOSAL VERDICT [--note TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) |
| `VERDICT` | yes | yes or no |

| Option | Needed | What it is |
|---|---|---|
| `--note TEXT` | no | a short note (at most 200 characters) |

### `proposal withdraw`

Take back a proposal that waits for votes; or close a proposal in conflict, once you have solved the conflict (made the file on the line and read it in).

```
orchard proposal withdraw PROPOSAL
```

- Who may run it: the person who offered it, or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) |

### `proposal list`

List what waits: proposals that wait for votes or are in conflict, and owed reviews.

```
orchard proposal list
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

### `proposal show`

Show one proposal: its files, its votes, and how the count stands.

```
orchard proposal show PROPOSAL
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `PROPOSAL` | yes | the proposal id (p_…) |

### `proposal tick`

Let time pass: a round of voting that ran out opens a second round, or the proposal is rejected.

```
orchard proposal tick
```

- Who may run it: anyone.
- Store: writes the store.

### `review`

Review a change that landed without votes: ok or not-ok.

```
orchard review CHANGE VERDICT [--note TEXT]
```

- Who may run it: another person (for break-glass: one who holds the code right).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change id (c_…) |
| `VERDICT` | yes | ok or not-ok |

| Option | Needed | What it is |
|---|---|---|
| `--note TEXT` | no | a note; needed for not-ok: say what is wrong |

### `undo`

Move a line back one step. Nothing is erased. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line.

```
orchard undo [--line TEXT]
```

- Who may run it: a person (the owner on a guarded line).
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

### `redo`

Bring back what the newest undo of a line took away. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line.

```
orchard redo [--line TEXT]
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

## Hidden content and secrets (admins)

### `hide`

Hide one content: its bytes leave the store, a sealed copy stays for the admins.

```
orchard hide CONTENT [--at TEXT] --why TEXT [--priority secret|personal|legal|other] [--keep TEXT]…
```

- Who may run it: an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CONTENT` | yes | the content id (f_…), or the path of a file on the line --at |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--why TEXT` | yes | why it is hidden (8 to 500 characters; never repeat what is hidden) |
| `--priority secret|personal|legal|other` | no | what to purge first: secret, personal, legal or other (default: other) |
| `--keep TEXT` | no | a content (id or path) that shares text with it and stays readable (give it once for each) (may be given more than once) |

### `hide plan`

Show what a hide would do, without doing it: where the content stands, what shares its text.

```
orchard hide plan CONTENT [--at TEXT] [--keep TEXT]…
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `CONTENT` | yes | the content id (f_…), or the path of a file on the line --at |

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--keep TEXT` | no | a content (id or path) that shares text with it and stays readable (give it once for each) (may be given more than once) |

### `sweep`

Move to gray the files of a line that were deleted more than some days ago.

```
orchard sweep [--line TEXT] --days NUMBER --why TEXT [--priority secret|personal|legal|other]
```

- Who may run it: an admin.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--days NUMBER` | yes | how many days a file must have been deleted |
| `--why TEXT` | yes | why (8 to 500 characters) |
| `--priority secret|personal|legal|other` | no | what to purge first: secret, personal, legal or other (default: other) |

### `sweep plan`

Show what a sweep would do, without doing it.

```
orchard sweep plan [--line TEXT] --days NUMBER
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--days NUMBER` | yes | how many days a file must have been deleted |

### `purge ask`

Ask for the purge of a hidden content (step one of two; another admin agrees).

```
orchard purge ask CONTENT --why TEXT
```

- Who may run it: an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CONTENT` | yes | the content id (f_…) of hidden content |

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | yes | why it must go for good (8 to 500 characters) |

### `purge`

Agree to an ask for a purge (step two): the sealed copy is gone for good.

```
orchard purge CONTENT --ask NUMBER
```

- Who may run it: a second admin (not the one who asked).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CONTENT` | yes | the content id (f_…) |

| Option | Needed | What it is |
|---|---|---|
| `--ask NUMBER` | yes | the number of the ask you agree to, as "purge ask" printed it |

### `hidden list`

Show the hidden queue: every hidden or purged content, oldest first. Only for an admin, with the admin's own key.

```
orchard hidden list
```

- Who may run it: an admin.
- Store: reads the store.
- Signs with your key (--key).

### `hidden read`

Open the sealed copy of one hidden content with your vault key, into a new file. It is never shown on the screen.

```
orchard hidden read CONTENT --out PATH [--vault TEXT]
```

- Who may run it: an admin.
- Store: reads the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CONTENT` | yes | the content id (f_…) of hidden content, as "hidden list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--out PATH` | yes | the new file the plain bytes are written into: hidden content or a secret value is never shown on the screen; name a file with --out, outside every store folder and working folder |
| `--vault TEXT` | no | the name of your vault key file (default: your key name followed by ".vault") |

### `secret list`

List the masked secrets: where, which rule, when. Never a value. Only for an admin, with the admin's own key.

```
orchard secret list
```

- Who may run it: an admin.
- Store: reads the store.
- Signs with your key (--key).

### `secret read`

Open the sealed value of one masked secret with your vault key, into a new file. It is never shown on the screen.

```
orchard secret read NUMBER [--vault TEXT] --out PATH
```

- Who may run it: an admin.
- Store: reads the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NUMBER` | yes | the number of the secret, as "secret list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--vault TEXT` | no | the name of your vault key file (default: your key name followed by ".vault") |
| `--out PATH` | yes | the new file the plain bytes are written into: hidden content or a secret value is never shown on the screen; name a file with --out, outside every store folder and working folder |

### `secret drop`

Drop the sealed value of one masked secret. Two admins sign the one request.

```
orchard secret drop NUMBER --why TEXT [--also TEXT]…
```

- Who may run it: two different admins.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NUMBER` | yes | the number of the secret, as "secret list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | yes | why (8 to 500 characters) |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key (may be given more than once) |

### `hold set`

Keep a store, a folder or a builder from being destroyed while a legal case runs: purge and the clean-up stop for it. Hiding still works.

```
orchard hold set ON [NAME] --case TEXT --reason TEXT [--from TEXT] [--to TEXT]
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ON` | yes | what the hold keeps: store, folder or builder |
| `[NAME]` | no | the folder (such as legal/contracts) or the person word of the builder; nothing for the store |

| Option | Needed | What it is |
|---|---|---|
| `--case TEXT` | yes | the case name: one word (small letters, digits, dot, dash), never the details of the case |
| `--reason TEXT` | yes | why, in a sentence |
| `--from TEXT` | no | keep only what was made from this date on, such as 2026-01-01 |
| `--to TEXT` | no | keep only what was made up to this date, such as 2026-06-30 |

### `hold end`

Ask for the end of a hold. A second, different person decides it: another admin, or the owner.

```
orchard hold end HOLD --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `HOLD` | yes | the id of the hold (r_…), as "orchard hold list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `hold narrow`

Ask to make a hold smaller: a smaller place or a shorter time span. A second, different person decides it.

```
orchard hold narrow HOLD ON [NAME] --reason TEXT [--from TEXT] [--to TEXT]
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `HOLD` | yes | the id of the hold (r_…) |
| `ON` | yes | what the hold keeps from then on: store, folder or builder |
| `[NAME]` | no | the folder or the person word of the builder |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |
| `--from TEXT` | no | keep only what was made from this date on, such as 2026-01-01 |
| `--to TEXT` | no | keep only what was made up to this date, such as 2026-06-30 |

### `hold list`

See every hold that stands: what it keeps, its case, who set it and since when, and the asks to end or narrow it.

```
orchard hold list [--all]
```

- Who may run it: the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also what was ended or decided |

## Releases

### `release`

Release a labelled change into this store: made from tighter material, kept here on purpose.

```
orchard release [PROPOSAL] [--packet PATH] --why TEXT
```

- Who may run it: a person who holds the right release-notes or release-internal.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[PROPOSAL]` | no | the proposal id (p_…) of the labelled change |

| Option | Needed | What it is |
|---|---|---|
| `--packet PATH` | no | a file that holds the bytes of the change (instead of a proposal id) |
| `--why TEXT` | yes | why this may be kept in this store (a typed reason) |

### `publish release`

Step 1 of the public release path: release one exact version of one file for publishing. What was sent cannot be taken back: "publish withdraw" only stops further sending, and a withdrawn version is not released again.

```
orchard publish release PATH [--line TEXT] --item TEXT [--batch TEXT] --why TEXT
```

- Who may run it: a person who holds the right release-notes or release-internal.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file on the line |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main; it does not follow the line of the working folder, because what is released may leave the company) |
| `--item TEXT` | yes | what kind of item it is, in one word (such as promo, press, logo) |
| `--batch TEXT` | no | the campaign it belongs to, in one word |
| `--why TEXT` | yes | why it may be made public (a typed reason) |

### `publish approve`

Step 2 (or 3) of the public release path: approve releases for publishing. What was sent cannot be taken back: "publish withdraw" only stops further sending, and a withdrawn version is not released again.

```
orchard publish approve RELEASE… [--batch TEXT] [--not-before TIME]
```

- Who may run it: another person, who holds the right publish (or publish-third).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RELEASE…` | yes | the release id (r_…); give one or more (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--batch TEXT` | no | the campaign every release named belongs to |
| `--not-before TIME` | no | nothing of these releases is sent before this time (a date such as 2027-01-31T09:00:00Z) |

### `publish withdraw`

Withdraw a release for publishing: nothing more of it is sent.

```
orchard publish withdraw RELEASE --why TEXT
```

- Who may run it: a person who released or approved it, the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RELEASE` | yes | the release id (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | yes | why (a typed reason) |

### `publish list`

List the releases for publishing: the state of each, and whether its version is sent now, and if not, why.

```
orchard publish list
```

- Who may run it: anyone.
- Store: reads the store.

## The auditor and the logs

### `audit anchor`

Sign the ends of all logs (an anchor), keep it in the store and in your outside copy.

```
orchard audit anchor --copy PATH
```

- Who may run it: the auditor (or the owner, while the owner holds no admin key).
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--copy PATH` | yes | the file of the copy of the anchors that the auditor keeps outside the store |

### `audit read`

Read the rows of one log as the auditor. The read itself is written down.

```
orchard audit read LOG [--after NUMBER] [--limit NUMBER]
```

- Who may run it: the auditor (or the owner, while the owner holds no admin key).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `LOG` | yes | the name of the log, such as admin, keys, changes, outbound |

| Option | Needed | What it is |
|---|---|---|
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

### `audit check`

Check every log against every anchor (the store's, and those of your outside copy).

```
orchard audit check [--copy PATH]
```

- Who may run it: anyone.
- Store: writes the store.

| Option | Needed | What it is |
|---|---|---|
| `--copy PATH` | no | the file of the copy of the anchors that the auditor keeps outside the store |

### `admin log`

Show the admin log: every act of the short list, with who did it and who is told.

```
orchard admin log [--after NUMBER] [--limit NUMBER]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

### `admin summary`

A short summary of the admin log for the owner: how often each act happened, and by whom.

```
orchard admin summary [--after NUMBER]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--after NUMBER` | no | start after this row number (default: 0) |

### `outbound log`

Show the outbound log: everything sent through an outside door, and every refusal.

```
orchard outbound log [--after NUMBER] [--limit NUMBER]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

## Alerts

### `alerts`

Show the alerts meant for you (owner, auditor, admins) that you have not marked as seen.

```
orchard alerts [--all]
```

- Who may run it: the owner, the auditor or an admin.
- Store: reads the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the alerts you marked as seen |

### `alerts seen`

Mark alerts as seen. This is kept in your key folder, never in the store.

```
orchard alerts seen [NUMBER…] [--all]
```

- Who may run it: the owner, the auditor or an admin.
- Store: reads the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[NUMBER…]` | no | the number of an alert, as "orchard alerts" shows it; give one or more (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every alert meant for you |

## The Git door

### `git import`

Bring one branch of a Git repository into the store, each commit as one change signed by your key, its tags as named versions; one import record is written. The tags are part of the history that comes in: they are marked as Git tags, with who made them as written, "imported, not proved", and a machine key with the right door-git brings them in too. A new name is still given only with "orchard named add".

```
orchard git import REPOSITORY --name TEXT [--branch TEXT] [--signer-key TEXT]…
```

- Who may run it: a key that holds the right door-git.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `REPOSITORY` | yes | the Git repository on this computer (its folder) |

| Option | Needed | What it is |
|---|---|---|
| `--name TEXT` | yes | a short name: the changes land on the line git/<name> |
| `--branch TEXT` | no | the branch to bring in (default: the one HEAD names) |
| `--signer-key TEXT` | no | a public key file (SSH or OpenPGP) to check the old Git signatures with; give it once for each file. Without one, old signatures are "not checked" (may be given more than once) |

### `git bundle`

Write the lines of a code store into a Git bundle file, through the outbound check. The named versions of the lines in it go in as Git tags. Its HEAD is the newest change of the line "main" if that line is in the bundle, else of the line given with --line, else of the first line by name, so a plain "git clone FILE" checks those files out. (Git picks the branch name by that change: when several lines end at the same change, the clone may be on another of them, as with a bundle Git makes itself.)

```
orchard git bundle FILE [--line TEXT] [--format sha1|sha256]
```

- Who may run it: a key that holds the right door-git.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the new bundle file |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the one line to put in, with the named versions of its history (default: every line) |
| `--format sha1|sha256` | no | the object format of the bundle (default: sha1) |

### `git compare`

Compare a line with a branch of a Git repository and name what differs.

```
orchard git compare REPOSITORY [--line TEXT] [--branch TEXT]
```

- Who may run it: anyone; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `REPOSITORY` | yes | the Git repository on this computer (its folder) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line of the store (default: the line the folder follows, or main) |
| `--branch TEXT` | no | the branch (default: the one HEAD names) |

### `git commit`

For a change id, the Git commit it stands for (commit, tree, parents); for a Git commit id, the change it stands for. Worked out, never stored.

```
orchard git commit ID
```

- Who may run it: anyone.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `ID` | yes | a change id (c_…), or a Git commit id (40 or 64 hex letters) of a change on a line of the store |

### `git map`

List the changes of a line, newest first, each with the Git commit it stands for. Worked out, never stored. It lists the main path of the line (as "git rev-list --first-parent"): the commits a merge brought in from the merged line are not listed; a line under the list says how many were left out. With --all it lists every commit of the history, in the order of "git rev-list". When --limit cuts the list, a line under it says how many of how many are shown.

```
orchard git map --line TEXT [--limit NUMBER] [--all]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | yes | the line |
| `--limit NUMBER` | no | show at most this many changes (default 50, at most 1000) |
| `--all` | no | show every change of the history, also those that came in through merged lines (as "git log" shows them), newest first by their time; without it only the main path is shown |

### `git serve`

Answer "git clone", "git fetch" and "git push" on this computer (127.0.0.1), at an address with a secret of the run, until stopped (Ctrl+C, or the end of standard input).

```
orchard git serve [--port NUMBER] [--seconds NUMBER]
```

- Who may run it: a key that holds the right door-git.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--port NUMBER` | no | the port (default: one the system picks) |
| `--seconds NUMBER` | no | stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends) |

### `import list`

See every import from Git that ever happened: who ran it and when, where it landed and how many changes came in.

```
orchard import list
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `import show`

Read one import record in full: where the history came from, its last commit, how many changes, the old authors, and whether old Git signatures were checked.

```
orchard import show RECORD
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RECORD` | yes | the id of the import record (r_…), as "orchard import list" prints it |

### `author match`

As the person who ran the import, or as an admin, propose that a name in old Git history is one of today's people. It does nothing until that person confirms it.

```
orchard author match NAME PERSON --reason TEXT
```

- Who may run it: the person who ran the import, or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the old Git name exactly as written in the history, such as "Ann Lee <ann@example.com>" |
| `PERSON` | yes | the person word of the registered person |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `author confirm`

Confirm with your own key that an old Git name is you. Only then is your name shown. It gives no right and no vote.

```
orchard author confirm MATCH
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MATCH` | yes | the id of the match (r_…), as your To-do board or "orchard author match" shows it |

### `author unmatch`

Take a wrong match of an old Git name back. The old record stays readable.

```
orchard author unmatch MATCH --reason TEXT
```

- Who may run it: the person who proposed the match, the person it names, or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MATCH` | yes | the id of the match (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

## The CI door

### `ci changes`

Show which files changed between two versions of a line, as the CI door answers a CI job.

```
orchard ci changes [--line TEXT] [--change TEXT] [--since TEXT]
```

- Who may run it: a key that holds the right door-ci.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |
| `--change TEXT` | no | a change id of the line's history (default: the head of the line) |
| `--since TEXT` | no | the older version: a change id of the same line (default: the change before) |

### `ci export`

Write one version of a line into a new archive file (tar, tar.gz or zip), through the outbound check.

```
orchard ci export FILE [--line TEXT] [--change TEXT] [--since TEXT] [--have TEXT]… [--archive tar|tar.gz|zip]
```

- Who may run it: a key that holds the right door-ci.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the new archive file |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |
| `--change TEXT` | no | a change id of the line's history (default: the head of the line) |
| `--since TEXT` | no | only what was added or changed since this change of the line (what was deleted is named in the manifest) |
| `--have TEXT` | no | a content id (f_…) the job holds already: it is named in the manifest and not sent (give it once for each) (may be given more than once) |
| `--archive tar|tar.gz|zip` | no | the kind of archive: tar, tar.gz, zip |

### `ci fetch`

Write file contents, named by their ids, into a new archive file, through the outbound check.

```
orchard ci fetch FILE ID… [--line TEXT] [--change TEXT] [--archive tar|tar.gz|zip]
```

- Who may run it: a key that holds the right door-ci.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the new archive file |
| `ID…` | yes | a content id (f_…) of a file of the version or of its history; give one or more (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |
| `--change TEXT` | no | a change id of the line's history (default: the head of the line) |
| `--archive tar|tar.gz|zip` | no | the kind of archive: tar, tar.gz, zip |

### `ci released`

Write what was released for publishing (a notes or internal store) into a new archive file.

```
orchard ci released FILE [--archive tar|tar.gz|zip]
```

- Who may run it: a key that holds the right door-ci.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the new archive file |

| Option | Needed | What it is |
|---|---|---|
| `--archive tar|tar.gz|zip` | no | the kind of archive: tar, tar.gz, zip |

### `ci record`

Record the result of a CI run on a version, signed by the CI machine. It changes nothing else.

```
orchard ci record CHANGE NAME STATE [--summary TEXT] [--artifact TEXT]…
```

- Who may run it: a CI machine: a key of the kind machine that holds the right door-ci.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change id (c_…) the run was on |
| `NAME` | yes | what ran, such as unit-tests or build |
| `STATE` | yes | started, passed, failed, cancelled |

| Option | Needed | What it is |
|---|---|---|
| `--summary TEXT` | no | a short summary (at most 1000 characters) |
| `--artifact TEXT` | no | the content id (f_…) of something the run made (give it once for each) (may be given more than once) |

### `ci results`

List the CI results recorded on a version.

```
orchard ci results CHANGE [--latest]
```

- Who may run it: anyone.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change id (c_…) |

| Option | Needed | What it is |
|---|---|---|
| `--latest` | no | only the newest result of each name |

## Upkeep

### `verify`

Check the whole store in one report: records, contents, the logs against the anchors, and hidden text left anywhere.

```
orchard verify [--quick] [--copy PATH]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--quick` | no | do not read every stored content again (faster; the records are still checked) |
| `--copy PATH` | no | the auditor's copy of the anchors outside the store: the logs are checked against it too |

### `health`

Show the health of a store: sizes, lines, what waits, hidden content, keys, anchors, alerts, and what needs a person.

```
orchard health [--copy PATH] [--alerts-after NUMBER]
```

- Who may run it: anyone.
- Store: writes the store.

| Option | Needed | What it is |
|---|---|---|
| `--copy PATH` | no | the auditor's copy of the anchors outside the store: the logs are checked against it too |
| `--alerts-after NUMBER` | no | count only the alerts after this row of the admin log |

### `backup`

Make a backup of the store into a new or empty folder. It is checked before it counts.

```
orchard backup FOLDER
```

- Who may run it: anyone.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | the new (or empty) folder of the backup, outside the store folder |

### `backup check`

Check a backup folder where it lies, and change nothing in it.

```
orchard backup check FOLDER
```

- Who may run it: anyone.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | the folder of the backup |

### `restore`

Put a backup into a new or empty folder, as a store that verifies. It never writes over anything.

```
orchard restore BACKUP FOLDER
```

- Who may run it: anyone.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `BACKUP` | yes | the folder of the backup |
| `FOLDER` | yes | the new (or empty) folder of the restored store |

### `cleanup plan`

Show what a clean-up would take away now, and what it would only mark for the next round.

```
orchard cleanup plan
```

- Who may run it: anyone.
- Store: reads the store.

### `cleanup`

Take away contents nothing uses (a signed act of an admin). The first round only marks; what was unused for a whole round goes at the next.

```
orchard cleanup --why TEXT
```

- Who may run it: an admin.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | yes | why the clean-up is done (8 to 500 characters) |

### `cleanup history`

List the clean-up rounds that were done: when, by whom, why, and what each took away.

```
orchard cleanup history [--after NUMBER] [--limit NUMBER]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

### `cold plan`

List the old versions that could go to a cold place. The move itself is not built yet: nothing is moved.

```
orchard cold plan [--changes NUMBER] [--days NUMBER] [--limit NUMBER]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--changes NUMBER` | no | old means: left the files of its line at least this many changes ago (default: 20) |
| `--days NUMBER` | no | and at least this many days ago |
| `--limit NUMBER` | no | show at most this many rows |

### `repair plan`

See what is damaged in a store, where a proven copy would come from, and what would be set aside. It changes nothing.

```
orchard repair plan [--backup TEXT]… [--clone TEXT]… [--from-server] [--logs-copy PATH]
```

- Who may run it: anyone.
- Store: opens the store itself (read-only unless it writes).

| Option | Needed | What it is |
|---|---|---|
| `--backup TEXT` | no | the folder of a backup to take proven copies from (it counts only when it passes "backup check"); give it once for each backup (may be given more than once) |
| `--clone TEXT` | no | the folder of another copy of this store (another machine's clone) to take contents from, each checked by its hash; give it once for each (may be given more than once) |
| `--from-server` | no | on a clone: fetch damaged contents again from the server it follows (only asks: nothing is written there) |
| `--logs-copy PATH` | no | the auditor's copy of the anchors outside the store: a records file is put back only when it fits it too |

### `repair`

Carry out one repair plan, as an admin: only copies proven the same are put back, damaged bytes are set aside, never a record changed. Without --yes it only shows the plan.

```
orchard repair PLAN [--backup TEXT]… [--clone TEXT]… [--from-server] [--logs-copy PATH] [--why TEXT] [--yes]
```

- Who may run it: an admin.
- Store: opens the store itself (read-only unless it writes).
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAN` | yes | the id of the plan (r_…), as "orchard repair plan" printed it |

| Option | Needed | What it is |
|---|---|---|
| `--backup TEXT` | no | the folder of a backup to take proven copies from (it counts only when it passes "backup check"); give it once for each backup (may be given more than once) |
| `--clone TEXT` | no | the folder of another copy of this store (another machine's clone) to take contents from, each checked by its hash; give it once for each (may be given more than once) |
| `--from-server` | no | on a clone: fetch damaged contents again from the server it follows (only asks: nothing is written there) |
| `--logs-copy PATH` | no | the auditor's copy of the anchors outside the store: a records file is put back only when it fits it too |
| `--why TEXT` | no | why the repair is done (at least 8 characters) |
| `--yes` | no | do it; without this the command only shows what it would do |

### `repair lost`

Sign a damaged part with no proven copy as lost, so the store can be written to again; every check keeps reporting the loss. Two different admins (the owner alone when the owner is the only admin).

```
orchard repair lost PART [--why TEXT] [--also TEXT]…
```

- Who may run it: two different admins.
- Store: opens the store itself (read-only unless it writes).
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PART` | yes | the part as "orchard repair plan" names it, such as content:f_… or row:keys:12 |

| Option | Needed | What it is |
|---|---|---|
| `--why TEXT` | no | why the part is lost: what was looked for, and where (at least 8 characters) |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key (may be given more than once) |

## The AI tool server

### `tools list`

See every tool the AI tool server offers: its name, title, description, its mark (reads or changes) and its inputs, from the one table of the tool server. It opens no store and needs no key. It also prints the lines a Connector definition needs to list these tools.

```
orchard tools list [--mark reads|changes] [--persona TEXT]
```

- Who may run it: anyone; with --persona, a person, with their own key.
- Store: no store.

| Option | Needed | What it is |
|---|---|---|
| `--mark reads|changes` | no | only the tools with this mark: reads (it only reads) or changes (it writes) |
| `--persona TEXT` | no | only the tools the rule of this persona (a function word, such as developer) lets through, as the register holds the Connector "orchard" now; needs --store and your key |

### `tools serve`

Serve the store to an AI coding tool whose model runs inside the company, as tools, over standard input and output (until the input ends). It is an inside part: it needs --inside, for a store of every class; an AI app of another company is reached only through the outside AI door, which is off and not built yet. The tools read the store, ask the knowledge graph (search, explain, trace, context, affected, impact, the links of a note, the notes that are out of date) and offer a change. A tool runs only inside the session of an AI actor, and only when the Connector "orchard", version 1.0.0, in the register lists it with its mark: "reads" for a tool that only reads, "changes" for a tool that writes (orchard_offer, orchard_take_back, orchard_keep). The server names its tools when it is asked tools/list.

```
orchard tools serve [--actor TEXT] [--read-only] [--inside]
```

- Who may run it: anyone (to read), who says --inside; with --actor, the key of an AI actor of the store.
- Store: opens the store itself (read-only unless it writes).
- Speaks over standard input and output; nothing else is written to standard output while it runs.

| Option | Needed | What it is |
|---|---|---|
| `--actor TEXT` | no | the key file (in your key folder) of the AI actor the server acts as; without it, the server lists its tools and runs none of them (a tool runs only inside the session of an AI actor) |
| `--read-only` | no | only read, also with an actor key: the store is opened read-only |
| `--inside` | no | say plainly that the model of the AI tool runs inside the company; needed for a store of every class (code, internal, notes). Without it the server is refused: it does not pass the outbound check, so it never serves an AI app of another company |

### `tools plugin`

Orchard brings no Plugin of its own, so this command writes nothing and says so. A company connects its own agent with its own Plugin: the tools come from "orchard tools serve" (orchard tools list prints them, with the lines for a Connector definition), the events of a session go to "orchard session event" (orchard help session event), and a Plugin runs only once it is in the register (orchard register add). The server enforces every rule either way.

```
orchard tools plugin FOLDER
```

- Who may run it: anyone.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | a folder name; nothing is written into it |

## The server and clones

### `server start`

Serve this store to clones on this computer (127.0.0.1) until stopped (Ctrl+C, or the end of standard input). Every call must be signed by a registered key.

```
orchard server start [--port NUMBER] [--host TEXT] [--cert PATH] [--cert-key PATH] [--seconds NUMBER] [--server-key TEXT]
```

- Who may run it: you, on your own computer.
- Store: writes the store.

| Option | Needed | What it is |
|---|---|---|
| `--port NUMBER` | no | the port (default: one the system picks) |
| `--host TEXT` | no | the address to listen on (default: 127.0.0.1). Any other address needs --cert and --cert-key: the connection is then encrypted |
| `--cert PATH` | no | the certificate of the server, a PEM file (made with "orchard server cert") |
| `--cert-key PATH` | no | the private key of that certificate, a PEM file |
| `--seconds NUMBER` | no | stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends) |
| `--server-key TEXT` | no | the key file of the server's own machine key, the one "orchard server key" named: it signs the hidden list for caches and seeds. Without it the list is signed by nobody, and every cache and seed serves nothing |

### `server status`

Say whether a server runs for this store, and at which address.

```
orchard server status
```

- Who may run it: you, on your own computer.
- Store: opens the store itself (read-only unless it writes).

### `server limits`

Show the limits of the server and of its clients: each with its default, its range and the code a call gets that breaks it.

```
orchard server limits
```

- Who may run it: anyone.
- Store: no store.

### `server cert`

Make a certificate and its key for a server that listens beyond this computer, and print the fingerprint that clients pin.

```
orchard server cert NAME [--out PATH] [--days NUMBER]
```

- Who may run it: you, on your own computer.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name or address the server is reached at, such as orchard.example.internal or 10.0.0.5 |

| Option | Needed | What it is |
|---|---|---|
| `--out PATH` | no | the folder the two new files are written into (default: the current folder) |
| `--days NUMBER` | no | how long the certificate is good (default: 365) |

### `remote add`

Give a server a short name on this computer.

```
orchard remote add NAME URL [--pin TEXT]
```

- Who may run it: you, on your own computer.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the short name, such as office |
| `URL` | yes | the address of the server, such as http://127.0.0.1:7420 or https://orchard.example.internal:7420 |

| Option | Needed | What it is |
|---|---|---|
| `--pin TEXT` | no | for https: the fingerprint of the server's certificate (64 hex letters); the server is trusted only with exactly this certificate |

### `remote list`

List the servers that have a short name on this computer, and the server this store follows when it is a clone.

```
orchard remote list [--of PATH]
```

- Who may run it: you, on your own computer.
- Store: no store.

| Option | Needed | What it is |
|---|---|---|
| `--of PATH` | no | the folder of a clone: also show the server it follows |

### `remote remove`

Forget the short name of a server on this computer. Clones made from it keep working.

```
orchard remote remove NAME
```

- Who may run it: you, on your own computer.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the short name |

### `clone`

Make a thin copy of a store on a server: its records, and no file contents until they are needed.

```
orchard clone SERVER INTO [--id TEXT] [--pin TEXT]
```

- Who may run it: any registered key.
- Store: no store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SERVER` | yes | the short name of a remote, or the address of the server |
| `INTO` | yes | the new folder of the clone |

| Option | Needed | What it is |
|---|---|---|
| `--id TEXT` | no | the id of the store, when the server serves more than one |
| `--pin TEXT` | no | for an https address given directly: the fingerprint of the server's certificate |

### `server link`

Make a link to a store on a server: a small folder that holds the id of the store, the address and the pinned certificate, and no record and no content. For a key that makes no clone: a right to one folder, a share only, or an outside asker (a CI machine). Commands that ask or act work with --store on that folder; a command that needs the records of the store needs a clone.

```
orchard server link SERVER INTO [--id TEXT] [--pin TEXT]
```

- Who may run it: you, on your own computer.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `SERVER` | yes | the short name of a remote, or the address of the server |
| `INTO` | yes | the new folder of the link |

| Option | Needed | What it is |
|---|---|---|
| `--id TEXT` | no | the id of the store, when the server serves more than one |
| `--pin TEXT` | no | for an https address given directly: the fingerprint of the server's certificate |

### `link pull`

Through a link: bring the files your key may read at the head of a line into a folder of this computer, and remember what was brought. Files that are not for your key are not there and are not counted. A pull never overwrites your edits and never merges.

```
orchard link pull DIR [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `DIR` | yes | the folder the files are written into: new, empty, or one that was pulled before |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder holds, or main) |

### `link push`

Through a link: send the files of a pulled folder that differ from what was pulled, as one change on the head that was pulled. The server judges it as any change (your write rights, the rules of the line); when the line moved, the server puts the change onto the newer work or names the conflict. Nothing is merged on this computer.

```
orchard link push DIR --reason TEXT
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `DIR` | yes | the folder that "link pull" made |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why the change is made |

### `fetch`

Bring the records of this clone up to the server's: new changes, lines, keys and rules. File contents are fetched when they are needed.

```
orchard fetch
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `push`

Read the working folder and send its changes to the server as one change. (On a clone, "read" does the same: a change lands on the server or not at all.)

```
orchard push [--line TEXT] [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line the change goes to (default: the line the folder follows, or main) |
| `--reason TEXT` | no | why the change is made (default: a plain one that counts the files) |

### `fill`

Fetch file contents ahead of time, for work without a connection: everything of a line as it is now, or with its whole history.

```
orchard fill [--at TEXT] [--prefix TEXT] [--history]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--at TEXT` | no | a line name, a named version or a change id (default: every line) |
| `--prefix TEXT` | no | only this folder of the project |
| `--history` | no | also every older version and every reason, so that the past opens without a connection |

### `server key`

Name the machine key the server signs the hidden list with (then start the server with --server-key). Without it every cache and seed serves nothing.

```
orchard server key MACHINE --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MACHINE` | yes | the machine key of the server: its id (y_…) or its name in the key register |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `sync`

Bring this store and another one in line, file by file, both ways: edits on both sides are both kept (merged), or become a stored conflict. Every change goes through the door of the side it comes into.

```
orchard sync OTHER [--line TEXT] [--id TEXT] [--pin TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `OTHER` | yes | the other store: a store folder, or a server (http://127.0.0.1:PORT, or the name of a remote) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--id TEXT` | no | the id of the store, when the server serves more than one |
| `--pin TEXT` | no | for an https address given directly: the fingerprint of the server's certificate |

### `sync status`

See what this store and another one hold that the other lacks, line by line, before or after a sync. Nothing is changed.

```
orchard sync status OTHER [--line TEXT] [--id TEXT] [--pin TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `OTHER` | yes | the other store: a store folder, or a server (http://127.0.0.1:PORT, or the name of a remote) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--id TEXT` | no | the id of the store, when the server serves more than one |
| `--pin TEXT` | no | for an https address given directly: the fingerprint of the server's certificate |

## The To-do board and approvals

### `todo list`

Show your To-do board: Backlog, To Do, In Progress, In Review, Done, and the notices; what you asked for shows how long it has waited, and on whom.

```
orchard todo list [--column backlog|todo|progress|review|done] [--notices]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--column backlog|todo|progress|review|done` | no | show one column only |
| `--notices` | no | show the notices to know only |

### `todo show`

Show one entry of your board in full: what it is about, who to ask, and where it stands.

```
orchard todo show ID
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ID` | yes | the id of the card or notice (r_…), as "orchard todo list" prints it |

### `todo seen`

Mark a notice that is only "to know" as read, so it leaves your board. A thing you must still do stays until you did it.

```
orchard todo seen NOTICE
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NOTICE` | yes | the id of the notice (r_…), as "orchard todo list" prints it |

### `todo count`

Switch the one short line that every command prints when something waits for you on or off, for yourself; with no word, show the count.

```
orchard todo count [SWITCH]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[SWITCH]` | no | on or off (leave it out to see the count and whether the line is on) |

### `approval list`

See the approvals that wait for your decision, so nothing waits unseen.

```
orchard approval list
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `approval show`

See one approval: what exactly is to be approved (its id and exact version), who may decide, and what was decided.

```
orchard approval show APPROVAL
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `APPROVAL` | yes | the id of the approval (r_…) |

### `approval ask`

Ask for an approval of a thing by its id: named persons, or the holders of a named right, may then say yes or no. Nobody decides their own.

```
orchard approval ask WHAT SUBJECT [--decider TEXT]… [--holders TEXT] [--version TEXT] --reason TEXT
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `WHAT` | yes | what the approval is for, in one short word (such as budget or release) |
| `SUBJECT` | yes | the id of the thing it is about (a change, a content, a record) |

| Option | Needed | What it is |
|---|---|---|
| `--decider TEXT` | no | the person word of someone who may decide (give it once for each) (may be given more than once) |
| `--holders TEXT` | no | a right: every person who holds it may decide as well |
| `--version TEXT` | no | the id of the exact version of the thing, when it has versions |
| `--reason TEXT` | yes | why, in a sentence |

### `approval decide`

Say yes or no to an approval, with your reason. Only a person who may decide can; a no needs a reason; an AI actor's key never can.

```
orchard approval decide APPROVAL ANSWER [--reason TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `APPROVAL` | yes | the id of the approval (r_…) |
| `ANSWER` | yes | yes or no |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

## Lines and named versions

### `line list`

List the lines of work of the store (Git calls them branches), with the change each points to.

```
orchard line list [--all]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the lines that were removed |

### `line make`

Start a new line of work at a version, so you can work without touching the main line.

```
orchard line make NAME [--from TEXT] --reason TEXT
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the new line, such as side/ann/fix-login |

| Option | Needed | What it is |
|---|---|---|
| `--from TEXT` | no | the version it starts at: a line name, a named version or a change id (default: the line the folder follows, or main) |
| `--reason TEXT` | yes | why, in a sentence |

### `line remove`

Remove a line of work you no longer need. Its history is never erased; "line restore" brings it back.

```
orchard line remove NAME --reason TEXT
```

- Who may run it: the person who made the line, or the owner (a guarded line: only the owner).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the line |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `line restore`

Bring a removed line of work back, at the change it pointed to, with its history.

```
orchard line restore NAME --reason TEXT
```

- Who may run it: the person who made the line, or the owner (a guarded line: only the owner).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the removed line |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `line moves`

Show where a line of work pointed in the past, with who moved it, when and why.

```
orchard line moves NAME
```

- Who may run it: anyone.
- Store: reads the store.

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the line |

### `named add`

Give a landed change a name, such as v1.2, so a release can be found again. Git sees it as a tag. Once set, only the owner moves or removes it.

```
orchard named add NAME [CHANGE] --reason TEXT
```

- Who may run it: the owner; in a code store also a person who holds the right code.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name, such as v1.2 (Git's rules for a tag name) |
| `[CHANGE]` | no | the change it points to: a change id, a line or a named version (default: main) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `named list`

List the named versions of the store and the change each points to.

```
orchard named list [--name TEXT]
```

- Who may run it: anyone.
- Store: reads the store.

| Option | Needed | What it is |
|---|---|---|
| `--name TEXT` | no | show the whole history of this one name: added, moved, removed |

### `named move`

Point a named version at another change. Only the owner can; a name never moves by itself.

```
orchard named move NAME CHANGE --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name, such as v1.2 |
| `CHANGE` | yes | the change it points to from now on: a change id, a line or a named version |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `named remove`

Remove a named version. Only the owner can; the change it pointed to stays.

```
orchard named remove NAME --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name, such as v1.2 |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `pick`

Take one change from one line of work onto another line, through the one door. On a guarded line it waits for its approval like any other.

```
orchard pick CHANGE --line TEXT [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change to take (a change id) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | yes | the line the change is taken onto |
| `--reason TEXT` | no | why, in a sentence |

### `about`

Print the version of the Orchard program, the version of Node and the stored formats it writes, so a problem report says which program ran.

```
orchard about
```

- Who may run it: anyone.
- Store: no store.

## Builders, teams and who reports to whom

### `builder add`

Add a builder: tie the keys of a person to a function, a team and a manager; their name goes into the person card. Nobody is given a level.

```
orchard builder add KEY-ID [--function TEXT] [--team TEXT] [--manager TEXT] [--name TEXT] [--email TEXT] [--handle TEXT] --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY-ID` | yes | the key id (y_…) of a registered key of the person, as "orchard key list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--function TEXT` | no | the function of the builder, a short word such as video-editor (function, role and persona are one thing) |
| `--team TEXT` | no | a team word, as "orchard team list" shows it |
| `--manager TEXT` | no | the person word of the manager (the one they report to) |
| `--name TEXT` | no | the name of the person, kept only in the person card (never in a signed record) |
| `--email TEXT` | no | the e-mail address, kept only in the person card |
| `--handle TEXT` | no | a handle in chat or on a code host, kept only in the person card |
| `--reason TEXT` | yes | why, in a sentence |

### `builder list`

See the builders, each with function, teams, manager and the word worked out for them (Junior, Lead, Manager, Director).

```
orchard builder list [--all]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the builders who are switched off |

### `builder show`

See one builder: function, teams, manager, who reports to them, and what the worked-out word lets them decide.

```
orchard builder show PERSON
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |

### `builder off`

Switch a builder off when they leave: every key tied to them is refused from now on.

```
orchard builder off PERSON --reason TEXT [--also TEXT]…
```

- Who may run it: the owner, an admin or a holder of the right hr; for a builder who is an admin or the auditor: the owner, or two admins together (--also).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key (may be given more than once) |

### `builder on`

Switch a builder on again who was switched off by mistake. Nothing is erased: the switch-off stays in the records.

```
orchard builder on PERSON --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `team add`

Make a team, so that what a team holds can be read by its members.

```
orchard team add TEAM --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TEAM` | yes | the team word, such as video |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `team list`

See the teams and their members.

```
orchard team list
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `team member`

Put a builder into a team (that only files a proposal one step up must approve) or take them out (that applies at once).

```
orchard team member PERSON TEAM WAY --reason TEXT
```

- Who may run it: the manager of the builder (the person they report to).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |
| `TEAM` | yes | the team word |
| `WAY` | yes | in or out |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `tree show`

See who reports to whom, from the owner at the top down.

```
orchard tree show
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `tree propose`

Propose a change of a builder's manager, team or function. A second person one step up must approve; nobody approves their own.

```
orchard tree propose PERSON [--manager TEXT] [--team TEXT] [--function TEXT] --reason TEXT
```

- Who may run it: the manager of the builder; for a move, the new manager.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |

| Option | Needed | What it is |
|---|---|---|
| `--manager TEXT` | no | the person word of the new manager (you, when you propose a move to you) |
| `--team TEXT` | no | a team word, as "orchard team list" shows it |
| `--function TEXT` | no | the function of the builder, a short word such as video-editor (function, role and persona are one thing) |
| `--reason TEXT` | yes | why, in a sentence |

### `tree gaps`

List builders whose manager is missing or switched off. Such a gap gives nobody extra reading.

```
orchard tree gaps
```

- Who may run it: the owner, or the builder the owner named as the top.
- Store: writes the store.
- Signs with your key (--key).

### `tree top`

Name the builder at the top of the tree, who approves for the owner; your own person word sets it back to the owner.

```
orchard tree top PERSON
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |

### `hr fact`

Bring in a signed fact from the HR system. It may narrow or switch off at once; anything that would widen reading opens a review.

```
orchard hr fact PERSON FACT [--team TEXT] [--manager TEXT] [--function TEXT] --reason TEXT
```

- Who may run it: a person with the right hr, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder |
| `FACT` | yes | one of: joined, moved, left, team-in, team-out, manager, function |

| Option | Needed | What it is |
|---|---|---|
| `--team TEXT` | no | a team word, as "orchard team list" shows it |
| `--manager TEXT` | no | the person word of the manager (the one they report to) |
| `--function TEXT` | no | the function of the builder, a short word such as video-editor (function, role and persona are one thing) |
| `--reason TEXT` | yes | why, in a sentence |

### `hr view`

Show who joined, moved and left, the HR facts and what each did, and the changes that wait. Facts only, no content.

```
orchard hr view [--person TEXT]
```

- Who may run it: a holder of the right hr, the owner, or a manager for their own line.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | only this builder (a person word) |

### `person report`

See where things about one person are: places and counts, never content. About yourself at any time; about someone else only HR or the owner, with a reason.

```
orchard person report [PERSON] [--reason TEXT] [--request]
```

- Who may run it: a person about themselves; a holder of the right hr or the owner about someone else.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[PERSON]` | no | the person word of the builder (leave it out for yourself) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |
| `--request` | no | for a builder who is switched off (who can read nothing any more): sign a request for the report about yourself; a holder of the right hr or the owner runs it and hands it to you |

### `person forget`

Ask for a builder who left to be forgotten: their person card and private material are hidden. A second person must decide. Signed records never change.

```
orchard person forget PERSON --reason TEXT
```

- Who may run it: the person themselves, a holder of the right hr, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder, who is switched off |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `person forget-list`

See the requests to forget a builder: asked, approved, carried out.

```
orchard person forget-list [--all]
```

- Who may run it: the owner, an admin, the auditor, a holder of the right hr; a person the request about themselves.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the requests that were refused or carried out |

### `person forget-early`

Order that an approved forgetting is carried out before the grace period of the leaver's workspace has ended.

```
orchard person forget-early REQUEST --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `REQUEST` | yes | the id of the request (r_…), as "orchard person forget-list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `person forget-now`

Carry out an approved forgetting: hide the person card, the drafts, the AI memory and the personal notes of the builder. From then on every command shows the key id and "name removed".

```
orchard person forget-now REQUEST [--yes]
```

- Who may run it: an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `REQUEST` | yes | the id of the approved request (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--yes` | no | do it; without this the command only shows what it would do |

## Who may read and write

### `access show`

See who may read and write which store and folder.

```
orchard access show [--person TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | only the rights that count for this builder (the owner, an admin or the auditor; you see your own anyway) |

### `access set`

Give or take the right to read or write the store or a folder. Until the first right is set, every live registered key reads the store; from the first right on only the rights decide, so give yourself one too.

```
orchard access set MODE [--person TEXT] [--team TEXT] [--everyone] [--path TEXT] [--also TEXT]… --reason TEXT
```

- Who may run it: the owner, or two different admins (--also).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MODE` | yes | read, write (includes reading) or none (takes the right away) |

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | the right is for this builder (a person word) |
| `--team TEXT` | no | a team word, as "orchard team list" shows it |
| `--everyone` | no | the right is for every builder of the store who is switched on |
| `--path TEXT` | no | the folder or file the right covers, with everything below it (default: the whole store) |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key (may be given more than once) |
| `--reason TEXT` | yes | why, in a sentence |

### `access check`

Ask whether one builder may read or write one thing, and for which reason: own, team, right, share, item or label.

```
orchard access check [PERSON] [--path TEXT]
```

- Who may run it: you for yourself; the owner, an admin or the auditor for anyone.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[PERSON]` | no | the person word of the builder (default: you) |

| Option | Needed | What it is |
|---|---|---|
| `--path TEXT` | no | the folder or file to ask about (default: the store as a whole); end it with / for a folder |

### `access history`

See who changed an access right, when and why. The access log shows who read; this shows who changed the rules of reading.

```
orchard access history [--limit NUMBER]
```

- Who may run it: the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--limit NUMBER` | no | show at most this many rows |

### `access log`

See who read what: builder, AI actor, point, share and time; a refusal is a row too. A read that is not logged does not happen.

```
orchard access log [--person TEXT] [--after NUMBER] [--limit NUMBER]
```

- Who may run it: the auditor and the owner (every row); a builder (their own rows).
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | only the rows of this builder |
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

### `restricted add`

Mark an item, a folder or a file "restricted": it is then read only by those it was shared with by name, at every height, also at the top.

```
orchard restricted add WHAT THING --reason TEXT
```

- Who may run it: a builder (for what they can read) or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `WHAT` | yes | item, folder or file |
| `THING` | yes | the item id (r_…), or the path of the folder or the file |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `restricted remove`

Take the "restricted" mark off again.

```
orchard restricted remove MARK --reason TEXT
```

- Who may run it: the one who set the mark, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MARK` | yes | the id of the mark (r_…), as "orchard restricted list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `restricted list`

See what you marked "restricted" (the owner, an admin or the auditor: every mark).

```
orchard restricted list [--all]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every mark of the store, not only yours (the owner, an admin or the auditor) |

### `readers list`

See who can read an item, a folder or a file, with one reason for each reader; or, with --person, who reads the work of a builder and how. No content.

```
orchard readers list [POINT] [--person TEXT]
```

- Who may run it: a builder who can read it (the owner, an admin or the auditor: anything); for --person: that builder, their managers, the owner, an admin, the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[POINT]` | no | an item (r_…), a folder (docs/, with the "/") or a file (docs/plan.md) |

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | the person word of a builder: who reads their work, and how |

### `readers review`

The regular reviews open for you; with an id, keep the place (until a date) or remove it, or one reader of it, with a reason. A remove narrows at once.

```
orchard readers review [REVIEW] [--remove] [--reader TEXT] [--way TEXT] [--ref TEXT] [--until TEXT] [--reason TEXT] [--all]
```

- Who may run it: the reviewer of the place: the manager, the owner, or the person the owner named.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[REVIEW]` | no | the id of the review (r_…), as the list shows it; without it, the list |

| Option | Needed | What it is |
|---|---|---|
| `--remove` | no | answer "remove" (with a reason): the reader or the place loses what it had, at once |
| `--reader TEXT` | no | for a review of who reads a builder's work: the person word of the reader to remove |
| `--way TEXT` | no | the way that reader reads, as "orchard readers list --person" shows it: team, item, share, right, hr |
| `--ref TEXT` | no | what the way names: the team word, or the id of the item, the share or the right (r_…); nothing for hr |
| `--until TEXT` | no | the "kept until" date of a keep, such as 2027-05-31 (default: one cycle) |
| `--reason TEXT` | no | why, in a sentence |
| `--all` | no | every open review (for the owner, an admin, the auditor) |

### `readers notice`

The plain notice for staff: every way in which your work can be read, and by whom.

```
orchard readers notice
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

## Goals and items

### `goal set`

Set a goal at the top: the owner for the whole company, or a Director for their part. Every item below keeps a link up to it.

```
orchard goal set WORDS…
```

- Who may run it: the owner, or a Director for their part.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

### `goal close`

Close a goal you set, as met or as dropped, with your reason. A dropped goal ends its open items after you said yes to the list.

```
orchard goal close GOAL [--met] [--dropped] --reason TEXT [--yes]
```

- Who may run it: the builder who set the goal (when they left, their manager; a goal of the owner: only the owner).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `GOAL` | yes | the id of the goal (r_…), as "orchard item list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--met` | no | the goal was met: nothing ends; each giver below is told |
| `--dropped` | no | the goal is dropped: its open items end too, after your yes to the list |
| `--reason TEXT` | yes | why, in a sentence |
| `--yes` | no | do it; without this the command only shows what it would do |

### `goal replace`

Set a new goal in place of an old one. The words of a goal are never changed; the old one stays readable, with a link.

```
orchard goal replace GOAL WORDS… --reason TEXT
```

- Who may run it: the builder who set the goal (when they left, their manager; a goal of the owner: only the owner).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `GOAL` | yes | the id of the goal (r_…), as "orchard item list" shows it |
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `item add`

Add an item of your own to your board: what is wanted and why.

```
orchard item add WORDS… [--above TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--above TEXT` | no | the item (r_…) this one comes from: one given to you, one of your own, or your goal |

### `item give`

Give an item to a builder who reports to you directly; it lands in their Backlog. Its first line (the title) is seen by everyone in the chain.

```
orchard item give TO WORDS… [--above TEXT] [--again TEXT]
```

- Who may run it: a builder, to a builder who reports to them directly.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TO` | yes | the person word of the builder who receives it |
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--above TEXT` | no | the item (r_…) this one comes from: one given to you, one of your own, or your goal |
| `--again TEXT` | no | an item (r_…) that was handed back to you: this gives it again, with a link to the old one |

### `item ask`

Ask a builder of your own team to take an item. It does nothing until they say yes. Its first line is seen by everyone in the chain.

```
orchard item ask TO WORDS… [--above TEXT]
```

- Who may run it: a builder, to a builder of the same team.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TO` | yes | the person word of the builder who receives it |
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--above TEXT` | no | the item (r_…) this one comes from: one given to you, one of your own, or your goal |

### `item agree`

Say yes or no to an item a team-mate asked you to take, or to a correction of an item you work on.

```
orchard item agree ITEM ANSWER
```

- Who may run it: the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |
| `ANSWER` | yes | yes or no |

### `item plan`

Move an item from Backlog to To Do: you plan to do it next.

```
orchard item plan ITEM
```

- Who may run it: the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

### `item start`

Take an item into work: it moves to In Progress on your board.

```
orchard item start ITEM
```

- Who may run it: the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

### `item hand`

Hand the result of an item back to its giver. It is In Review with the giver; only what you name here is opened to them.

```
orchard item hand ITEM [--content TEXT]… [--change TEXT] [--result-file TEXT]…
```

- Who may run it: the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--content TEXT` | no | a content id (f_…) you hand in as the result (give it once for each) (may be given more than once) |
| `--change TEXT` | no | the change (c_…) the files of the result are in |
| `--result-file TEXT` | no | the path of a file of that change you hand in as the result (give it once for each) (may be given more than once) |

### `item accept`

Accept the result of an item you gave. Only then is it Done.

```
orchard item accept ITEM
```

- Who may run it: the giver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

### `item return`

Send an item back to its receiver and name the changes you ask for.

```
orchard item return ITEM CHANGES…
```

- Who may run it: the giver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |
| `CHANGES…` | yes | the changes you ask for (put them in quotes) (one or more) |

### `item end`

As the giver, end an item before it is Done, with your reason. Nothing is erased; the open items below it end too, after you said yes to the list.

```
orchard item end ITEM --reason TEXT [--yes]
```

- Who may run it: the giver of the item (or who took over a leaver's items).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |
| `--yes` | no | do it; without this the command only shows what it would do |

### `item decline`

Hand an item back to the person who gave it, with your reason, instead of a flat no. The giver then decides what happens.

```
orchard item decline ITEM --reason TEXT
```

- Who may run it: the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `item correct`

As the giver, correct the words of an item. The old words stay readable; once work has started, the receiver must say yes first.

```
orchard item correct ITEM WORDS… --reason TEXT
```

- Who may run it: the giver of the item (or who took over a leaver's items).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |
| `WORDS…` | yes | what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `item list`

See the items you gave and the items given to you, with their state; with --all also the ones taken back, handed back or closed.

```
orchard item list [--all]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the items that were ended, handed back, refused or closed |

### `item show`

See one item: what is wanted, who gave it, for whom, and the result that came back.

```
orchard item show ITEM [CONTENT]
```

- Who may run it: the giver or the receiver of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |
| `[CONTENT]` | no | a content id (f_…) of the result to read |

### `item chain`

See the items above and below one item, up to the goal: title and state only, never their content.

```
orchard item chain ITEM
```

- Who may run it: a builder in the chain of the item.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ITEM` | yes | the id of the item (r_…), as "orchard item list" shows it |

## Named shares

### `share give`

Give named points (a folder, a file, an item) to one builder, with an end date. Never more than you reach yourself; with nobody reporting to you, only your own work.

```
orchard share give TO POINT… --until TEXT [--pass] [--line TEXT] --reason TEXT
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TO` | yes | the person word of the builder who gets it, such as p-7f3a9c21e0 |
| `POINT…` | yes | what is shared: a file (docs/plan.md), a folder (docs or docs/: a folder is shared with everything under it), or an item (r_…). A path that is no file or folder is refused (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--until TEXT` | yes | the end date, such as 2026-12-31 (the share works to the end of that day, UTC) |
| `--pass` | no | the receiver may pass it on (each step can only narrow it) |
| `--line TEXT` | no | the one line to look the paths up in (default: every line you may see; a share opens its points in every line) |
| `--reason TEXT` | yes | why, in a sentence |

### `share list`

See the shares you gave (or hold after confirming them): to whom, what, until when, and their state.

```
orchard share list [--all]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the shares that ended |

### `share inbox`

See everything that was shared with you by name, and nothing else.

```
orchard share inbox [--all]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the shares that ended |

### `share pass`

Pass a share on to another builder, when its giver marked it "may pass on". Each step only narrows: fewer points, an end no later.

```
orchard share pass SHARE TO [POINT…] [--until TEXT] [--pass] --reason TEXT
```

- Who may run it: the builder the share was given to.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SHARE` | yes | the id of the share (r_…), as "orchard share inbox" shows it |
| `TO` | yes | the person word of the builder who gets it |
| `[POINT…]` | no | what is shared: a file (docs/plan.md), a folder (docs or docs/: a folder is shared with everything under it), or an item (r_…). A path that is no file or folder is refused (default: all the points of the share) (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--until TEXT` | no | the end date (default: the end of the share you pass on; never later) |
| `--pass` | no | the receiver may pass it on (each step can only narrow it) |
| `--reason TEXT` | yes | why, in a sentence |

### `share end`

End a share. Everything passed on from it ends too. (The same withdraws a request you made, or says no to one you got.)

```
orchard share end SHARE --reason TEXT
```

- Who may run it: the giver, the one who confirmed it, the one who must confirm it, or someone above the giver.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SHARE` | yes | the id of the share (r_…), or of a request |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `share confirm`

Confirm a share that waits, after its giver moved or left (yes: you hold it from now on; no: it ends). Unconfirmed, it ends after the grace period.

```
orchard share confirm SHARE ANSWER [--reason TEXT]
```

- Who may run it: the one it waits on: one step up from its giver (in the end the owner); never an AI actor.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SHARE` | yes | the id of the share (r_…), as the To-do board shows it |
| `ANSWER` | yes | yes or no |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `share ask`

Ask for a point to be shared with you. It goes to the one who could share it (the giver of a share you hold, else the first one up your line who reaches it) and does nothing until they give it.

```
orchard share ask POINT --reason TEXT
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `POINT` | yes | a file (docs/plan.md), a folder (docs/) or an item (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

## Caches near CI and seeds for new machines

### `cache add`

Register a cache near CI, with its own machine key. It serves code only to keys it checks the same way as the server.

```
orchard cache add MACHINE --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `MACHINE` | yes | the machine key of the cache: its id (y_…) or its name in the key register. It has a person word of its own, which no other key and no builder has. The owner registers it first: orchard key add --public HEX --kind machine --person cache-ci1 (only the owner registers a machine with a new person word) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `cache list`

See the registered caches, how fresh the hidden list of each is, and the hidden contents that copies still hold. A cache with an old hidden list serves nothing.

```
orchard cache list [--all]
```

- Who may run it: the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the parts that were taken out |

### `cache remove`

Take a cache out of the register, so that it is served nothing more and serves nothing.

```
orchard cache remove PART --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PART` | yes | the id of the cache (r_…), as "orchard cache list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `cache serve`

Run a cache near CI until stopped: a copy of a store on a server that answers clones and reads through to the server. Made in FOLDER the first time.

```
orchard cache serve SERVER FOLDER [--pin TEXT] [--port NUMBER] [--host TEXT] [--cert PATH] [--cert-key PATH] [--interval NUMBER] [--seconds NUMBER]
```

- Who may run it: the key of a registered cache.
- Store: no store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SERVER` | yes | the address of the server, such as http://127.0.0.1:7420 |
| `FOLDER` | yes | the folder of the cache (a new or empty folder the first time) |

| Option | Needed | What it is |
|---|---|---|
| `--pin TEXT` | no | for an https address: the fingerprint of the server's certificate (64 hex letters) |
| `--port NUMBER` | no | the port (default: one the system picks) |
| `--host TEXT` | no | the address to listen on (default: 127.0.0.1). Any other address needs --cert and --cert-key: the connection is then encrypted |
| `--cert PATH` | no | the certificate of the cache, a PEM file (made with "orchard server cert") |
| `--cert-key PATH` | no | the private key of that certificate, a PEM file |
| `--interval NUMBER` | no | fetch the records and the hidden list every this many minutes (default: 2) |
| `--seconds NUMBER` | no | stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends) |

### `seed make`

Make a signed starter for new machines: the records a reader gets and the live contents of one line. Code only, unless the owner names another store.

```
orchard seed make FOLDER --seed-key TEXT [--line TEXT] [--of-store TEXT] [--from TEXT] [--pin TEXT] --reason TEXT
```

- Who may run it: the owner or an admin (a store that is not of class code: the owner).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | the new folder of the seed |

| Option | Needed | What it is |
|---|---|---|
| `--seed-key TEXT` | yes | the key file of the seed: a registered machine key with a person word of its own, and a read right on the whole store. The owner registers it first: orchard key add --public HEX --kind machine --person seed-1 (only the owner registers a machine with a new person word); then orchard access set read --person seed-1 |
| `--line TEXT` | no | the line (default: main) |
| `--of-store TEXT` | no | the id of this store (r_…), to make a seed of a store that is not of class code (the owner only) |
| `--from TEXT` | no | the address of the server (default: the server this clone follows) |
| `--pin TEXT` | no | for an https address: the fingerprint of the server's certificate (64 hex letters) |
| `--reason TEXT` | yes | why, in a sentence |

### `seed list`

See the registered seeds, what each holds, and the hidden contents that seeds still hold.

```
orchard seed list [--all]
```

- Who may run it: the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the parts that were taken out |

### `seed use`

Start a new machine from a seed, so that the first day needs no long download. The server first confirms that your key may read the store and that the seed is still registered.

```
orchard seed use SEED INTO [--from TEXT] [--pin TEXT]
```

- Who may run it: any registered key.
- Store: no store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SEED` | yes | the folder of the seed |
| `INTO` | yes | the new folder of your clone |

| Option | Needed | What it is |
|---|---|---|
| `--from TEXT` | no | the address of the server (default: the server the seed names) |
| `--pin TEXT` | no | for an https address: the fingerprint of the server's certificate (64 hex letters) |

### `seed remove`

Take a seed out of the register, so that it serves nothing more. An old seed may hold content that was hidden later.

```
orchard seed remove PART --reason TEXT
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PART` | yes | the id of the seed (r_…), as "orchard seed list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

## The design asset store

### `asset list`

See the design assets of this store with their state: working, approved or archived. Members of the team see the newest version; other teams see approved versions only.

```
orchard asset list [--all] [--line TEXT] [--path TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also the assets past their end date |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--path TEXT` | no | only this asset |

### `asset add`

Put one design file of the working folder into the asset store through the one door. The history holds its hash, so the big file is stored once; the new version starts as "working".

```
orchard asset add PATH [--line TEXT] [--reason TEXT] [--team TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the file in the working folder, as its path in the store (brand/logo.psd) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--reason TEXT` | no | why, in a sentence |
| `--team TEXT` | no | the team that holds the asset; needed for the first state of a new asset |

### `asset open`

Open one version of a design file: its bytes are written into a file you name, and only now fetched. Other teams open approved versions only.

```
orchard asset open PATH --out PATH [--version TEXT] [--line TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the design file in the store, such as brand/logo.psd |

| Option | Needed | What it is |
|---|---|---|
| `--out PATH` | yes | the new file the bytes are written into (it must not exist) |
| `--version TEXT` | no | the version: the content id (f_…) as "orchard asset list" prints it (default: the one at the head of the line) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

### `asset state`

Set the state of one version of an asset: working, approved or archived. Approving and archiving are for a Lead or above of the team that holds the asset.

```
orchard asset state PATH STATE [--version TEXT] [--line TEXT] --reason TEXT [--team TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the design file in the store, such as brand/logo.psd |
| `STATE` | yes | working, approved or archived |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | the version: the content id (f_…) as "orchard asset list" prints it (default: the one at the head of the line) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--reason TEXT` | yes | why, in a sentence |
| `--team TEXT` | no | the team that holds the asset; needed for the first state of a new asset |

### `asset lock`

Take the edit lock of a design file, so two people do not overwrite each other: while it stands, a change to the file by anyone else is refused at the door. It ends by itself after its time.

```
orchard asset lock PATH [--minutes NUMBER] --reason TEXT
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the design file in the store, such as brand/logo.psd |

| Option | Needed | What it is |
|---|---|---|
| `--minutes NUMBER` | no | how long the lock stands (default and most: the rule book, assets.lock_minutes) |
| `--reason TEXT` | yes | why, in a sentence |

### `asset unlock`

Release an edit lock before its time: your own, or, logged with an alert, one held by a builder of your line (a Lead or above), or any as an admin.

```
orchard asset unlock PATH --reason TEXT
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the design file in the store, such as brand/logo.psd |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `asset locks`

See who holds which edit lock and until when. A lock ends by itself after its time.

```
orchard asset locks
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `asset end`

Set the end date of an asset (the end of a licence or a campaign). Past that date it counts as archived and drops out of the normal list; nothing is deleted.

```
orchard asset end PATH --until TEXT --reason TEXT
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the design file in the store, such as brand/logo.psd |

| Option | Needed | What it is |
|---|---|---|
| `--until TEXT` | yes | the end date, such as 2026-12-31 (to the end of that day, UTC); "none" takes the end date off |
| `--reason TEXT` | yes | why, in a sentence |

## The knowledge graph

### `graph measure`

Measure the graph against gold projects: small projects written by hand with every link that must and must not be found, and, if the gold file holds them, questions with the places a search must bring back. Shows precision and recall per rule, what was not resolved, and for the questions how many found all their places, the recall and each question that missed. The thresholds may only go up.

```
orchard graph measure GOLD [--thresholds PATH] [--temp PATH]
```

- Who may run it: anyone.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `GOLD` | yes | a gold project (a folder with gold.json), or a folder of gold projects |

| Option | Needed | What it is |
|---|---|---|
| `--thresholds PATH` | no | the thresholds file (default: thresholds.json beside the gold projects) |
| `--temp PATH` | no | a new or empty folder for the scratch stores; it is kept (default: a folder of the system temp folder, removed afterwards) |

### `graph build`

Bring the knowledge graph of a line up to its newest change, and with it the index of words that lets a search look inside the text of the files (a line that has none gets it here). Only the files that changed are read; a graph built with an older format of the reader is built again from the files, and the answer says so. One build brings up the words of at most 50000 files; past that it says "stopped" and the next build goes on. The graph is worked-out data: it is never a record.

```
orchard graph build [--line TEXT] [--helpers NUMBER]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--helpers NUMBER` | no | how many helpers read files on the other cores of this computer for this build: 0 to 32, 0 for none (default: worked out from the cores and the free memory of this computer) |

### `graph status`

See whether the graph of a line is up to date with the newest change, and why not when it is behind. It shows the two parts apart: the files of the line (Part 1) and the graph with the word index (Part 2), which stays on this computer and can be built again from the files at any time. Nothing is changed.

```
orchard graph status [--line TEXT] [--detail]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--detail` | no | also show the rows and bytes of each map |

### `graph rebuild`

Empty the whole graph and build the graph of a line again from the truth. It gives the same nodes and the same links as before.

```
orchard graph rebuild [--line TEXT] [--helpers NUMBER]
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--helpers NUMBER` | no | how many helpers read files on the other cores of this computer for this build: 0 to 32, 0 for none (default: worked out from the cores and the free memory of this computer) |

### `node match`

Tell Orchard that two pieces are the same one, renamed or moved, when it did not see that. The piece keeps its id and its versions. A person's correction wins.

```
orchard node match A B [--reason TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `A` | yes | where the piece was: PATH::NAME (the place it was first seen at, or the place it stood at before it was renamed or moved) |
| `B` | yes | where the piece is now: PATH::NAME |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `node unmatch`

Tell Orchard that two pieces are NOT the same one, when it joined them wrongly. The second piece becomes a node of its own.

```
orchard node unmatch A B [--reason TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `A` | yes | where the piece was: PATH::NAME (the place it was first seen at, or the place it stood at before it was renamed or moved) |
| `B` | yes | where the piece is now: PATH::NAME |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `node corrections`

List the corrections of the graph that are in force: which pieces a person said are the same one, and which are not.

```
orchard node corrections [--path TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--path TEXT` | no | only the corrections that name this file |

### `search`

Search the graph of a line: a piece by its name, by a word inside its name (a heading, a function, a file), by its place, or by tags inside a folder; and a file by the words of its running text (notes, Markdown, code, plain text, also the words inside a quoted string of code) or by the words Orchard read out of it (the slides, pages and sheets of .pptx, .docx and .xlsx files; the text fields of pictures, films, sound and subtitle files: PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). For the text every word you give must stand somewhere in the same file, in any order and on any line; when a question of several words finds only a few such files you may read, files that hold some of the words come too, ranked under them (with --loose any of the words may match, a rare word weighs more, and each row says which words it holds); words that stand closer together rank higher, and the line shown is the first one where they stand side by side in your order, else the place where they stand nearest. The answer names the file, the line, the heading or function the line belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files other than the kinds whose text fields are read above (nothing is seen or heard: only the text the format carries). What you may not read is never ranked, counted or hinted at; --under and --not-under only narrow that.

```
orchard search [WORDS…] [--line TEXT] [--lens TEXT] [--limit NUMBER] [--tag TEXT]… [--under TEXT] [--not-under TEXT]… [--loose]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[WORDS…]` | no | a name, a place (PATH::NAME) or a few words; leave it out to list a folder by tags (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |
| `--limit NUMBER` | no | show at most this many rows |
| `--tag TEXT` | no | only pieces with this tag, such as kind:function, layer:api, language:python, framework:express, folder:server or a topic word; give it once for each tag (may be given more than once) |
| `--under TEXT` | no | only what stands under this folder (such as src or docs/guides) |
| `--not-under TEXT` | no | leave out what stands under this folder (such as a copy of the project); give it once for each folder (may be given more than once) |
| `--loose` | no | let ANY of the words match, in a name or in the text: a rare word weighs more than a common one, and what holds more of the words, and rarer ones, stands higher; each row says which of your words it holds. How rare a word is, is counted only over what you may read |

### `explain`

See what one piece is and how it hangs together with the rest: its contract, what it uses and what uses it.

```
orchard explain PIECE [--line TEXT] [--lens TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |

### `trace`

Follow the links from a piece, across layers: outward (what it uses, down to the table) or inward (what uses it, up to the screen).

```
orchard trace PIECE [--line TEXT] [--lens TEXT] [--limit NUMBER] [--inward] [--link TEXT]… [--depth NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |
| `--limit NUMBER` | no | show at most this many rows |
| `--inward` | no | walk to what uses the piece instead of what it uses |
| `--link TEXT` | no | only this kind of link (calls, imports, requests, handles, queries, …); give it once for each kind (may be given more than once) |
| `--depth NUMBER` | no | how many links deep (default 4) |

### `node history`

See the versions of one piece: each change that gave it another body, when, and by whom. A move or a rename makes no version.

```
orchard node history PIECE [--line TEXT] [--lens TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |

### `context`

Get the best allowed material around one or more pieces inside a token budget, for an AI agent: the code of the asked pieces first (at most 35% of the budget), then the contracts of the pieces around them, then more bodies while the budget lasts. It says what was left out.

```
orchard context PIECE… [--line TEXT] [--lens TEXT] [--budget NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE…` | yes | a piece: its id (n_…), its place (PATH::NAME) or its name; give one to eight (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |
| `--budget NUMBER` | no | the budget in tokens; a token is counted as 4 bytes (default 2000) |

### `feature`

See everything that belongs to one feature, across files and layers: the screen, the call, the route, the handler, the table.

```
orchard feature PIECE [--line TEXT] [--lens TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |

### `affected`

Ask what is affected if this piece changes its contract, before you change it, with how sure the graph is. With --under or --not-under only the affected pieces of those folders are shown; the links are still followed through every folder you may read.

```
orchard affected PIECE [--line TEXT] [--lens TEXT] [--limit NUMBER] [--depth NUMBER] [--under TEXT] [--not-under TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |
| `--limit NUMBER` | no | show at most this many rows |
| `--depth NUMBER` | no | how many links deep (default 3) |
| `--under TEXT` | no | only what stands under this folder (such as src or docs/guides) |
| `--not-under TEXT` | no | leave out what stands under this folder (such as a copy of the project); give it once for each folder (may be given more than once) |

### `impact`

See what one change affects. Who uses a piece is alerted when its contract changed (or it was removed or renamed), not when only its inside changed.

```
orchard impact CHANGE [--line TEXT] [--lens TEXT] [--limit NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change id (c_…) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--lens TEXT` | no | show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read |
| `--limit NUMBER` | no | show at most this many rows |

### `local on`

Switch on the plain search over the code files this computer holds. For its own person only; the switch is kept in your key folder and never travels.

```
orchard local on
```

- Who may run it: you, on your own computer.
- Store: no store.

### `local off`

Switch the local search of this computer off.

```
orchard local off
```

- Who may run it: you, on your own computer.
- Store: no store.

### `local search`

Search the code files of your own working folder on this computer. Never notes, never internal content, never for an AI actor. It is partial: it knows only the files this computer holds.

```
orchard local search WORDS… [--limit NUMBER]
```

- Who may run it: a person, with their own key; once the store has a right or a restricted mark: a registered key, for the files it may read.
- Store: reads the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `WORDS…` | yes | the text to look for (letter case is not counted) (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--limit NUMBER` | no | show at most this many rows |

### `autosave on`

Switch the automatic saves of this working folder on. Each folder saves to a side line of its own; a save reaches another line only with a person's reason.

```
orchard autosave on
```

- Who may run it: you, on your own computer.
- Store: no store.
- Works on the working folder (--folder).

### `autosave off`

Switch the automatic saves of this working folder off.

```
orchard autosave off
```

- Who may run it: you, on your own computer.
- Store: no store.
- Works on the working folder (--folder).

### `autosave now`

Save the changed files of this working folder to its own side line (auto/<you>/<the folder's short name>), through the one door. The folder keeps following its line.

```
orchard autosave now [--adopt]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Option | Needed | What it is |
|---|---|---|
| `--adopt` | no | this folder takes over a side line of its name that is there already |

## AI actors and the builder's signature

### `actor define`

Make an actor definition, such as "researcher". Each builder gets an own actor from it, and those actors share nothing.

```
orchard actor define NAME [--reason TEXT]
```

- Who may run it: the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the definition: a short word (small letters, digits, dashes) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `actor add`

Register an AI actor with its own identity and the builder behind it: you. It has no access of its own; it reads only with a grant from you.

```
orchard actor add KEY --as TEXT [--reason TEXT]
```

- Who may run it: the builder behind the actor: the person the key of the actor answers to.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…) of a key of the kind actor that names you as its person (orchard key add --kind actor --person YOU) |

| Option | Needed | What it is |
|---|---|---|
| `--as TEXT` | yes | the actor definition it is made from, such as researcher |
| `--reason TEXT` | no | why, in a sentence |

### `actor list`

See the AI actors and the builder each works for: yours, or with --all every actor.

```
orchard actor list [--all]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every AI actor of the store, not only yours (the owner, an admin or the auditor) |

### `actor show`

See one AI actor: its builder, its state, its grants and its own side line.

```
orchard actor show ACTOR
```

- Who may run it: the builder behind the actor; the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ACTOR` | yes | the AI actor: its key id (y_…), or the name of one of your own actors (such as researcher) |

### `actor off`

Switch an AI actor off, with a reason. It is also switched off, by itself, when the builder behind it leaves.

```
orchard actor off ACTOR --reason TEXT
```

- Who may run it: the builder behind the actor, the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ACTOR` | yes | the AI actor: its key id (y_…), or the name of one of your own actors (such as researcher) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |

### `grant give`

Give your AI actor a short-lived grant, so it can work with your access for a limited time and never with more. A new grant ends the one before it.

```
orchard grant give ACTOR [--minutes NUMBER] [--scope TEXT]… [--exact TEXT]… [--item TEXT]
```

- Who may run it: the builder behind the actor, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ACTOR` | yes | the AI actor: its key id (y_…), or the name of one of your own actors (such as researcher) |

| Option | Needed | What it is |
|---|---|---|
| `--minutes NUMBER` | no | how long the grant stands (default and most: the rule book, actors.grant_minutes) |
| `--scope TEXT` | no | only this folder or file of what you reach, such as docs or src/app (give it once for each); without it: everything you reach (may be given more than once) |
| `--exact TEXT` | no | one more thing the grant names, as kind:id, such as item:r_… (give it once for each) (may be given more than once) |
| `--item TEXT` | no | the item (r_…) this grant is for: the offers of the actor are counted for that piece of work |

### `grant list`

See the open grants of your AI actors and when each ends.

```
orchard grant list [--all] [--ended]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every AI actor of the store, not only yours (the owner, an admin or the auditor) |
| `--ended` | no | also the grants that ended or ran out |

### `grant end`

End a grant now. The actor reads nothing from that moment.

```
orchard grant end GRANT
```

- Who may run it: the builder who gave it, the owner or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `GRANT` | yes | the id of the grant (r_…), as "orchard grant list" shows it |

### `grant check`

Ask whether the key that runs this may read a folder or a file now. For the key of an AI actor: only with a live grant, inside it, and never more than its builder. The read is logged.

```
orchard grant check PATH
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | a folder (docs/, with the "/") or a file (docs/plan.md) |

### `sign list`

See the changes your AI actors made that wait for your signature.

```
orchard sign list
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `sign show`

See the final version of a change your AI actor made, before you sign it: its line, its reason, its files, and every decision so far.

```
orchard sign show CHANGE [--no-text]
```

- Who may run it: the builder behind the actor; another builder who may read a file the change touches.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change the AI actor offered (p_…), as "orchard sign list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--no-text` | no | list the files without their text |

### `sign`

Sign a change your AI actor made, so a named person carries it. The signature can hold your reason, the options the actor offered and the one you picked. No actor change lands without it; the code store adds a second person.

```
orchard sign CHANGE [--reason TEXT] [--option TEXT]… [--pick TEXT]
```

- Who may run it: the builder behind the actor, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change the AI actor offered (p_…), as "orchard sign list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |
| `--option TEXT` | no | an option the AI actor offered, in a few words (give it once for each); kept with your decision (may be given more than once) |
| `--pick TEXT` | no | the option you picked |

### `sign refuse`

Say no to a change of an AI actor, with your written reason. The change never lands and stays readable with the decision. The reason reaches the actor only when its builder asks for another try, as a note to read.

```
orchard sign refuse CHANGE --reason TEXT [--ask-for TEXT] [--option TEXT]… [--retry]
```

- Who may run it: the builder behind the actor, alone; in a code store also another person, whose reason goes to that builder.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `CHANGE` | yes | the change the AI actor offered (p_…), as "orchard sign list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence |
| `--ask-for TEXT` | no | the changes you ask for |
| `--option TEXT` | no | an option the AI actor offered, in a few words (give it once for each); kept with your decision (may be given more than once) |
| `--retry` | no | ask for another try: your reason is handed to the actor at the start of its next session, as a note to read |

### `sign tries`

See the tries of your AI actor for a piece of work; lower the number of tries it gets, allow one more try with a reason, or pass the reason of a refusal on to it. The owner sets the usual number in the rule book (3 to start).

```
orchard sign tries ACTOR [--tries NUMBER] [--more] [--work TEXT] [--pass-on TEXT] [--reason TEXT]
```

- Who may run it: the builder behind the actor, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ACTOR` | yes | the AI actor: its key id (y_…), or the name of one of your own actors (such as researcher) |

| Option | Needed | What it is |
|---|---|---|
| `--tries NUMBER` | no | the number of tries your actor gets for one piece of work from now on: 1 to the number of the rule book (actors.offers) |
| `--more` | no | allow one more try for one piece of work whose tries are used up (with --reason) |
| `--work TEXT` | no | the piece of work: the id of the item, or of the grant (r_…); default: that of the live grant |
| `--pass-on TEXT` | no | the record of a refusal (r_…), as "orchard sign show" shows it: its reason is handed to the actor at the start of its next session, as a note to read |
| `--reason TEXT` | no | why, in a sentence |

## The register of Skills, Connectors and Plugins

### `register add`

Enter a Skill, a Connector or a Plugin into the one register, fixed to one version and its hash. It waits for two reviewers; nothing outside the register runs or loads.

```
orchard register add FOLDER [--wrote TEXT]… [--fix] [--reason TEXT]
```

- Who may run it: a builder, with their own key (or the AI actor of a builder, with a grant).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | the folder of the entry: it holds SKILL.md, CONNECTOR.md or PLUGIN.md at its top |

| Option | Needed | What it is |
|---|---|---|
| `--wrote TEXT` | no | the person word of a builder who wrote the entry (give it once for each); they cannot sign it as reviewers (may be given more than once) |
| `--fix` | no | this version is a security fix: it gets the shorter target time for its review |
| `--reason TEXT` | no | why, in a sentence |

### `register review`

Sign a register entry as one of its two reviewers, or refuse it with a reason. You must hold the reviewer role, and you may not be the one who proposed it or who wrote it.

```
orchard register review ENTRY [--no] [--reason TEXT]
```

- Who may run it: a reviewer of the register (a person whose key holds the role reviewer).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--no` | no | refuse the entry (with --reason): it does not enter, and a changed entry is proposed as a new version |
| `--reason TEXT` | no | why, in a sentence |

### `register reviewers`

See the pool of reviewers and how many are in it. It warns when fewer than two are left, because then no new entry can enter.

```
orchard register reviewers
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `register waiting`

See the entries that wait for a review, so a reviewer who is free can take one. Orchard never assigns a reviewer.

```
orchard register waiting
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `register list`

See every Skill, Connector and Plugin in the register, with version and state.

```
orchard register list [--type TEXT] [--state TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--type TEXT` | no | only this kind: skill, connector or plugin |
| `--state TEXT` | no | only this state: waiting, in, refused or removed |

### `register show`

See one entry: its files, its members, its version, its reviewers, for a Connector which tools read and which change, and whether it is blocked, with the history of its blocks.

```
orchard register show ENTRY
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

### `register file`

Read one file of an entry, as it is pinned: a review reads the code and the descriptions.

```
orchard register file ENTRY PATH
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |
| `PATH` | yes | the path of the file inside the entry, as "orchard register show" lists it |

### `register deny`

Block one exact version of an entry at once, with a reason: any admin, any reviewer of the register, or the owner, alone. The deny list always wins.

```
orchard register deny ENTRY [--reason TEXT]
```

- Who may run it: an admin, a reviewer of the register, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `register undeny`

Lift a block from the deny list. It always takes two different people: an admin or the owner, plus a second admin, the owner or a reviewer. The block stays readable in the list.

```
orchard register undeny BLOCK [--reason TEXT] [--also TEXT]…
```

- Who may run it: two different people: an admin or the owner, and a second admin, the owner or a reviewer of the register.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `BLOCK` | yes | the id of the block (r_…), as "orchard register denied" shows it; or the entry it stands on |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key (may be given more than once) |

### `register denied`

See every block and every lift: who, when, which entry and version, and why.

```
orchard register denied
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `register allow`

As the Director of a part of the tree, pick a register entry for the AI actors under you. You can only pick what is in the register.

```
orchard register allow ENTRY [--reason TEXT]
```

- Who may run it: the Director of a part of the tree (the builder who reports to the top).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `register take`

Take an entry away from the AI actors under you.

```
orchard register take ENTRY [--reason TEXT]
```

- Who may run it: the Director of a part of the tree (the builder who reports to the top).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `register picks`

See what the Director above you picked from the register: what your AI actors may use.

```
orchard register picks [--person TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--person TEXT` | no | the pick that holds for this builder (the owner, an admin or the auditor) |

### `register check`

Ask whether an entry may be used now, by one AI actor or at all: in the register, reviewed, not blocked, its content unchanged, picked.

```
orchard register check ENTRY [--actor TEXT] [--hash TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--actor TEXT` | no | the key id (y_…) of the AI actor that would use it |
| `--hash TEXT` | no | the hash (f_…) of what is about to be loaded; it must equal the pinned one |

### `register remove`

Remove an entry from the register. If something still uses it, the removal is refused and the users are listed.

```
orchard register remove ENTRY [--reason TEXT]
```

- Who may run it: the owner or an admin (the proposer, for an entry that is not in the register yet).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `register reviewer-give`

Give the role "reviewer" to a key of a person: the owner (two admins only if the rule book allows it). Every giving is logged.

```
orchard register reviewer-give KEY [--reason TEXT] [--also TEXT]…
```

- Who may run it: the owner (or two different admins, where the rule book allows it).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…) of a key of a person |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |
| `--also TEXT` | no | a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key (may be given more than once) |

### `register reviewer-take`

Take the role "reviewer" away from a key at once, with a reason: one admin or the owner. What that person signed before stays.

```
orchard register reviewer-take KEY [--reason TEXT]
```

- Who may run it: one admin, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `KEY` | yes | the key id (y_…) of a key of a person |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `tool log`

See the tool calls: builder, AI actor, entry, version, tool, reads or changes, time, allowed or denied. Yours, or with --all every call.

```
orchard tool log [--all] [--person TEXT] [--after NUMBER] [--limit NUMBER]
```

- Who may run it: a builder for their own AI actors; the owner, an admin or the auditor for every call.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every tool call of the store (the owner, an admin or the auditor) |
| `--person TEXT` | no | the calls of the AI actors of this builder (a person word) |
| `--after NUMBER` | no | start after this row number (default: 0) |
| `--limit NUMBER` | no | show at most this many rows |

### `uses`

Ask "who uses this?" for a Skill, a Connector or a Plugin: the Plugins that bundle it and the AI actors that may use it. So a thing in use is never removed without its users being named.

```
orchard uses ENTRY [--line TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |

## Models and the link to the LLM

### `model add`

Name an LLM in the model register as inside or outside the company, with its address. Context is handed out only as this register allows.

```
orchard model add NAME [--inside] [--outside] [--address TEXT] [--reason TEXT]
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | a short word for the model, such as local-llm |

| Option | Needed | What it is |
|---|---|---|
| `--inside` | no | the company runs this model itself and holds the keys, the network rules and the logs; it may get what its asker may read |
| `--outside` | no | the model runs in another company's cloud; it gets files of a code store only, through the outbound check |
| `--address TEXT` | no | where the model is reached, such as http://127.0.0.1:8080/ask (no password and no key in it) |
| `--reason TEXT` | no | why, in a sentence |

### `model list`

See the registered models and where each runs. With no model registered, nothing is sent.

```
orchard model list
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `model remove`

Take a model out of the register, so nothing is sent to it any more.

```
orchard model remove NAME [--reason TEXT]
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the model in the register |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `ask`

Ask a question in plain words. Orchard builds the allowed context, hands it to a registered model (the LLM, the brain), and brings the answer back with its sources. Orchard holds no model of its own.

```
orchard ask QUESTION… [--line TEXT] [--model TEXT] [--piece TEXT]… [--source TEXT]… [--budget NUMBER] [--dry-run]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `QUESTION…` | yes | the question, in plain words (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--model TEXT` | no | the name of the model in the register (needed when more than one is registered) |
| `--piece TEXT` | no | a piece to build the context around: its id (n_…), its place (PATH::NAME) or its name; give it once for each, up to eight (without it, the names in the question are looked up) (may be given more than once) |
| `--source TEXT` | no | for an outside model: a file or a folder of the code store to send, by its path; give it once for each (an outside model gets no graph data) (may be given more than once) |
| `--budget NUMBER` | no | the budget in tokens; a token is counted as 4 bytes (default 2000) |
| `--dry-run` | no | do everything up to the sending, then send nothing: say which model it would go to, what would be sent with its sizes, what was left out for the budget, and what the outbound check would hold back. No model is called |

## Drafts and the memory of AI actors

### `workspace save`

Save a draft in your workspace on the server. It is private to you and carries the label of what it was made from.

```
orchard workspace save [--file PATH] [--text TEXT] [--name TEXT] [--actor TEXT] [--source TEXT]… [--at TEXT]
```

- Who may run it: a builder, with their own key; or the key of one of their AI actors, with a live grant.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--file PATH` | no | the file that holds the text |
| `--text TEXT` | no | the text itself, when it is short |
| `--name TEXT` | no | a short word to find the entry by |
| `--actor TEXT` | no | the name of the AI actor whose memory it is, such as researcher |
| `--source TEXT` | no | a file of this store the entry was made from, by its path on the line --at (give it once for each); the label of the entry is worked out from its sources (may be given more than once) |
| `--at TEXT` | no | a line name or a change id (default: the line the folder follows, or main) |

### `memory save`

Save a memory entry of one of your AI actors. It belongs to you: the same actor run for another builder never sees it.

```
orchard memory save [--file PATH] [--text TEXT] [--name TEXT] [--actor TEXT] [--source TEXT]… [--at TEXT]
```

- Who may run it: a builder, with their own key; or the key of the AI actor itself, with a live grant.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--file PATH` | no | the file that holds the text |
| `--text TEXT` | no | the text itself, when it is short |
| `--name TEXT` | no | a short word to find the entry by |
| `--actor TEXT` | no | the name of the AI actor whose memory it is, such as researcher |
| `--source TEXT` | no | a file of this store the entry was made from, by its path on the line --at (give it once for each); the label of the entry is worked out from its sources (may be given more than once) |
| `--at TEXT` | no | a line name or a change id (default: the line the folder follows, or main) |

### `workspace list`

See your drafts and your AI actors' memory entries, each with its label. They are private to you.

```
orchard workspace list [--all] [--person TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also your hidden and expired entries |
| `--person TEXT` | no | the person word of another builder: what of their workspace you may read |

### `workspace show`

Open one draft or memory entry of your own workspace (or one a builder shared with you by name).

```
orchard workspace show ENTRY
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

### `workspace edit`

Change the text of an entry of your workspace. Its sources are kept, and new ones are added.

```
orchard workspace edit ENTRY [--file PATH] [--text TEXT] [--source TEXT]… [--at TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--file PATH` | no | the file that holds the text |
| `--text TEXT` | no | the text itself, when it is short |
| `--source TEXT` | no | a file of this store the entry was made from, by its path on the line --at (give it once for each); the label of the entry is worked out from its sources (may be given more than once) |
| `--at TEXT` | no | a line name or a change id (default: the line the folder follows, or main) |

### `memory edit`

Correct what your AI actor remembers. The builder can see and change every memory entry.

```
orchard memory edit ENTRY [--file PATH] [--text TEXT] [--source TEXT]… [--at TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--file PATH` | no | the file that holds the text |
| `--text TEXT` | no | the text itself, when it is short |
| `--source TEXT` | no | a file of this store the entry was made from, by its path on the line --at (give it once for each); the label of the entry is worked out from its sources (may be given more than once) |
| `--at TEXT` | no | a line name or a change id (default: the line the folder follows, or main) |

### `workspace delete`

Delete an entry of your workspace. It is hidden, not purged; a hold does not stop it.

```
orchard workspace delete ENTRY [--reason TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `memory delete`

Delete a memory entry of your AI actor. It is hidden, not purged; a hold does not stop it.

```
orchard memory delete ENTRY [--reason TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `workspace restore`

Bring a hidden or expired entry of your workspace back, while an admin has not hidden its bytes.

```
orchard workspace restore ENTRY
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

### `workspace pin`

Keep a draft or a memory entry past its keeping time, with a reason. Unpinned items go to hidden when their time ends.

```
orchard workspace pin ENTRY [--reason TEXT] [--off]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |
| `--off` | no | take the pin off again |

### `workspace use`

Say that an entry was used now: its keeping time is counted from this moment again.

```
orchard workspace use ENTRY
```

- Who may run it: a builder, with their own key; or the key of the AI actor whose memory it is.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ENTRY` | yes | the entry (r_…), as "orchard workspace list" shows it |

### `workspace expire`

Move the entries whose keeping time ended to hidden: yours, or for an admin everyone's. Nothing is purged. Without --yes it only shows them.

```
orchard workspace expire [--yes] [--seal]
```

- Who may run it: a builder for their own entries; an admin or the owner for all.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--yes` | no | do it; without this the command only shows what it would do |
| `--seal` | no | an admin, with --yes: also hide the bytes of every hidden entry (orchard hide), so that they leave the store and only a sealed copy stays; after that an entry cannot be brought back |

### `workspace handover`

Hand a leaver's workspace over as a recorded HR process. It is logged and raises an alert; nobody reads a workspace quietly.

```
orchard workspace handover PERSON --to TEXT --reason TEXT
```

- Who may run it: a person with the right hr, or the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PERSON` | yes | the person word of the builder who left |

| Option | Needed | What it is |
|---|---|---|
| `--to TEXT` | yes | the person word of the builder who gets it: the successor or the manager |
| `--reason TEXT` | yes | why, in a sentence |

## The sessions of AI actors

### `session event`

Report one event of an AI actor's session to the server (start, before a call, after a call, stop, end). The programs of a company's own agent call it; the server checks and logs, and its rules hold without them too. At the start it hands over the count of what waits for the builder and, when the builder asked for another try, their note about a refused change, marked as data to read. A call of an own tool of the agent (not in the register) is reported with --own NAME --mark reads|changes. Three things to know about own tools: the mark reads or changes is what the agent says, and Orchard cannot check it, so a tool that changes something but is reported as "reads" passes a read-only phase; an own tool marked "changes" does NOT ask the builder for a yes, only the rule actors.own_tools and the read-only phase of a run judge it, and the kinds of action a Playbook names do not gate it; and while the rule actors.own_tools is empty (the default), every own tool is allowed and recorded. An own tool may not take the name of a tool of Orchard's own tool server (orchard_…). More moments are recorded: compacted (the memory was shortened; the state card comes back with a small piece of the graph), settings (the agent's settings changed; the owner and the auditor are told), declined (the agent refused a call itself), task-done, instructions (a file of instructions was loaded). WHAT EACH EVENT TAKES AND GIVES BACK, for whoever connects an agent of any kind (with --json the answer is one JSON object that always holds "event" and "stands"): start, prompt: take nothing; give the session, its grant and when it ends, the count of what waits, the notes of the builder (data to read), the Plugins that load, and "work" (the pieces of a run this actor is at). task: takes nothing; gives "work". load: takes --entry and --hash; pre-tool: takes --entry and --tool, or --own and --mark, and --piece (with --run when that piece is in more than one run) for the piece of work the call is made for: the row of the tool log then names the session, the run and the piece (without --piece it names the piece only when the AI actor is at work on exactly one); both give ok true with the entry and its mark, or the command ends with a refusal (exit code not 0) whose words say why, and the call must then not run; a refusal with the code WAITS means the builder was asked and has not answered yet. permission: takes --entry and --tool; gives "state": yes, asked, no or refused. post-tool: takes what pre-tool took, and --failed when the call failed; gives the row of the tool log ("ok", "seq"). declined: takes the call and --text; gives the record of the moment. question, stop, notice: take --text; give the card that was put on the board of the builder. helper-start, helper-stop: take --helper; give the helpers of the session. idle: takes nothing; gives the helpers that were stopped. compact: takes nothing; says that what must be kept is handed over with orchard_keep. compacted: takes --line; gives "card" (the state card, or null), "context" (the piece of the graph for it) and "left" (what was left out, and why). settings: takes --text; instructions: takes --file; task-done: takes --piece, --run and --text; each gives the record of the moment. end: takes nothing; says whether the session was ended. Every refusal names what was refused, why, and the next step.

```
orchard session event EVENT [--entry TEXT] [--tool TEXT] [--hash TEXT] [--helper TEXT] [--own TEXT] [--mark reads|changes] [--text TEXT] [--file PATH] [--piece TEXT]… [--run TEXT] [--line TEXT] [--failed]
```

- Who may run it: the AI actor whose session it is, with its own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `EVENT` | yes | the event: start, prompt, load, pre-tool, permission, question, post-tool, task, helper-start, helper-stop, idle, stop, notice, compact, compacted, settings, declined, task-done, instructions, end |

| Option | Needed | What it is |
|---|---|---|
| `--entry TEXT` | no | the entry of the register that is called or loaded: name@version (or its id r_…) |
| `--tool TEXT` | no | the tool of a Connector, or the script of a Skill, that is called |
| `--hash TEXT` | no | the hash (f_…) of what is about to be loaded; it must equal the pinned one |
| `--helper TEXT` | no | the name of the helper AI (a short word): for helper-start and helper-stop, or the helper that makes the call |
| `--own TEXT` | no | an own tool of the agent that is not in the register (a short word you pick, such as shell or edit; never a name of Orchard's own tool server, orchard_…): for pre-tool, post-tool and declined, in the place of --entry. It is judged only by the rule actors.own_tools (while that list is empty, every own tool is allowed and recorded) and by the read-only phase of a run; it never asks the builder for a yes, and the kinds of action a Playbook names do not gate it |
| `--mark reads|changes` | no | what the own tool does, as the agent says it: reads (it only reads) or changes (it changes something); needed with --own. Orchard cannot check it: a tool that changes something but is reported as "reads" passes a read-only phase |
| `--text TEXT` | no | the text itself, when it is short (for an own tool: what it does; for declined: why; for settings: what changed); a secret value in it is masked |
| `--file PATH` | no | for instructions: the file of instructions that was loaded |
| `--piece TEXT` | no | for task-done: the piece of work of a run that the task belongs to; for pre-tool and post-tool: the piece of work the call is made for, written into its row of the tool log (needed when the AI actor is at work on more than one piece, else no piece is written). PHASE/PIECE; one piece only (may be given more than once) |
| `--run TEXT` | no | for task-done, pre-tool and post-tool: the run of that piece (r_…), when the piece is at work in more than one |
| `--line TEXT` | no | for compacted: the line whose graph the pieces of the state card are looked up in (default: main) |
| `--failed` | no | the call, or the turn, failed |

### `session list`

See the sessions of your AI actors: open, ended, or over because their grant ended.

```
orchard session list [--all] [--open]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every session (the owner, an admin or the auditor) |
| `--open` | no | only the sessions that are open now |

### `session show`

See one session event by event: what was loaded, what was called, what was refused, what the builder was asked, what was handed to you.

```
orchard session show SESSION
```

- Who may run it: the builder behind the actor; the owner, an admin or the auditor.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `SESSION` | yes | the id of the session (r_…), as "orchard session list" shows it |

## The stores of a company

### `store add`

Put a store on the list of the stores of this company, with its kind. Its class is the one it was made with (orchard init --class) and decides whether its content may ever leave. Give the folder of the store with --with as well: the store then gets its own mark of the kind, so that it knows its kind when it is opened alone. For a store the list names already with the same kind, this writes only the missing mark.

```
orchard store add FOLDER --store-kind code|product|notes|assets|playbooks --name TEXT [--team TEXT] --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FOLDER` | yes | the folder of the store that joins (it was made with "orchard init") |

| Option | Needed | What it is |
|---|---|---|
| `--store-kind code|product|notes|assets|playbooks` | yes | the kind of the store: code, product (internal), notes (one per team), assets (the design asset store, internal) or playbooks (internal) |
| `--name TEXT` | yes | the name of the store on the list: a short word, such as marketing-notes |
| `--team TEXT` | no | for a notes store: the team it belongs to |
| `--reason TEXT` | yes | why, in a sentence of at least 3 characters |

### `store list`

List the stores of this company, each with its kind and class. An archived store is shown only with --all, or when it is asked for by name.

```
orchard store list [--all] [--name TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | also what is archived, removed or ended |
| `--name TEXT` | no | only the store of this name, also when it is archived |

### `store show`

Show one store of the list: its kind, its class, its names, and which outside doors refuse it.

```
orchard store show STORE
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `STORE` | yes | the name or the id of the store |

### `store rename`

Give a store another name on the list. Its id, its history, its class and its access rules stay as they are.

```
orchard store rename STORE TO --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `STORE` | yes | the name or the id of the store |
| `TO` | yes | the new name: a short word |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence of at least 3 characters |

### `store archive`

Put a store away: it becomes read-only and leaves normal search. Nothing in it is removed, and it can be brought back.

```
orchard store archive STORE --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `STORE` | yes | the name or the id of the store |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence of at least 3 characters |

### `store restore`

Bring an archived store back: it takes writes again and is in normal search again.

```
orchard store restore STORE --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `STORE` | yes | the name or the id of the store |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | yes | why, in a sentence of at least 3 characters |

### `store links`

See the links the main knowledge base found between two stores: a note of one store that names a piece of another. They are worked out on the server and never written into a store.

```
orchard store links [FIRST] [SECOND] [--line TEXT] [--limit NUMBER] [--piece TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[FIRST]` | no | a store, by its name on the list: only its links (leave it out for the links between all open stores) |
| `[SECOND]` | no | a second store: only the links between the two |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |
| `--limit NUMBER` | no | show at most this many rows |
| `--piece TEXT` | no | only the links of this piece or note: its id (n_…), its place (PATH::NAME) or its name (may be given more than once) |

## Notes, tags and the words inside office files

### `note links`

See what a note links to and what links to it. A link to a note that is not there is shown as missing, never dropped. A design note that names a function appears in that function's AI context. A name in backticks with its file (`src/a.js::login`) or its owner (`User.login`) names that piece. A bare name (`login`) names a piece only when one piece of that name is there, or when the note names the file of one of them somewhere; a bare name that several pieces share is tied to none of them and is listed once, with how many pieces share it. --under and --not-under narrow the names and the notes that link here, never the links the note writes to other notes.

```
orchard note links NOTE [--in TEXT] [--line TEXT] [--under TEXT] [--not-under TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NOTE` | yes | the note: its path, its name, one of its other names (the key "aliases"), or a piece of code (to see the notes that name it) |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--under TEXT` | no | only what stands under this folder (such as docs or src/app) |
| `--not-under TEXT` | no | leave out what stands under this folder (such as a copy of the project); give it once for each folder (may be given more than once) |

### `note stale`

List the notes that name a function whose inputs or outputs changed, so they can be brought up to date. The writer of such a note also gets a notice.

```
orchard note stale [--in TEXT] [--line TEXT] [--limit NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--limit NUMBER` | no | show at most this many rows |

### `note search`

Search the notes, the tagged files and the words inside PowerPoint, Word and Excel files and the text fields of picture, film, sound and subtitle files. A note and a heading are found by their name and by a word inside it, and a note also by the words of its running text: every word you give must stand somewhere in the note, and the answer names the line, the heading it stands under and a short piece of the line. The order is fixed: (1) a name or a heading that is your words, (2) a name or a heading that holds all your words, (3) a note whose own name is one of your words, whole, (4) a match in the text of a note that other notes link to, more linking notes first, (5) the other matches in the text, the closer together your words stand the higher, (6) a heading or a note that holds only some of your words; then the path, so the same question gives the same order every time. Not looked at: hidden content, notes larger than the setting graph.max_file_bytes. What you may not read is never ranked, counted or hinted at (a note you may not read is not counted as a linking note); --under and --not-under only narrow that. A secret is masked before anything is indexed or shown.

```
orchard note search [WORDS…] [--in TEXT] [--line TEXT] [--limit NUMBER] [--tag TEXT]… [--under TEXT] [--not-under TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[WORDS…]` | no | words, the name of a note, or a tag written #tag (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |
| `--limit NUMBER` | no | show at most this many rows |
| `--tag TEXT` | no | only what carries this tag (its own, or through its companion note); give it once for each tag (may be given more than once) |
| `--under TEXT` | no | only what stands under this folder (such as docs or src/app) |
| `--not-under TEXT` | no | leave out what stands under this folder (such as a copy of the project); give it once for each folder (may be given more than once) |

### `tag add`

Put a tag on any file, also a design file or a deck, through a small companion note beside it (deck.pptx.note.md). The note is an ordinary versioned file and goes into the store through the one door.

```
orchard tag add FILE [TAGS…] [--about TEXT] [--line TEXT] [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the file in your working folder |
| `[TAGS…]` | no | a tag, such as brand or area/launch; give one or more (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--about TEXT` | no | a description of the file, in a sentence |
| `--line TEXT` | no | the line the change goes to (default: the line the folder follows, or main) |
| `--reason TEXT` | no | why, in a sentence |

### `tag list`

See the tags of a file, or all tags of the stores that are open, each with the number of files you may read that carry it.

```
orchard tag list [FILE] [--in TEXT] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[FILE]` | no | the file: its path or the name of a note; leave it out for every tag |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

### `tag find`

Find every file that carries a tag: notes, and through their companion notes also decks, PDFs, images and films.

```
orchard tag find TAG [--in TEXT] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TAG` | yes | the tag, with or without "#" |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

### `file words`

See the words Orchard read out of a PowerPoint, Word or Excel file for search, slide by slide or sheet by sheet; or the text fields of a picture, film, sound or subtitle file (PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). Nothing is seen or heard: only the text the format carries is read. A secret inside the text is masked first; a file that is not safe (a zip bomb, a path that leaves the archive) or not of its kind is refused and none of its words are indexed.

```
orchard file words FILE [--in TEXT] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the path of the office file (.pptx, .docx, .xlsx) or media file (.png, .jpg, .mp4, .mp3, .wav, .flac, .ogg, .vtt, .srt, …) in the store |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER) |
| `--line TEXT` | no | the line (default: the line the folder follows, or main) |

## Playbooks and team places

### `playbook check`

Check a Playbook folder on this computer before it is offered: an exact version for each Plugin, no circle in the phases, no Playbook inside another, one accountable builder per phase.

```
orchard playbook check [FOLDER]
```

- Who may run it: anyone.
- Store: no store.

| Argument | Needed | What it is |
|---|---|---|
| `[FOLDER]` | no | the folder of the Playbook (default: the current folder) |

### `playbook publish`

Publish a version of a Playbook: the files of its folder at exactly one change. Only its owner or a reviewer can; a published version never changes. The first version makes you its owner.

```
orchard playbook publish PLAYBOOK [--change TEXT] [--line TEXT] [--path TEXT] [--reason TEXT]
```

- Who may run it: the owner of the Playbook, or one of its reviewers.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |

| Option | Needed | What it is |
|---|---|---|
| `--change TEXT` | no | the change that is published (default: the head of the line of --line) |
| `--line TEXT` | no | the line (default: main) |
| `--path TEXT` | no | the folder of the Playbook in the store (default: its name) |
| `--reason TEXT` | no | why, in a sentence |

### `playbook list`

See the Playbooks you may read, each with its owner and newest version, and which have no owner or are retired.

```
orchard playbook list
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `playbook show`

See one Playbook: its phases in order, its team places, the exact versions of its Plugins, and where it came from.

```
orchard playbook show PLAYBOOK [--version TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | the number of a published version (default: the newest) |

### `playbook derive`

Start a new Playbook from an existing one: its files are written into a new folder of your working folder, with the key "from", so its origin is always known. Read the folder in and publish it as a Playbook of its own.

```
orchard playbook derive FROM NAME [--version TEXT]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).
- Works on the working folder (--folder).

| Argument | Needed | What it is |
|---|---|---|
| `FROM` | yes | the Playbook to start from |
| `NAME` | yes | the name of the new Playbook: small letters, digits and dashes |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | the number of a published version (default: the newest) |

### `playbook reviewers`

See the owner and the reviewers of a Playbook. Only they may publish a version of it. It also shows a Playbook with no owner, a retired one, and a hand-over that waits.

```
orchard playbook reviewers PLAYBOOK
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |

### `playbook reviewer-add`

As the owner of a Playbook, name a person as one of its reviewers. A reviewer is always a person, never an AI actor.

```
orchard playbook reviewer-add PLAYBOOK PERSON [--reason TEXT]
```

- Who may run it: the owner of the Playbook.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `PERSON` | yes | the person word of the reviewer, or the id of one of their keys (y_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `playbook reviewer-remove`

Take a reviewer off a Playbook at once: its owner, or any admin.

```
orchard playbook reviewer-remove PLAYBOOK PERSON [--reason TEXT]
```

- Who may run it: the owner of the Playbook, or an admin.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `PERSON` | yes | the person word of the reviewer |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `playbook owner-set`

Name a new owner for a Playbook. It counts only when that person says yes (orchard approval decide); when a manager does it for an owner who is away, the person one step up must approve too.

```
orchard playbook owner-set PLAYBOOK PERSON [--reason TEXT]
```

- Who may run it: the owner of the Playbook, or the manager of its owner (with a reason).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `PERSON` | yes | the person word of the new owner, or the id of one of their keys (y_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `playbook retire`

Retire a Playbook that is no longer used, with a reason, or bring it back (--back). No new run starts on a retired one; nothing is deleted. By its owner, or by the owner's manager when it has none; never by an admin.

```
orchard playbook retire PLAYBOOK [--back] [--reason TEXT]
```

- Who may run it: the owner of the Playbook, or the manager of its last owner when it has none.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |

| Option | Needed | What it is |
|---|---|---|
| `--back` | no | bring a retired Playbook back |
| `--reason TEXT` | no | why, in a sentence |

### `playbook graph`

See a Playbook as the graph holds it: its phases, its Plugins, its team places and its pieces of work, each with its source; with a piece (phase/piece), what depends on that piece.

```
orchard playbook graph PLAYBOOK [PIECE] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `[PIECE]` | no | a piece of work, as phase/piece: show what depends on it |

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |

### `playbook users`

Who uses this? For a Plugin: the Playbooks whose newest version names it, before anyone changes or removes it.

```
orchard playbook users PLUGIN [--version TEXT] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLUGIN` | yes | the name of the Plugin |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | only this exact version of the Plugin |
| `--line TEXT` | no | the line (default: main) |

### `teamplace list`

See the team places of a Playbook and who fills each: a registered builder or a registered AI actor.

```
orchard teamplace list PLAYBOOK [--version TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | the number of a published version (default: the newest) |

### `teamplace fill`

Fill a team place with a registered builder (a builder place) or a registered AI actor of the allotted builder (an AI actor place). A builder place is never filled by an AI actor.

```
orchard teamplace fill PLAYBOOK PLACE WHO [--reason TEXT]
```

- Who may run it: the owner of the Playbook; for an AI actor place also the builder behind it.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `PLACE` | yes | the team place |
| `WHO` | yes | for a builder place: the person word of the builder; for an AI actor place: the key id of the AI actor (y_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `teamplace clear`

Empty a team place. It goes on the list of places to fill.

```
orchard teamplace clear PLAYBOOK PLACE [--reason TEXT]
```

- Who may run it: the owner of the Playbook, or the builder who fills the place.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `PLACE` | yes | the team place |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `teamplace empty`

List the empty team places that someone must fill, each with the Playbook and the person it waits for.

```
orchard teamplace empty
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

## Feature cards, release cards and the lens per role

### `card add`

Write a feature card: the product in plain words, for marketing and sales. A card that holds code, a file path or a secret is refused. The same name again is the next version of the card.

```
orchard card add NAME --title TEXT [--text TEXT] [--file PATH]
```

- Who may run it: a person who may write the product store.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

| Option | Needed | What it is |
|---|---|---|
| `--title TEXT` | yes | the title of the card: one line, in plain words |
| `--text TEXT` | no | the text itself, when it is short |
| `--file PATH` | no | the file that holds the text |

### `card list`

List the feature cards. This is how marketing and sales learn the product without reading code.

```
orchard card list
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

### `card show`

Read one feature card.

```
orchard card show NAME
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

### `releasecard draft`

Draft a release card from the titles of tickets and changes only, never from the code: by an AI actor (with its key), or by a person without code rights. The draft is no card yet: it keeps the label of its sources until a person with code rights reviewed it.

```
orchard releasecard draft NAME --title TEXT [--text TEXT] [--file PATH] --status shipped|switch|planned [--ticket TEXT]… [--from-change TEXT]…
```

- Who may run it: a builder, or the AI actor of a builder with a grant.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

| Option | Needed | What it is |
|---|---|---|
| `--title TEXT` | yes | the title of the card: one line, in plain words |
| `--text TEXT` | no | the text itself, when it is short |
| `--file PATH` | no | the file that holds the text |
| `--status shipped|switch|planned` | yes | shipped, switch (behind a switch) or planned |
| `--ticket TEXT` | no | a ticket (the id of an item, r_…) whose title the draft is made from; give it once for each (may be given more than once) |
| `--from-change TEXT` | no | a change (c_…) whose title (the first line of its reason) the draft is made from; give it once for each (may be given more than once) |

### `releasecard add`

Write a release card yourself, as a person with code rights: what is in the release, in plain words, with its status. It is a card at once.

```
orchard releasecard add NAME --title TEXT [--text TEXT] [--file PATH] --status shipped|switch|planned
```

- Who may run it: a person with code rights.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

| Option | Needed | What it is |
|---|---|---|
| `--title TEXT` | yes | the title of the card: one line, in plain words |
| `--text TEXT` | no | the text itself, when it is short |
| `--file PATH` | no | the file that holds the text |
| `--status shipped|switch|planned` | yes | shipped, switch (behind a switch) or planned |

### `releasecard approve`

Approve the draft of a release card as a person with code rights, or refuse it with a reason (--no). Without such an approver a draft never becomes a card.

```
orchard releasecard approve NAME [--no] [--reason TEXT]
```

- Who may run it: a person with code rights (never the one who drafted it; the builder behind an AI actor reviews their own actor's draft).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

| Option | Needed | What it is |
|---|---|---|
| `--no` | no | refuse it; give the reason |
| `--reason TEXT` | no | why, in a sentence |

### `releasecard set`

Set the status of a release card (shipped, behind a switch, planned) and whether it may be said in public. The public mark publishes nothing: that goes through the release path.

```
orchard releasecard set NAME [--status shipped|switch|planned] [--in-public yes|no] [--reason TEXT]
```

- Who may run it: a person with code rights.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `NAME` | yes | the name of the card: a short word (small letters, digits, dashes), such as team-inbox |

| Option | Needed | What it is |
|---|---|---|
| `--status shipped|switch|planned` | no | shipped, switch (behind a switch) or planned |
| `--in-public yes|no` | no | yes: it may be said in public (give the reason); no: it may not |
| `--reason TEXT` | no | why, in a sentence |

### `releasecard list`

List the release cards. Marketing learns a release from these, never from the code store. With --name: one card with its words. With --drafts: also the drafts you may see.

```
orchard releasecard list [--name TEXT] [--drafts] [--all]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--name TEXT` | no | only the release card of this name, with its words |
| `--drafts` | no | also the drafts that wait for a person with code rights |
| `--all` | no | also the drafts that were refused |

### `lens show`

See what your role is shown: which kinds of node, in which layers, and which stores your machine should hold. With --line: the nodes of that line as your lens shows them.

```
orchard lens show [--function TEXT] [--line TEXT] [--under TEXT] [--limit NUMBER]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--function TEXT` | no | the function |
| `--line TEXT` | no | the line (default: main) |
| `--under TEXT` | no | only pieces of this folder |
| `--limit NUMBER` | no | show at most this many rows |

### `lens check`

Check that this machine holds the right stores for your role: a developer the code store, marketing and sales the product store and never the code store. It warns; the access rules of the server do the enforcing.

```
orchard lens check [--function TEXT]
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--function TEXT` | no | the function |

## Personas: the lens and the Plugins of a function

### `persona list`

See the personas (architect, developer, marketing, design, sales, and every other function one was set for) with the lens and the Plugins of each.

```
orchard persona list
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

### `persona show`

See one persona: what it is shown and which Plugins its AI actors may use, with every tool that changes something.

```
orchard persona show FUNCTION
```

- Who may run it: a person, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FUNCTION` | yes | the function word, such as architect, developer, marketing, design or sales |

### `persona set`

Set what a function is shown (its lens) and which Plugins of the register belong to it. The AI actors of a builder follow the builder's function; a Director can still only narrow. A persona that is shown no code is refused a Plugin with a writer tool.

```
orchard persona set FUNCTION [--shows TEXT]… [--layer TEXT]… [--every-layer] [--holds TEXT]… [--plugin TEXT]… [--no-plugins] --reason TEXT
```

- Who may run it: the owner.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FUNCTION` | yes | the function word, such as architect, developer, marketing, design or sales |

| Option | Needed | What it is |
|---|---|---|
| `--shows TEXT` | no | a kind of node the function is shown; give it once for each: function, class, method, variable, type, key, selector, element, route, table, heading, file (may be given more than once) |
| `--layer TEXT` | no | a layer of a project it is shown; give it once for each: screen, style, client, api, server, data, config, docs, test, other (may be given more than once) |
| `--every-layer` | no | it is shown every layer |
| `--holds TEXT` | no | a kind of store a machine of this function should hold; give it once for each: code, product, notes, assets, playbooks (may be given more than once) |
| `--plugin TEXT` | no | a Plugin of the register that belongs to the function, as name@1.0.0; give it once for each. The list is set exactly: what is not named no longer belongs to it (may be given more than once) |
| `--no-plugins` | no | the function has no Plugins: its AI actors use none |
| `--reason TEXT` | yes | why, in a sentence |

## Runs, pieces of work and artifacts

### `run open`

Open a run from an item on your board: the record of you and your AI actors working through one exact Playbook version. A retired Playbook cannot be used for a new run.

```
orchard run open PLAYBOOK ITEM [--version TEXT] [--reason TEXT]
```

- Who may run it: the builder whose Playbook it is (the one who fills its builder place).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook, such as video-editor |
| `ITEM` | yes | the item on your board the run is opened from (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--version TEXT` | no | the number of a published version (default: the newest) |
| `--reason TEXT` | no | why, in a sentence |

### `run list`

See your runs and where each stands.

```
orchard run list [--all] [--playbook TEXT] [--open]
```

- Who may run it: a builder, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--all` | no | every run of the Playbooks you may read, not only your own |
| `--playbook TEXT` | no | only the runs of this Playbook |
| `--open` | no | only the runs that are not closed |

### `run show`

See the record of one run: phases, pieces, artifacts and judgments so far.

```
orchard run show RUN
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

### `run stop`

Stop a run for now. Its state is kept in the store, so it can be taken up again later.

```
orchard run stop RUN [--reason TEXT]
```

- Who may run it: the builder of the run.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--reason TEXT` | no | why, in a sentence |

### `run resume`

Take a stopped run up again from its last finished piece, with the same Playbook version.

```
orchard run resume RUN
```

- Who may run it: the builder of the run.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

### `run close`

Close a run when its work is done. The result goes back on the item it was opened from, for its giver to review.

```
orchard run close RUN [--dropped] [--reason TEXT]
```

- Who may run it: the builder of the run.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--dropped` | no | the run did not reach its goal and is given up (with --reason) |
| `--reason TEXT` | no | why, in a sentence |

### `run notes`

Keep what a run showed: what worked, what the builder had to change, or what blocked the work. The notes carry the label of what they were made from. Without a text: see the notes of the run.

```
orchard run notes RUN [TEXT] [--worked] [--changed] [--obstacle] [--source TEXT]…
```

- Who may run it: a builder of the run, or an AI actor that works in it.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `[TEXT]` | no | what the run showed, in a sentence or more |

| Option | Needed | What it is |
|---|---|---|
| `--worked` | no | the note says what worked |
| `--changed` | no | the note says what the builder had to change |
| `--obstacle` | no | the note says what blocked the work |
| `--source TEXT` | no | what it was made from: a file of a store of the company, as STORE:PATH (on the line main) or STORE:PATH@LINE; give it once for each. The label is the tightest class of the sources (may be given more than once) |

### `run brief`

Get what the next one at a run needs first, in one answer and a fixed order: the goal, the open piece (or the one named) with its "done when" line and its tries, the last notes, the decisions, the lessons of its Playbook, the notes on pieces for you, and a small piece of the graph around the piece, inside a token budget. It says what was left out and why.

```
orchard run brief RUN [--piece TEXT]… [--budget NUMBER]
```

- Who may run it: any registered key that may read the run, also the key of an AI actor.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--piece TEXT` | no | the piece of work, as phase/piece (such as research/find-trends); give it once (may be given more than once) |
| `--budget NUMBER` | no | the budget in tokens; a token is counted as 4 bytes (default 4000) |

### `decision add`

Keep a decision taken in a run, in a sentence, with its reason: tied to the run and, with --piece, to one piece of it.

```
orchard decision add RUN TEXT [--piece TEXT]… [--reason TEXT]
```

- Who may run it: a builder of the run, or an AI actor that works in it (in its session).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `TEXT` | yes | the decision, in a sentence |

| Option | Needed | What it is |
|---|---|---|
| `--piece TEXT` | no | the piece of work, as phase/piece (such as research/find-trends); give it once (may be given more than once) |
| `--reason TEXT` | no | why, in a sentence |

### `decision list`

See the decisions kept in a run, with their reasons, oldest first; or only those about one piece.

```
orchard decision list RUN [--piece TEXT]… [--limit NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

| Option | Needed | What it is |
|---|---|---|
| `--piece TEXT` | no | the piece of work, as phase/piece (such as research/find-trends); give it once (may be given more than once) |
| `--limit NUMBER` | no | show at most this many rows (default 50, at most 500) |

### `lesson add`

Keep a lesson for everyone who may read it: what was learned, with tags, from a run or about a Playbook. Unlike "memory save" it is shared, not private.

```
orchard lesson add TEXT [--tag TEXT]… [--run TEXT] [--playbook TEXT]
```

- Who may run it: from a run (--run): a builder of the run, or an AI actor that works in it; about a Playbook (--playbook): a builder who may write the folder of that Playbook; of the store alone: a builder who may write in the Playbook store. An AI actor adds one in its session, when the builder behind it holds that right.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `TEXT` | yes | what was learned, in a sentence or more |

| Option | Needed | What it is |
|---|---|---|
| `--tag TEXT` | no | a short word it is found by (such as review or tests); give it once for each (may be given more than once) |
| `--run TEXT` | no | the run it came from (r_…); its Playbook is then the one of the run |
| `--playbook TEXT` | no | the Playbook it is about, when it came from no one run |

### `lesson list`

See the shared lessons you may read, oldest first: all, or only those with a tag, of a Playbook, or from a run.

```
orchard lesson list [--tag TEXT]… [--playbook TEXT] [--run TEXT] [--limit NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--tag TEXT` | no | only the lessons with this tag; give it once (may be given more than once) |
| `--playbook TEXT` | no | only the lessons of this Playbook |
| `--run TEXT` | no | only the lessons from this run (r_…) |
| `--limit NUMBER` | no | show at most this many rows (default 50, at most 500) |

### `piece open`

Open a piece of work in a run. Orchard records it and checks the order of the phases; it does not do the work.

```
orchard piece open RUN PIECE [--item TEXT]
```

- Who may run it: the builder of the run, or the allotted builder of the piece.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |

| Option | Needed | What it is |
|---|---|---|
| `--item TEXT` | no | for a piece of another builder: the item on their board that it became (r_…); "orchard piece give" does both steps |

### `piece list`

List the pieces of work of a run: its phase, its state, its AI actor, its allotted builder and what it waits for.

```
orchard piece list RUN
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |

### `piece show`

See one piece of work of a run: its AI actor, its allotted builder, what it depends on, its tries and judgments.

```
orchard piece show RUN PIECE
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |

### `piece note`

Write a note on a piece of work of a run to one builder or one AI actor, without handing the piece over. It is a notice to know on their To-do board (for an AI actor, on the board of its builder), and "piece show" lists it.

```
orchard piece note RUN PIECE TEXT [--to TEXT]
```

- Who may run it: a builder of the run, or an AI actor that works in it (in its session).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |
| `TEXT` | yes | the note, in a sentence or more |

| Option | Needed | What it is |
|---|---|---|
| `--to TEXT` | no | whom it is for: a builder (their person word) or an AI actor (its key id, y_…) |

### `piece give`

Give a piece that is for another builder to them as an item on their board. This is how Playbooks connect.

```
orchard piece give RUN PIECE [TEXT]
```

- Who may run it: the builder of the run.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |
| `[TEXT]` | no | the words of the item (default: what the Playbook says about the piece) |

### `piece check`

Check the "done when" line of a piece of work. A piece is done only when the line is met and its builder has judged it.

```
orchard piece check RUN PIECE [--met] [--not-met] [--option TEXT]… [--artifact TEXT]… [--note TEXT]
```

- Who may run it: the AI actor that does the piece (with its own key, in its session), or its allotted builder.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |

| Option | Needed | What it is |
|---|---|---|
| `--met` | no | the "done when" line is met: the result is handed to the allotted builder for the judgment |
| `--not-met` | no | the line is not met yet: the work goes on |
| `--option TEXT` | no | one of the options that are brought, as a short word (a, b, c); give it once for each (may be given more than once) |
| `--artifact TEXT` | no | an artifact of this piece (r_…, as "orchard artifact save" printed it); give it once for each (may be given more than once) |
| `--note TEXT` | no | a short note about the check |

### `piece return`

Send a piece of work back to your AI actor with the changes you ask for. It stays the same piece, and the try is counted.

```
orchard piece return RUN PIECE [--ask-for TEXT]
```

- Who may run it: the allotted builder of the piece.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |

| Option | Needed | What it is |
|---|---|---|
| `--ask-for TEXT` | no | the changes you ask for (default: those of your judgment) |

### `judge`

Record your judgment of what your AI actor brought: the options, your pick, your reason, the changes you ask for. A piece is done only after it; an AI actor can never judge.

```
orchard judge RUN PIECE [--yes] [--no] [--pick TEXT] [--reason TEXT] [--ask-for TEXT]
```

- Who may run it: the allotted builder of the piece, with their own key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |

| Option | Needed | What it is |
|---|---|---|
| `--yes` | no | the result is good: the piece is done |
| `--no` | no | changes are needed: say which with --ask-for, then send the piece back (orchard piece return) |
| `--pick TEXT` | no | the option you pick, when several were brought |
| `--reason TEXT` | no | why, in a sentence |
| `--ask-for TEXT` | no | the changes you ask for |

### `artifact save`

Save what a piece of work produced (a report, a design, code) through the one door, into the store that fits its label, linked to its piece, item and phase.

```
orchard artifact save RUN PIECE [FILE] [--as TEXT] [--in TEXT] [--line TEXT] [--change TEXT] [--source TEXT]… [--reason TEXT]
```

- Who may run it: the AI actor that does the piece, or its allotted builder.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `RUN` | yes | the id of the run (r_…) |
| `PIECE` | yes | the piece of work, as phase/piece (such as research/find-trends) |
| `[FILE]` | no | the file on this computer (not needed with --change) |

| Option | Needed | What it is |
|---|---|---|
| `--as TEXT` | no | the path of the file in the store (default: artifacts/PHASE/PIECE/the name of the file) |
| `--in TEXT` | no | the store it goes to, by its name on the list of stores (default: the one open store that fits the label) |
| `--line TEXT` | no | the line it is saved on (default: for an AI actor its own side line; else artifacts/PERSON) |
| `--change TEXT` | no | link a file that was saved before: the change that wrote it (with --as PATH) |
| `--source TEXT` | no | what it was made from: a file of a store of the company, as STORE:PATH (on the line main) or STORE:PATH@LINE; give it once for each. The label is the tightest class of the sources (may be given more than once) |
| `--reason TEXT` | no | why, in a sentence |

### `artifact list`

See the artifacts of a run, an item or a builder.

```
orchard artifact list [--run TEXT] [--item TEXT] [--person TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--run TEXT` | no | only the artifacts of this run (r_…) |
| `--item TEXT` | no | only the artifacts of this item (r_…) |
| `--person TEXT` | no | only what this builder, or an AI actor of theirs, made (a person word) |

### `artifact show`

See one artifact with the piece, the item and the phase that made it.

```
orchard artifact show ARTIFACT
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `ARTIFACT` | yes | the id of the artifact (r_…) |

### `playbook score`

See how a Playbook does: how often a run reached its goal, pieces done at the first try, how often a builder changed the AI actor's result. Also who uses it: its runs and the Playbooks made from it.

```
orchard playbook score PLAYBOOK
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook |

### `playbook propose`

Propose a next version of a Playbook from what the runs showed. A version by its owner or a reviewer lands at once and is reviewed afterwards; anyone else's waits for one of them; through an AI actor it also needs the signature of the builder behind it.

```
orchard playbook propose PLAYBOOK [--change TEXT] [--line TEXT] [--path TEXT] [--reason TEXT]
```

- Who may run it: a builder, or an AI actor in its session (with its own key).
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PLAYBOOK` | yes | the name of the Playbook |

| Option | Needed | What it is |
|---|---|---|
| `--change TEXT` | no | the change that holds the next version (default: the head of the line of --line) |
| `--line TEXT` | no | the side line the folder was read into |
| `--path TEXT` | no | the folder of the Playbook in the store (default: its folder) |
| `--reason TEXT` | no | why, in a sentence |

### `playbook proposals`

See the proposed next versions of the Playbooks, where each stands, and the list for a review afterwards of the versions their owner or a reviewer published alone.

```
orchard playbook proposals [PLAYBOOK]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[PLAYBOOK]` | no | only this Playbook |

## The main knowledge base over several stores

### `brain search`

Search all the stores you may read at once: code, notes, product, design. A thing is found by its name and by a word inside its name: a heading "Release plan 2027" by "2027", a function findUserById by "user". A file is also found by the words of its running text (notes, Markdown, code, plain text): every word you give must stand somewhere in the same file, in any order and on any line, and the answer names the line, the heading or function it belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files. Every answer names its store. What you may not read is never ranked, counted or hinted at, and a store that does not know your key is not looked at; --under and --not-under only narrow that.

```
orchard brain search [WORDS…] [--in TEXT] [--line TEXT] [--limit NUMBER] [--tag TEXT]… [--under TEXT] [--not-under TEXT]…
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `[WORDS…]` | no | a name, a place (PATH::NAME), a few words, or a tag written #tag; leave it out to list a folder by tags (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list); an archived store is looked at only when it is named here. Without it, every store that is open here (--with FOLDER) and not archived |
| `--line TEXT` | no | the line (default: main) |
| `--limit NUMBER` | no | show at most this many rows |
| `--tag TEXT` | no | only pieces with this tag, such as kind:function, layer:api, language:markdown; give it once for each tag (may be given more than once) |
| `--under TEXT` | no | only what stands under this folder, in every store (such as src or docs/guides) |
| `--not-under TEXT` | no | leave out what stands under this folder, in every store (such as a copy of the project); give it once for each folder (may be given more than once) |

### `brain explain`

See what one piece is, which store it is in, how it hangs together with the rest of that store, and which notes of the other stores name it.

```
orchard brain explain PIECE [--in TEXT] [--line TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE` | yes | the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), the name of a note, or its name |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list); an archived store is looked at only when it is named here. Without it, every store that is open here (--with FOLDER) and not archived |
| `--line TEXT` | no | the line (default: main) |

### `brain context`

Get the best allowed material around one or more pieces from all the stores you may read, inside one token budget: each part under the name of its store, with the notes that name the pieces. It says what was left out.

```
orchard brain context PIECE… [--in TEXT] [--line TEXT] [--budget NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PIECE…` | yes | a piece: its id (n_…), its place (PATH::NAME), the name of a note, or its name; give one to eight (one or more) |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | only this store of the company: its name on the list of stores (orchard store list); an archived store is looked at only when it is named here. Without it, every store that is open here (--with FOLDER) and not archived |
| `--line TEXT` | no | the line (default: main) |
| `--budget NUMBER` | no | the budget in tokens; a token is counted as 4 bytes (default 2000) |

## The Files space: everything you can open

### `myfiles`

See everything you can open, in one list: what you put in, the artifacts you or your AI actors made, what your teams hold, what was shared with you. It is a view and holds no copy.

```
orchard myfiles [--line TEXT] [--in TEXT] [--all] [--limit NUMBER]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Option | Needed | What it is |
|---|---|---|
| `--line TEXT` | no | the line (default: main) |
| `--in TEXT` | no | the store, by its name on the list of stores (orchard store list); open it with --with FOLDER |
| `--all` | no | also every other file you may read (open to you by a right of your own or of everyone) |
| `--limit NUMBER` | no | show at most this many rows |

### `myfiles open`

Open one file from your Files list. The read is checked and written into the access log of the store the file is in.

```
orchard myfiles open PATH [--in TEXT] [--line TEXT] [--change TEXT] [--out PATH]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `PATH` | yes | the path of the file in its store, as "orchard myfiles" shows it |

| Option | Needed | What it is |
|---|---|---|
| `--in TEXT` | no | the store, by its name on the list of stores (orchard store list); open it with --with FOLDER |
| `--line TEXT` | no | the line (default: main) |
| `--change TEXT` | no | the change that holds the file (for an artifact on a side line: as "orchard myfiles --json" shows it) |
| `--out PATH` | no | the new file the bytes are written into (it must not exist) |

### `myfiles add`

Put a file in by hand through the one door. It is checked for secrets and gets its label.

```
orchard myfiles add FILE [--as TEXT] [--in TEXT] [--line TEXT] [--source TEXT]… [--reason TEXT]
```

- Who may run it: any registered key.
- Store: writes the store.
- Signs with your key (--key).

| Argument | Needed | What it is |
|---|---|---|
| `FILE` | yes | the file on this computer |

| Option | Needed | What it is |
|---|---|---|
| `--as TEXT` | no | the path of the file in the store (default: the name of the file) |
| `--in TEXT` | no | the store, by its name on the list of stores (orchard store list); open it with --with FOLDER |
| `--line TEXT` | no | the line the change goes to (default: main) |
| `--source TEXT` | no | what it was made from: a file of a store of the company, as STORE:PATH or STORE:PATH@LINE; give it once for each. The label is the tightest class of the sources (with none: the class of the store) (may be given more than once) |
| `--reason TEXT` | no | why, in a sentence |

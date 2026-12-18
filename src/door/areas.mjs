// Every area of the door, in one list. Importing this file makes every kind of request,
// every act, every ask and every read rule known to the program: the server imports it
// before it answers its first call, and so does the command line.
//
// An area is added here by the file that builds it (one line).

import './remote.mjs'; // what a server answers to a clone
import './approvals.mjs'; // the two acts of every approval
import './board.mjs'; // the To-do board and the notices
import './lines.mjs'; // lines of work made, removed, brought back; the read rule of shelves
import './named.mjs'; // named versions
import './imports.mjs'; // the import records and the matches of old Git authors
import './handover.mjs'; // the spare owner key and the hand-over that waits
import './people.mjs'; // builders, teams, who reports to whom, HR facts
import './rights.mjs'; // the rights to read and write, restricted marks, the read rules
import './items.mjs'; // goals and items, the read rule "item", the items on the board
import './shares.mjs'; // named shares, the read rule "named-share", shares to confirm
import './parts.mjs'; // caches and seeds, the signed hidden list, what each part holds
import './holds.mjs'; // holds, and the read rule of holds and emergency uses
import './emergency.mjs'; // the emergency path of one admin, its review and its "no"
import './cycles.mjs'; // the regular reviews, who can read what, the read rule "review-removed"
import './sync.mjs'; // what was taken in from another store by a sync
import './assets.mjs'; // design assets: states, edit locks, end dates, the read rule "asset"
import './repair.mjs'; // the repair after damage: a repair carried out, a part signed as lost
import './nodes.mjs'; // a person's correction of the graph; the state and the build of the graph
import './actors.mjs'; // AI actors: the register, the grants, the read rule "actor-grant"
import './actor-change.mjs'; // the builder's signature on an actor's change, the refusal, the count of offers
import './register.mjs'; // the register of Skills, Connectors and Plugins, the reviewer role, the picks, the deny list
import './tool-log.mjs'; // the tool log: the one function that writes a row, and the ask that reads the rows
import './models.mjs'; // the model register: the owner names each LLM as inside or outside
import './workspace.mjs'; // the workspace per builder: drafts and actor memory, the read rules "workspace" and "workspace-own"
import './sessions.mjs'; // the session of an AI actor: its start with a grant, the gate of every call, permission requests, the read rule "session"
import './stores.mjs'; // the list of the stores of a company: added, renamed, archived, brought back; the border door by door
import './playbooks.mjs'; // Playbooks: published versions, reviewers, the owner and the hand-over that waits, retired; the notices of an owner change
import './places.mjs'; // the team places of a Playbook: filled, emptied; the list of places to fill
import './cards.mjs'; // feature cards and release cards of the product store; the read rule "card-label" of a draft
import './personas.mjs'; // the lens and the Plugins of a function; the rule of a change of function (at once, or it waits)
import './runs.mjs'; // runs of a Playbook: opened, pieces, judgments, artifacts linked, what a run showed, the next version; the board source "runs"
import './persons.mjs'; // all data about one person: the recorded report, the request to forget and its carrying out; the notice of a report

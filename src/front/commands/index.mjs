// The rows of the command table of the server and of the work, area by area. Each area keeps its rows
// in a file of its own in this folder (ROWS) and, when it opens a new group of the help,
// names the group (GROUP). commands.mjs puts them into the one table.
//
// An area is added here with two lines.

import * as server from './server.mjs';
import * as board from './board.mjs';
import * as daily from './daily.mjs';
import * as folders from './folders.mjs';
import * as imports from './imports.mjs';
import * as handover from './handover.mjs';
import * as people from './people.mjs';
import * as access from './access.mjs';
import * as items from './items.mjs';
import * as shares from './shares.mjs';
import * as parts from './parts.mjs';
import * as cycles from './cycles.mjs';
import * as holds from './holds.mjs';
import * as sync from './sync.mjs';
import * as assets from './assets.mjs';
import * as repair from './repair.mjs';
import * as graph from './graph.mjs';
import * as actors from './actors.mjs';
import * as knowledge from './knowledge.mjs';
import * as register from './register.mjs';
import * as models from './models.mjs';
import * as workspace from './workspace.mjs';
import * as sessions from './sessions.mjs';
import * as stores from './stores.mjs';
import * as playbooks from './playbooks.mjs';
import * as notes from './notes.mjs';
import * as cards from './cards.mjs';
import * as personas from './personas.mjs';
import * as runs from './runs.mjs';
import * as brain from './brain.mjs';
import * as files from './files.mjs';
import * as persons from './persons.mjs';

const AREAS = [server, board, daily, folders, imports, handover, people, access, items, shares, parts, cycles, holds, sync, assets, repair, graph, actors, knowledge, register,models, workspace, sessions, stores, notes, playbooks, cards, personas, runs, brain, files, persons];

export const EXTRA_GROUPS = AREAS.filter((a) => a.GROUP).map((a) => a.GROUP);
export const EXTRA_ROWS = AREAS.flatMap((a) => a.ROWS);

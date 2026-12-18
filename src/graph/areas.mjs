// Every part of the graph layer that must be loaded before a question about the graph is
// answered: the build (it hands the graph to the door: door/nodes.mjs, setGraphServer), and
// the asks that need the graph's own code. An ask that reads the graph is defined in this
// layer (it may import the door's defineAsk; the door cannot import the graph), and its
// file is added here by the module that builds it (one line).
//
// The server and the command line import this file beside door/areas.mjs (server/table.mjs).

import './build.mjs'; // the build of the graph; registers itself with the door
import './register-nodes.mjs'; // the links of a Plugin to its members, and the ask register.users ("who uses this?")
import './playbook-nodes.mjs'; // the links of a Playbook (phases, Plugins, team places, pieces), the asks playbook.graph and playbook.users
import './knowledge.mjs'; // the asks graph.search … graph.affected, the tags, the notice of a change
import './notes.mjs'; // the notebook: the asks notes.links … notes.words, the notes in a context, the notice of a note that names a changed contract
import './brain.mjs'; // the brain over several stores: the asks brain.search, brain.explain, brain.context, brain.links, brain.answer
import './files-space.mjs'; // the Files space: the asks files.list and files.open (a view; it keeps nothing)

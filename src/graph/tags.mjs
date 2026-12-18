// THE TAGS OF A NODE. A tag is worked-out data: a small word about a node
// that search and context can filter by. Nothing of it is stored and nothing of it is a
// record (a tag a person sets comes later, as a record of its own).
//
//   tagsOf(node)            -> [tag]   what the node alone says. Handed to the view of the
//                                      graph (setTagger), so every node carries these.
//   frameworksOf(reading)   -> [word]  the frameworks the imports of a file name
//   tagsFor(view, node)     -> [tag]   node.tags and "framework:<word>" for each framework
//                                      of its file (the view keeps the reading of the file)
//   hasTags(tags, wanted)   -> true when every wanted tag is among them
//   layerOf(node)           -> the word of its layer
//   LAYERS                  the layers, in the order a feature runs through them
//
// The six families of tags:
//   kind:<kind>             the kind of the piece ("kind:function")
//   language:<language>     the language of its file
//   folder:<name>           the first folder of its path
//   layer:<word>            screen | style | client | api | server | data | config | docs |
//                           test | other. Worked out from the kind of the piece first (an
//                           element is the screen, a route the api, a table the data), then
//                           from the usual names of folders, then from the language.
//   framework:<word>        from the imports of the file (tagsFor only)
//   topic:<word>            the words of its name and of its file name, at most four
//
// The words below are the usual words of projects in general. No rule names a file of a
// gold project.

import { setTagger } from './graph.mjs';

export const LAYERS = Object.freeze(['screen', 'style', 'client', 'api', 'server', 'data', 'config', 'docs', 'test', 'other']);

const TEST_PARTS = new Set(['test', 'tests', 'spec', 'specs', '__tests__', 'e2e', 'fixtures']);
const CLIENT_PARTS = new Set(['public', 'client', 'web', 'ui', 'frontend', 'static', 'www', 'browser', 'views', 'pages', 'components', 'app-ui']);
const SERVER_PARTS = new Set(['server', 'api', 'backend', 'service', 'services', 'handlers', 'controllers', 'routes', 'middleware']);
const DATA_PARTS = new Set(['db', 'database', 'data', 'models', 'model', 'migrations', 'schema', 'sql', 'store', 'storage', 'repository', 'repositories']);
const CONFIG_PARTS = new Set(['config', 'conf', 'settings', '.github', 'deploy']);
const DOC_PARTS = new Set(['docs', 'doc', 'notes', 'wiki']);

const FRAMEWORKS = Object.freeze({
  express: 'express',
  koa: 'koa',
  fastify: 'fastify',
  hapi: 'hapi',
  next: 'next',
  react: 'react',
  'react-dom': 'react',
  vue: 'vue',
  svelte: 'svelte',
  angular: 'angular',
  axios: 'axios',
  flask: 'flask',
  fastapi: 'fastapi',
  django: 'django',
  starlette: 'starlette',
  sqlalchemy: 'sqlalchemy',
  requests: 'requests',
  gin: 'gin',
  echo: 'echo',
  mux: 'mux',
  spring: 'spring',
  springframework: 'spring',
  aspnetcore: 'aspnet',
  actix_web: 'actix',
  axum: 'axum',
  rocket: 'rocket',
  rails: 'rails',
  sinatra: 'sinatra',
});

const STOP = new Set(['the', 'and', 'for', 'get', 'set', 'new', 'index', 'main', 'src', 'lib', 'app', 'default', 'file', 'js', 'ts', 'py', 'mjs', 'cjs', 'html', 'css', 'json', 'yaml', 'yml', 'md']);
const TOPICS_MAX = 4;

const partsOf = (path) => String(path || '').toLowerCase().split('/').filter(Boolean);

// The words of a name: "findUserById" -> find, user, by, id; "login-button" -> login, button.
function wordsOf(text) {
  return String(text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && w.length <= 30 && !STOP.has(w) && !/^[0-9]+$/.test(w));
}

export function layerOf(node) {
  const folders = partsOf(node.path).slice(0, -1);
  const base = partsOf(node.path).pop() || '';
  if (folders.some((p) => TEST_PARTS.has(p)) || /(^|[._-])(test|spec)[._-]/.test(base)) return 'test';
  if (node.kind === 'element') return 'screen';
  if (node.kind === 'selector') return 'style';
  if (node.kind === 'route') return 'api';
  if (node.kind === 'table') return 'data';
  if (node.kind === 'heading') return 'docs';
  if (node.language === 'html') return 'screen';
  if (node.language === 'css') return 'style';
  if (node.language === 'markdown') return 'docs';
  // The folder nearest to the file decides.
  for (let i = folders.length - 1; i >= 0; i -= 1) {
    const p = folders[i];
    if (DATA_PARTS.has(p)) return 'data';
    if (SERVER_PARTS.has(p)) return 'server';
    if (CLIENT_PARTS.has(p)) return 'client';
    if (CONFIG_PARTS.has(p)) return 'config';
    if (DOC_PARTS.has(p)) return 'docs';
  }
  if (node.kind === 'key' || node.language === 'json' || node.language === 'yaml') return 'config';
  return 'other';
}

export function tagsOf(node) {
  const tags = [`kind:${node.kind}`];
  if (node.language) tags.push(`language:${node.language}`);
  const slash = node.path.indexOf('/');
  if (slash > 0) tags.push(`folder:${node.path.slice(0, slash)}`);
  tags.push(`layer:${layerOf(node)}`);
  const base = node.path.slice(node.path.lastIndexOf('/') + 1);
  const topics = [];
  for (const w of [...wordsOf(node.name), ...wordsOf(base)]) {
    if (topics.length >= TOPICS_MAX) break;
    if (!topics.includes(w)) topics.push(w);
  }
  for (const w of topics) tags.push(`topic:${w}`);
  return tags;
}

// The frameworks a file names in its imports: the first part of the module text.
export function frameworksOf(reading) {
  const out = [];
  if (!reading || !Array.isArray(reading.refs)) return out;
  for (const r of reading.refs) {
    if (r.kind !== 'import' || typeof r.module !== 'string') continue;
    const text = r.module.toLowerCase();
    if (text.startsWith('.') || text.startsWith('/')) continue;
    for (const part of text.split(/[/.:]+/).filter(Boolean).slice(0, 4)) {
      const word = Object.hasOwn(FRAMEWORKS, part) ? FRAMEWORKS[part] : null;
      if (word && !out.includes(word)) out.push(word);
    }
  }
  return out.sort();
}

export function tagsFor(view, node) {
  const tags = [...node.tags];
  for (const word of frameworksOf(view.reading(node.path))) tags.push(`framework:${word}`);
  return tags;
}

// wanted: [tag]. A tag without a family ("login") stands for "topic:login".
export function hasTags(tags, wanted) {
  for (const w of wanted) {
    const tag = w.includes(':') ? w.toLowerCase() : `topic:${w.toLowerCase()}`;
    if (!tags.includes(tag)) return false;
  }
  return true;
}

setTagger(tagsOf);

// Links inside a language: imports, calls, references, extends.
//
//   resolveFile(view, path, reading) -> [link]          what graph/build.mjs calls
//   explainFile(view, path, reading) -> { links, unresolved }
//                                                       the same links, and the count of the
//                                                       refs that were NOT resolved, by kind
//                                                       (graph/measure.mjs prints them)
//   scopeOf(view, path, reading)     -> { resolve(text, from) }
//                                                       what a name written in this file
//                                                       stands for: "login", "handlers.login"
//                                                       -> { path, qual, line } | null
//                                                       (graph/channels.mjs: the handler of a
//                                                       route, a piece of middleware)
//
// ── THE CONTRACT WITH THE BUILD ──────────────────────────────────────────────
//
//   view      the view of the line at its head (graph/graph.mjs). The nodes, the names, the
//             readings and view.refPaths are complete. THE LINKS ARE NOT: view.out and
//             view.in are never read here.
//   path      the path of the file whose links out are wanted
//   reading   view.reading(path): { language, pieces, refs, keys, problems, state }
//
//   A link: { kind, from, to, how: 'extracted', score: 100, evidence: [{ path, line }], rule }
//     kind      'imports' | 'calls' | 'refers' | 'extends'
//     from      the id of a node OF THIS FILE (the piece the ref stands in; '' is the file)
//     to        the id of a node of the line
//     evidence  at most 3 lines of this file
//   The build adds the 'contains' links itself. A link from a node to itself is never
//   returned (the build would leave it out and count it).
//
// WHAT THE ANSWER FOR A FILE DEPENDS ON (the build resolves a file again only when one of
// these changed, so nothing else may be looked at):
//     - the reading of the file itself;
//     - nodes that carry a name one of its refs names (a called name, an imported name, the
//       whole module text of an import: a C# namespace): looked up by that name, in the
//       file an import names or through view.byName; their kind and their `exported`;
//     - whether a file is there whose path ends in a part of the module text of an import,
//       and which files stand in a folder that a part of a module text names (a Go
//       package, a Java package) or in the folder of the file itself (the other files of
//       its package: only for a name the file names);
//     - the RE-EXPORTS of a file an import names, and of the files those name, FOLLOW_MAX
//       steps at most (JavaScript and TypeScript): `import { a } from './index.js'` where
//       index.js hands `a` on from './impl.js' gives the link to the file index.js (rule
//       "js-import") and the link to the piece impl.js::a (rule "js-import-name"). The
//       build resolves the importing file again when the re-exports of a file on that way
//       change (build.mjs: writeFile and applyTriggers);
//     - whether a go.mod stands above a Go file, and a lib.rs or main.rs above a Rust file.
//   A class two steps up is not followed: a method is looked for in the class itself and
//   in the classes it names after `extends`, not further.
//   LINKS_FORMAT is part of what an index is built with: it goes up when a rule of this
//   file gives other links than before, and every index is then built again.
//
// ── THE RULES (all how: 'extracted', score 100) ──────────────────────────────
//
// <p> is "js" (JavaScript and TypeScript), "py", "html", "css", or the name of the
// language (go, java, csharp, rust, ruby).
//
//   <p>-import        imports   the piece the import stands in -> the FILE the module text
//                               names. js: "./x" and "../x": the path as written, then with
//                               the extensions the language tries, then x/index.*; for
//                               TypeScript "./x.js" also means x.ts. py: relative imports by
//                               their dots; "a.b" from the folder of the file and then from
//                               each folder above it (the nearest wins): a/b.py, then
//                               a/b/__init__.py; `from pkg import mod` where mod is a file of
//                               the package goes to that file. html, css: a path beside the page.
//   <p>-import-name   imports   -> the piece an imported name stands for in that file (js:
//                               only an exported one; `default`: the piece named "default";
//                               a name the file hands on is followed to the file that
//                               defines it: a named re-export first, then `export * from`
//                               when exactly one such file has the name)
//   <p>-reexport      imports   the file -> the piece it hands on (`export { a } from './b.js'`),
//                               followed the same way
//   <p>-call-scope    calls     a bare name -> a piece at the top of the same file
//   <p>-call-import   calls     a bare name bound by an import -> that piece; `ns.name()` where
//                               ns is a whole module -> the piece of that module; py: a name
//                               that came with `from x import *`
//   <p>-call-self     calls     this.name() / self.name() / cls.name() -> the method of the
//                               class the piece stands in, or of a class it extends
//   <p>-call-class    calls     Name.method() where Name is a class of the file or an imported one
//   <p>-call-typed    calls     x.method() where the file says which class x is, on one line:
//                               `const x = new Name(…)`, `this.x = new Name(…)`, `x = Name(…)`
//   html-call-script  calls     onclick="name()" -> the piece of that name at the top of a
//                               script the page loads (only when exactly one script has it)
//   <p>-ref-scope / <p>-ref-import   refers    `new Name`, a JSX component, a decorator
//   <p>-extends       extends   class A extends B -> B, resolved like a bare name or ns.B
//
// THE IMPORTS OF GO, JAVA, C#, RUST AND RUBY (the same rule names with their <p>; one more
// rule, <p>-call-package, for a name of the same package that needs no import):
//   go-import         the file -> EVERY .go file (not _test.go) of the folder the import
//                     path names. The folder is measured from the nearest go.mod above the
//                     file: the path without its first 1, 2, … parts must be a folder below
//                     that go.mod that holds .go files, and exactly one such cut must fit.
//                     A path whose first part has no dot is the standard library: outside.
//                     With no go.mod above the file nothing is resolved.
//   go-call-import    pkg.Name() -> the exported piece Name at the top of one file of that
//                     folder (pkg: the local name of the import, else the last part of its path)
//   go-call-package   a bare name -> a piece at the top of another file of the same folder
//   java-import       `import a.b.C;` -> the file C.java whose folder is a/b (or ends in
//                     /a/b) and that holds the type C: exactly one such file in the line.
//                     `import a.b.*;` -> every .java file of the folder a/b, looked for from
//                     the folder of the file and then from each folder above it.
//   java-import-name  -> the type C; `import static a.b.C.max;` and `import a.b.Outer.Inner;`
//                     -> that member of the type
//   java-call-import, java-call-class   `new C(…)`, a statically imported name, C.method()
//   java-call-package a type of another file of the same folder
//   csharp-import     `using A.B;` -> every file that holds a piece `namespace A.B`
//   csharp-import-name `using X = A.B.C;` -> the piece A.B.C
//   csharp-call-scope / -call-package / -call-import   a bare name -> the piece of that name
//                     in the namespace the ref stands in: in this file, in another file of
//                     that namespace, or in a namespace a `using` names (exactly one)
//   rust-import       `mod auth;` -> auth.rs or auth/mod.rs beside the file (below it for a
//                     file that is not mod.rs, lib.rs or main.rs); `use crate::a::b::c;`,
//                     `use self::…`, `use super::…`, and a path that starts with a module
//                     this file declares -> the file of the last module of the path. The
//                     crate is measured from the nearest lib.rs or main.rs above the file.
//   rust-import-name  -> the piece the last name stands for in that file
//   rust-reexport     the same for `pub use`
//   rust-call-import  a::b::name() and a name bound by `use`
//   ruby-import       `require_relative 'x'` -> x.rb beside the file
//   ruby-call-import, ruby-call-class   a name at the top of a required file; Name.method
//                     (Name.new is the method `initialize`, Name.x a `def self.x`)
// All of them are how: 'extracted', score 100.
//
// WHAT IS NOT RESOLVED, ON PURPOSE (each is counted as unresolved, never guessed):
//   - a module that is not a path of the project: packages, "node:fs", path aliases
//     ("@/x", "~/x"), a path from the web root ("/static/app.js");
//   - Go: the module line of go.mod is not read (a file without a reader has no text in
//     the view), so a package of another module is told from one of the project only by
//     the folder: it is unresolved when no folder below go.mod fits its path. The name of
//     a package is taken to be the name of its folder. A method called on a value.
//   - Java: a type of another module of the project that a `*` import names; the members
//     that `import static a.b.C.*` brings; C#: `using static`, a namespace written as
//     nested blocks, a class in two files (partial); Rust: a name another file hands on
//     with `pub use` (it is not followed), `self` and `super` written inside an inline
//     `mod x { }` or inside a trait or an enum, a path of another crate;
//     Ruby: `require` and `load` (the load path is not in the file), a file that a
//     required file requires;
//   - a call on something whose class the file does not say (`res.json()`, `db.prepare()`),
//     a call of a parameter, of a local name, of a name the language itself brings;
//   - a default import of a file that has no piece named "default" (which piece a file
//     exports as its default is not in a name);
//   - names shared by the plain scripts of a page without an import: a call in a.js of a
//     piece of b.js is resolved only from the page (html-call-script), not from a.js;
//   - Markdown, YAML and JSON refs (the notebook builds on them).
//
// It is a pure function of the view: no time, no order of arrival, nothing kept between
// two calls but what is worked out from the view alone (STANDING, INFOS), which gives the
// same answer as working it out again.

const CODE_KINDS = new Set(['function', 'class', 'method', 'variable', 'type']);
const FAMILY = new Map([
  ['javascript', 'js'],
  ['typescript', 'js'],
  ['python', 'py'],
  ['html', 'html'],
  ['css', 'css'],
]);
// 2: re-exports are followed; Go, Java, C#, Rust and Ruby resolve their imports.
export const LINKS_FORMAT = 2;
// Languages whose imports name packages, namespaces and modules (see the header).
const PACKAGED = new Set(['go', 'java', 'csharp', 'rust', 'ruby']);
// How many files a name is followed through when files hand it on.
const FOLLOW_MAX = 5;
// The files a Rust crate or module starts in, and the folders whose files are crates of
// their own.
const RUST_HEADS = ['mod.rs', 'lib.rs', 'main.rs'];
const RUST_OWN_CRATES = new Set(['bin', 'examples', 'tests', 'benches']);
// A bare call inside a class means a method of that class first.
const IMPLICIT_SELF = new Set(['java', 'csharp', 'ruby']);
const SELF_WORDS = new Map([
  ['js', ['this']],
  ['py', ['self', 'cls']],
  ['java', ['this']],
  ['csharp', ['this']],
  ['ruby', ['self']],
  ['rust', ['self', 'Self']],
]);
const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.json'];
const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
// TypeScript: an import written "./x.js" may name the source file x.ts.
const TS_FOR_JS = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);
const PAGE_EXTENSIONS = [];
const EVIDENCE_MAX = 3;
const UP_MAX = 40;

// A frozen list of files -> (folder + extension -> its files that stand in the folder itself).
const STANDING = new WeakMap();

// WHAT A FILE OFFERS, worked out once for all the files of one view. To find a name of
// the same package (Go, Java: mate) every file looks at the top names of every other file of
// its folder. Worked out again for each file, from a reading the view keeps only for its last
// few files (FILES_KEPT in graph.mjs), a folder of n files cost n x n readings unpacked: the
// links of a project with large folders (vendored copies) took most of a build. The summary
// of a file (infoOf: its top names, its pieces, its re-exports) depends on its reading alone,
// which the view does not change, and no one changes it once made: it is kept per view, for
// the last INFOS_KEPT files asked about (a folder of Go files is linked one file after the
// other), and handed to every file that asks.
const INFOS = new WeakMap();
const INFOS_KEPT = 4096;
function infosOf(view) {
  let m = INFOS.get(view);
  if (!m) {
    m = new Map();
    INFOS.set(view, m);
  }
  return m;
}

const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// "a/b" + "../c/./d" -> "a/c/d"; null when the path leaves the project.
function joinPath(dir, rel) {
  const out = dir ? dir.split('/') : [];
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

const escapeForPattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The scope of one file: what its imports bind, and what a name written in it stands for.
class Scope {
  constructor(view, path, reading) {
    this.view = view;
    this.path = path;
    this.reading = reading;
    this.language = reading.language || '';
    this.p = FAMILY.get(this.language) || this.language || 'file';
    this.dir = dirOf(path);
    this.files = new Map(); // path -> { top, byQual } | null
    this.there = new Map(); // path -> is a file of the line
    this.own = this.infoOf(reading);
    this.files.set(path, this.own);
    this.binds = new Map(); // the qual of a piece ('' the file) -> Map(local name -> binding)
    this.stars = []; // files whose names are all visible here
    this.mates = null; // the other files of the package of this file (Go, Java), when asked
    this.spaces = []; // C#: { ns, files } of every `using A.B;`
    this.folders = new Map(); // folder + extension -> the files that stand in it
    this.nsFiles = new Map(); // C#: namespace -> the files that hold it
    // What each import ref came to: { ref, file | files, piece, pieceFile, outside, named }
    this.imports = [];
    this.typed = new Map(); // "scope\nname" -> { path, piece } | null (said twice, differently)
    this.selfWords = SELF_WORDS.get(this.p) || [];
    this.bindImports();
    this.bindTyped();
  }

  // ── files ──────────────────────────────────────────────────────────────────

  infoOf(reading) {
    const top = new Map();
    const byQual = new Map();
    for (const piece of reading.pieces) {
      if (!byQual.has(piece.qual)) byQual.set(piece.qual, piece);
      if (piece.parent === null && CODE_KINDS.has(piece.kind) && !top.has(piece.name)) top.set(piece.name, piece);
    }
    // What the file hands on from other files (its re-exports), in the order written.
    const re = reading.refs.filter((ref) => ref.kind === 'import' && ref.re === true && typeof ref.module === 'string');
    return { top, byQual, re, language: reading.language || '' };
  }

  info(path) {
    if (this.files.has(path)) return this.files.get(path);
    const kept = infosOf(this.view);
    let got = kept.get(path);
    if (got === undefined) {
      const reading = this.view.reading(path);
      got = reading && reading.state === 'read' ? this.infoOf(reading) : null;
      if (kept.size >= INFOS_KEPT) kept.delete(kept.keys().next().value);
      kept.set(path, got);
    }
    this.files.set(path, got);
    return got;
  }

  exists(path) {
    if (!path) return false;
    let is = this.there.get(path);
    if (is === undefined) {
      is = this.view.idAt(path, '') !== null;
      this.there.set(path, is);
    }
    return is;
  }

  // The piece a name stands for at the top of another file.
  topOf(path, name, needExported) {
    const info = this.info(path);
    const piece = info ? info.top.get(name) : undefined;
    if (!piece || (needExported && !piece.exported)) return null;
    return piece;
  }

  memberOf(path, classQual, name) {
    const info = this.info(path);
    let piece = info ? info.byQual.get(`${classQual}.${name}`) : undefined;
    if (!piece && info && info.language === 'ruby') {
      // Name.x is a `def self.x`; Name.new runs the method `initialize`.
      piece = info.byQual.get(`${classQual}.self.${name}`) || (name === 'new' ? info.byQual.get(`${classQual}.initialize`) : undefined);
    }
    return piece && CODE_KINDS.has(piece.kind) ? piece : null;
  }

  // The piece a name stands for in a file as another file sees it: a piece at its top, or
  // a piece the file hands on from another file (JavaScript and TypeScript: a named
  // re-export first; then `export * from`, when exactly one such file has the name).
  // -> { path, piece } | null
  handed(path, name, needExported, steps = 0) {
    const piece = this.topOf(path, name, needExported);
    if (piece) return { path, piece };
    const info = this.info(path);
    if (!info || !info.re.length || steps >= FOLLOW_MAX || FAMILY.get(info.language) !== 'js') return null;
    const extensions = info.language === 'typescript' ? TS_EXTENSIONS : JS_EXTENSIONS;
    const fileOf = (ref) => {
      const got = this.pathModule(ref.module, extensions, false, dirOf(path), info.language);
      return got && got.file ? got.file : null;
    };
    for (const ref of info.re) {
      if (ref.name === '*' || ref.name === '' || (ref.as || ref.name) !== name) continue;
      const file = fileOf(ref);
      return file ? this.handed(file, ref.name, needExported, steps + 1) : null;
    }
    // `export * from` never hands on the default.
    if (name === 'default') return null;
    let found = null;
    for (const ref of info.re) {
      if (ref.name !== '*' || ref.as) continue;
      const file = fileOf(ref);
      const hit = file ? this.handed(file, name, needExported, steps + 1) : null;
      if (!hit) continue;
      if (found && (found.path !== hit.path || found.piece.qual !== hit.piece.qual)) return null; // two files have it: not guessed
      found = hit;
    }
    return found;
  }

  // The files that stand in a folder itself (not below it) and end in `ext`.
  filesIn(dir, ext) {
    const key = `${dir}\n${ext}`;
    let list = this.folders.get(key);
    if (!list) {
      const all = this.view.files(dir);
      // A view that lists each folder once (the link pass of a build) gives the same frozen
      // list each time: its files that stand in the folder itself are then sorted out once.
      const kept = Object.isFrozen(all) ? STANDING.get(all) : undefined;
      list = kept && kept.has(key) ? kept.get(key) : all.filter((p) => dirOf(p) === dir && p.endsWith(ext));
      if (Object.isFrozen(all)) {
        if (!kept) STANDING.set(all, new Map([[key, list]]));
        else kept.set(key, list);
      }
      this.folders.set(key, list);
    }
    return list;
  }

  // The piece a name stands for at the top of one of these files; null when two have it.
  inFiles(files, name, needExported) {
    let found = null;
    for (const file of files) {
      const piece = this.topOf(file, name, needExported);
      if (!piece || piece.kind === 'method') continue;
      if (found) return null; // two files have it: not guessed
      found = { path: file, piece };
    }
    return found;
  }

  // The folder of the nearest file of that name above this file (or beside it), or null.
  rootAbove(names) {
    let base = this.dir;
    for (let k = 0; k < UP_MAX; k++) {
      for (const name of names) if (this.exists(base ? `${base}/${name}` : name)) return base;
      if (base === '') return null;
      base = dirOf(base);
    }
    return null;
  }

  // ── the file a module text names ───────────────────────────────────────────
  // -> { file } | { folder } (a Python package with no __init__.py) | { outside: true } | null

  pathModule(module, extensions, loose, dir = this.dir, language = this.language) {
    let m = module;
    if (loose) {
      const cut = m.search(/[?#]/);
      if (cut >= 0) m = m.slice(0, cut);
      if (m === '' || m.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(m)) return { outside: true };
    } else if (!(m === '.' || m === '..' || m.startsWith('./') || m.startsWith('../'))) return { outside: true };
    const base = joinPath(dir, m);
    if (base === null) return null;
    const asFolder = m.endsWith('/') || m === '.' || m === '..';
    if (!asFolder && base !== '') {
      if (this.exists(base)) return { file: base };
      for (const ext of extensions) if (this.exists(base + ext)) return { file: base + ext };
      if (language === 'typescript') {
        const dot = base.lastIndexOf('.');
        const swaps = dot > base.lastIndexOf('/') ? TS_FOR_JS.get(base.slice(dot)) : undefined;
        for (const ext of swaps || []) if (this.exists(base.slice(0, dot) + ext)) return { file: base.slice(0, dot) + ext };
      }
    }
    for (const ext of extensions) {
      const index = base === '' ? `index${ext}` : `${base}/index${ext}`;
      if (this.exists(index)) return { file: index };
    }
    return null;
  }

  pythonAt(base, parts) {
    const p = [...(base ? base.split('/') : []), ...parts].join('/');
    if (parts.length && this.exists(`${p}.py`)) return { file: `${p}.py` };
    const init = p ? `${p}/__init__.py` : '__init__.py';
    if (this.exists(init)) return { file: init, folder: p };
    return null;
  }

  pythonModule(module) {
    const dots = /^\.*/.exec(module)[0].length;
    const rest = module.slice(dots);
    const parts = rest ? rest.split('.') : [];
    if (parts.some((part) => part === '')) return null;
    if (dots > 0) {
      let base = this.dir;
      for (let k = 1; k < dots; k++) {
        if (base === '') return null;
        base = dirOf(base);
      }
      // A package with no __init__.py is still the folder its files stand in.
      return this.pythonAt(base, parts) || (parts.length === 0 ? { folder: base } : null);
    }
    if (!parts.length) return null;
    let base = this.dir;
    for (let k = 0; k < UP_MAX; k++) {
      const hit = this.pythonAt(base, parts);
      if (hit) return hit;
      if (base === '') break;
      base = dirOf(base);
    }
    return { outside: true };
  }

  moduleOf(module) {
    if (typeof module !== 'string' || module === '') return null;
    if (this.p === 'js') return this.pathModule(module, this.language === 'typescript' ? TS_EXTENSIONS : JS_EXTENSIONS, false);
    if (this.p === 'py') return this.pythonModule(module);
    if (this.p === 'html' || this.p === 'css') return this.pathModule(module, PAGE_EXTENSIONS, true);
    return { outside: true };
  }

  // ── what the imports bind ──────────────────────────────────────────────────

  bind(scope, name, binding) {
    if (!name) return;
    let m = this.binds.get(scope);
    if (!m) {
      m = new Map();
      this.binds.set(scope, m);
    }
    if (!m.has(name)) m.set(name, binding);
  }

  bindImports() {
    if (this.language === 'go') return this.bindGo();
    if (this.language === 'java') return this.bindJava();
    if (this.language === 'csharp') return this.bindCsharp();
    if (this.language === 'rust') return this.bindRust();
    if (this.language === 'ruby') return this.bindRuby();
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'import') continue;
      const scope = this.own.byQual.has(ref.from) ? ref.from : '';
      const local = ref.as || (ref.name !== '*' && ref.name !== '' ? ref.name : null);
      const got = this.moduleOf(ref.module);
      const done = { ref, file: null, piece: null, outside: Boolean(got && got.outside), named: ref.name !== '*' && ref.name !== '' };
      this.imports.push(done);
      const named = done.named;
      if (this.p === 'py' && named) {
        // `from pkg import name`: a piece of the package, or a file of it.
        const piece = got && got.file ? this.topOf(got.file, ref.name, false) : null;
        if (piece) {
          done.file = got.file;
          done.piece = piece;
          this.bind(scope, local, { t: 'piece', path: got.file, piece });
          continue;
        }
        const sub = this.moduleOf(ref.module.endsWith('.') ? `${ref.module}${ref.name}` : `${ref.module}.${ref.name}`);
        if (sub && sub.file) {
          done.file = sub.file;
          done.named = false;
          this.bind(scope, local, { t: 'ns', path: sub.file });
          continue;
        }
        // The package is there and the name is no piece of it; or nothing is there: a
        // module written without dots is then one from outside the project.
        if (got && got.file) done.file = got.file;
        else done.outside = !ref.module.startsWith('.');
        this.bind(scope, local, { t: 'none' });
        continue;
      }
      if (!got || !got.file) {
        if (!ref.re && local) this.bind(scope, local, { t: 'none' });
        continue;
      }
      done.file = got.file;
      if (named) {
        // The piece may stand in a file further on, when this one only hands it on.
        const hit = this.handed(got.file, ref.name, this.p === 'js');
        if (hit) {
          done.piece = hit.piece;
          done.pieceFile = hit.path;
        }
        if (!ref.re) this.bind(scope, local, hit ? { t: 'piece', path: hit.path, piece: hit.piece } : { t: 'none' });
      } else if (ref.name === '*' && ref.as) {
        if (!ref.re) this.bind(scope, ref.as, { t: 'ns', path: got.file });
      } else if (ref.name === '*' && !ref.re && (this.p === 'py' || this.p === 'html')) this.stars.push(got.file);
    }
  }

  newImport(ref) {
    const done = { ref, file: null, files: null, piece: null, pieceFile: null, outside: false, named: false };
    this.imports.push(done);
    return done;
  }

  scopeOfRef(ref) {
    return this.own.byQual.has(ref.from) ? ref.from : '';
  }

  // ── Go: an import path names a folder ──────────────────────────────────────

  goFiles(dir) {
    return this.filesIn(dir, '.go').filter((p) => !p.endsWith('_test.go'));
  }

  bindGo() {
    const root = this.rootAbove(['go.mod']);
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'import') continue;
      const done = this.newImport(ref);
      const parts = typeof ref.module === 'string' ? ref.module.split('/') : [];
      if (!parts.length || parts.some((part) => part === '')) continue;
      // No go.mod above the file: nothing to measure from. A first part without a dot is
      // the standard library.
      if (root === null || !parts[0].includes('.')) {
        done.outside = true;
        continue;
      }
      const fits = [];
      for (let k = 1; k < parts.length; k++) {
        const files = this.goFiles([...(root ? [root] : []), ...parts.slice(k)].join('/'));
        if (files.length) fits.push(files);
      }
      if (fits.length !== 1) {
        // No folder: a package of another module. Two folders fit: not guessed.
        done.outside = fits.length === 0;
        continue;
      }
      done.files = fits[0];
      if (ref.name === '') continue; // `_ "x"` names nothing
      this.bind('', ref.as || parts[parts.length - 1], { t: 'pkg', files: fits[0] });
    }
  }

  // ── Java: a dotted name is a file by its type and its package ──────────────

  // The file T.java in a folder that is (or ends in) the package, with the type T at its
  // top: exactly one in the line. -> { path, piece } | null
  javaType(pkg, name) {
    if (!pkg || !name) return null;
    const tail = `${pkg.split('.').join('/')}/${name}.java`;
    let path = null;
    for (const n of this.view.byName(name)) {
      if (n.name !== name || n.qual !== name || (n.kind !== 'class' && n.kind !== 'type')) continue;
      if (n.path !== tail && !n.path.endsWith(`/${tail}`)) continue;
      if (path !== null && path !== n.path) return null; // two files fit: not guessed
      path = n.path;
    }
    const piece = path === null ? null : this.topOf(path, name, false);
    return piece ? { path, piece } : null;
  }

  // The folder `rel`, looked for from the folder of this file and then from each folder
  // above it, that holds a file with that extension.
  folderAbove(rel, ext) {
    let base = this.dir;
    for (let k = 0; k < UP_MAX; k++) {
      const dir = base ? `${base}/${rel}` : rel;
      if (this.filesIn(dir, ext).length) return dir;
      if (base === '') return null;
      base = dirOf(base);
    }
    return null;
  }

  bindJava() {
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'import') continue;
      const done = this.newImport(ref);
      const mod = typeof ref.module === 'string' ? ref.module : '';
      if (!mod || !ref.name) continue;
      if (ref.name === '*') {
        const dir = this.folderAbove(mod.split('.').join('/'), '.java');
        if (dir === null) {
          done.outside = true;
          continue;
        }
        done.files = this.filesIn(dir, '.java').filter((p) => p !== this.path);
        for (const file of done.files) this.stars.push(file);
        continue;
      }
      done.named = true;
      let hit = this.javaType(mod, ref.name);
      if (!hit) {
        // A member of a type: `import static a.b.C.max;`, `import a.b.Outer.Inner;`.
        const cut = mod.lastIndexOf('.');
        const outer = cut < 0 ? null : this.javaType(mod.slice(0, cut), mod.slice(cut + 1));
        if (outer) {
          done.file = outer.path;
          const piece = this.memberOf(outer.path, outer.piece.qual, ref.name);
          if (piece) hit = { path: outer.path, piece };
        } else done.outside = true;
      }
      if (hit) {
        done.file = hit.path;
        done.piece = hit.piece;
      }
      this.bind('', ref.name, hit ? { t: 'piece', path: hit.path, piece: hit.piece } : { t: 'none' });
    }
  }

  // ── C#: a namespace is the files that hold it ──────────────────────────────

  spaceFiles(ns) {
    let files = this.nsFiles.get(ns);
    if (!files) {
      const seen = new Set();
      for (const n of this.view.byName(ns)) if (n.name === ns && n.qual === ns && n.kind === 'type' && n.language === 'csharp') seen.add(n.path);
      files = [...seen].sort();
      this.nsFiles.set(ns, files);
    }
    return files;
  }

  // The piece `ns.name` in one of these files; null when two have it (a partial class).
  inSpace(ns, files, name) {
    let found = null;
    for (const file of files) {
      const info = this.info(file);
      const piece = info ? info.byQual.get(`${ns}.${name}`) : undefined;
      if (!piece || !CODE_KINDS.has(piece.kind)) continue;
      if (found) return null;
      found = { path: file, piece };
    }
    return found;
  }

  bindCsharp() {
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'import') continue;
      const done = this.newImport(ref);
      const ns = typeof ref.module === 'string' ? ref.module : '';
      const files = ns ? this.spaceFiles(ns) : [];
      if (ref.name === '*') {
        if (!files.length) {
          done.outside = true;
          continue;
        }
        done.files = files.filter((p) => p !== this.path);
        this.spaces.push({ ns, files });
        continue;
      }
      // using X = A.B.C;
      done.named = true;
      const hit = files.length ? this.inSpace(ns, files, ref.name) : null;
      if (hit) {
        done.file = hit.path;
        done.piece = hit.piece;
      } else if (files.length) done.files = files.filter((p) => p !== this.path);
      else done.outside = true;
      this.bind(this.scopeOfRef(ref), ref.as || ref.name, hit ? { t: 'piece', path: hit.path, piece: hit.piece } : { t: 'none' });
    }
  }

  // The namespace a piece of this file stands in: the outermost piece around it, when
  // that is a 'type' (a namespace is one). '' when it stands in none.
  spaceOf(from) {
    let q = this.own.byQual.has(from) ? from : '';
    let top = null;
    for (let k = 0; k < UP_MAX && q; k++) {
      top = this.own.byQual.get(q);
      if (!top) return '';
      q = top.parent || '';
    }
    return top && top.kind === 'type' ? top.qual : '';
  }

  // A bare name in C#: in the namespace of the ref (this file, then its other files),
  // then in the namespaces the file is `using`.
  csharpName(name, from) {
    const ns = this.spaceOf(from);
    if (ns) {
      const own = this.own.byQual.get(`${ns}.${name}`);
      if (own && CODE_KINDS.has(own.kind)) return this.hit(this.path, own, 'scope');
      const mate = this.inSpace(ns, this.spaceFiles(ns).filter((p) => p !== this.path), name);
      if (mate) return this.hit(mate.path, mate.piece, 'package');
    }
    let found = null;
    for (const space of this.spaces) {
      const hit = this.inSpace(space.ns, space.files, name);
      if (!hit) continue;
      if (found && (found.path !== hit.path || found.piece.qual !== hit.piece.qual)) return null; // two namespaces have it
      found = hit;
    }
    return found ? this.hit(found.path, found.piece, found.path === this.path ? 'scope' : 'import') : null;
  }

  // ── Rust: `mod` and `use` paths are files ──────────────────────────────────

  // Is the file the start of a crate: lib.rs, main.rs, or a file of bin/, examples/, …
  rustHead(path) {
    const base = path.slice(path.lastIndexOf('/') + 1);
    if (base === 'lib.rs' || base === 'main.rs') return true;
    const dir = dirOf(path);
    const folder = dir.slice(dir.lastIndexOf('/') + 1);
    return RUST_OWN_CRATES.has(folder) && base !== 'mod.rs' && !this.exists(`${dir}/lib.rs`) && !this.exists(`${dir}/main.rs`);
  }

  // The folder the child modules of a file stand in.
  rustKids(path) {
    const base = path.slice(path.lastIndexOf('/') + 1);
    const dir = dirOf(path);
    if (RUST_HEADS.includes(base) || this.rustHead(path)) return dir;
    const stem = base.endsWith('.rs') ? base.slice(0, -3) : base;
    return dir ? `${dir}/${stem}` : stem;
  }

  // The module whose children stand in a folder: { dir, files } (lib.rs and main.rs may
  // both stand there), or null.
  rustModuleAt(dir) {
    const files = RUST_HEADS.map((name) => (dir ? `${dir}/${name}` : name)).filter((p) => this.exists(p));
    if (dir && this.exists(`${dir}.rs`)) files.push(`${dir}.rs`);
    return files.length ? { dir, files } : null;
  }

  rustChild(dir, name) {
    const flat = dir ? `${dir}/${name}.rs` : `${name}.rs`;
    if (this.exists(flat)) return flat;
    const deep = dir ? `${dir}/${name}/mod.rs` : `${name}/mod.rs`;
    return this.exists(deep) ? deep : null;
  }

  // Cross-crate Cargo workspace lookup: `orchard_core::...` -> `orchard-core/src/lib.rs`
  // or `crates/orchard-core/src/lib.rs` (also checks literal name and main.rs).
  rustWorkspaceCrate(name) {
    const hyphen = name.replace(/_/g, '-');
    const bases = hyphen === name ? [name] : [hyphen, name];
    for (const crateName of bases) {
      for (const dir of [`${crateName}/src`, `crates/${crateName}/src`]) {
        const mod = this.rustModuleAt(dir);
        if (mod) return mod;
      }
    }
    return null;
  }

  // Does the ref stand in an inline module (or another 'type' piece)? `self` and `super`
  // are then not the file, and are not resolved.
  rustInline(from) {
    let q = this.own.byQual.has(from) ? from : '';
    for (let k = 0; k < UP_MAX && q; k++) {
      const piece = this.own.byQual.get(q);
      if (!piece) return false;
      if (piece.kind === 'type') return true;
      q = piece.parent || '';
    }
    return false;
  }

  // What a path stands for: a::b::c.
  //   -> { file, piece }   a piece of a file
  //      { file }          a module that is a file
  //      { outside: true } the path starts with a name this file does not know (a crate)
  //      null              not resolved
  rustPath(parts, from) {
    if (!parts.length || parts.some((part) => typeof part !== 'string' || part === '')) return null;
    let cur = null; // { dir, files } a module | { file, piece } a piece
    let i = 0;
    const first = parts[0];
    if (first === 'crate') {
      if (this.rustHead(this.path)) cur = { dir: this.dir, files: [this.path] };
      else {
        const root = this.rootAbove(['lib.rs', 'main.rs']);
        cur = root === null ? null : this.rustModuleAt(root);
      }
      i = 1;
    } else if (first === 'self' || first === 'super') {
      if (this.rustInline(from)) return null;
      cur = { dir: this.rustKids(this.path), files: [this.path] };
      i = first === 'self' ? 1 : 0;
      while (cur && parts[i] === 'super') {
        // One module up: the module whose children stand where this one stands.
        const file = cur.files[0];
        if (cur.files.length !== 1 || this.rustHead(file)) return null;
        const here = dirOf(file);
        const isMod = file.slice(file.lastIndexOf('/') + 1) === 'mod.rs';
        if (isMod && here === '') return null;
        cur = this.rustModuleAt(isMod ? dirOf(here) : here);
        i += 1;
      }
    } else {
      const b = this.binding(first, from);
      const top = b ? null : this.own.top.get(first);
      if (b && b.t === 'ns') cur = { dir: this.rustKids(b.path), files: [b.path] };
      else if (b && b.t === 'piece') cur = { file: b.path, piece: b.piece };
      else if (b) return null;
      else if (top) cur = { file: this.path, piece: top };
      else {
        const seen = this.star(first);
        if (seen) cur = { file: seen.path, piece: this.info(seen.path).byQual.get(seen.qual) };
        else {
          const ws = this.rustWorkspaceCrate(first);
          if (!ws) return { outside: true };
          cur = ws;
        }
      }
      i = 1;
    }
    if (!cur) return null;
    for (; i < parts.length; i++) {
      const seg = parts[i];
      if (cur.piece) {
        const info = this.info(cur.file);
        const piece = info ? info.byQual.get(`${cur.piece.qual}.${seg}`) : undefined;
        if (!piece) return null;
        cur = { file: cur.file, piece };
        continue;
      }
      const child = this.rustChild(cur.dir, seg);
      if (child) {
        cur = { dir: this.rustKids(child), files: [child] };
        continue;
      }
      let found = null;
      for (const file of cur.files) {
        const info = this.info(file);
        const piece = info ? info.byQual.get(seg) : undefined;
        if (!piece) continue;
        if (found) return null; // lib.rs and main.rs both have it: not guessed
        found = { file, piece };
      }
      if (!found) return null;
      cur = found;
    }
    if (cur.piece) return { file: cur.file, piece: cur.piece };
    return cur.files.length === 1 ? { file: cur.files[0] } : null;
  }

  bindRust() {
    const imports = this.reading.refs.filter((ref) => ref.kind === 'import');
    // `mod auth;` first: a `use` may start with a module the file declares further down.
    for (const ref of imports) {
      if (ref.module !== 'self') continue;
      const done = this.newImport(ref);
      const scope = this.scopeOfRef(ref);
      const inner = scope ? scope.split('.') : [];
      const file = this.rustChild([this.rustKids(this.path), ...inner].filter(Boolean).join('/'), ref.name);
      if (!file) continue;
      done.file = file;
      this.bind(scope, ref.name, { t: 'ns', path: file });
    }
    for (const ref of imports) {
      if (ref.module === 'self') continue;
      const done = this.newImport(ref);
      const scope = this.scopeOfRef(ref);
      const segs = typeof ref.module === 'string' && ref.module !== '' ? ref.module.split('::') : [];
      const star = ref.name === '*';
      const got = ref.name ? this.rustPath(star ? segs : [...segs, ref.name], ref.from) : null;
      const local = star ? null : ref.as || ref.name;
      if (!got || got.outside) {
        done.outside = Boolean(got && got.outside);
        if (local) this.bind(scope, local, { t: 'none' });
        continue;
      }
      done.file = got.file;
      if (star) {
        if (!got.piece) this.stars.push(got.file);
        continue;
      }
      if (got.piece) {
        done.named = true;
        done.piece = got.piece;
        this.bind(scope, local, { t: 'piece', path: got.file, piece: got.piece });
      } else this.bind(scope, local, { t: 'ns', path: got.file });
    }
  }

  // ── Ruby: require_relative names a file ────────────────────────────────────

  bindRuby() {
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'import') continue;
      const done = this.newImport(ref);
      const m = typeof ref.module === 'string' ? ref.module : '';
      // Only require_relative is measured from the file; `require` and `load` are not.
      if (ref.name !== '*' || !(m.startsWith('./') || m.startsWith('../')) || !/\brequire_relative\b/.test(ref.text || '')) {
        done.outside = true;
        continue;
      }
      const base = joinPath(this.dir, m);
      if (base === null || base === '') continue;
      const file = base.endsWith('.rb') ? base : `${base}.rb`;
      if (!this.exists(file) || file === this.path) continue;
      done.file = file;
      this.stars.push(file);
    }
  }

  // ── names of the package and of the files that are visible whole ───────────

  // A name of another file of the same package (Go, Java): it needs no import.
  mate(name) {
    if (this.mates === null) {
      const all = this.language === 'go' ? this.goFiles(this.dir) : this.language === 'java' ? this.filesIn(this.dir, '.java') : [];
      this.mates = all.filter((p) => p !== this.path);
    }
    const hit = this.mates.length ? this.inFiles(this.mates, name, false) : null;
    return hit ? this.hit(hit.path, hit.piece, 'package') : null;
  }

  // A name of a file whose names are all visible here (`from x import *`, a required file).
  star(name) {
    let found = null;
    for (const file of this.stars) {
      let piece = this.topOf(file, name, this.p === 'py');
      if (!piece && this.language === 'ruby' && name.includes('::')) {
        // A::B written out: the class B in the module A of that file.
        const info = this.info(file);
        const inner = info ? info.byQual.get(name.split('::').join('.')) : undefined;
        piece = inner && CODE_KINDS.has(inner.kind) ? inner : null;
      }
      if (!piece) continue;
      if (found && found.path !== file) return null; // two files have it: not guessed
      found = this.hit(file, piece, 'star');
    }
    return found;
  }

  // ── names ──────────────────────────────────────────────────────────────────

  parentOf(qual) {
    const piece = this.own.byQual.get(qual);
    return piece && piece.parent ? piece.parent : '';
  }

  classOf(from) {
    let q = from;
    for (let k = 0; k < UP_MAX && q; k++) {
      const piece = this.own.byQual.get(q);
      if (!piece) return null;
      if (piece.kind === 'class' || piece.kind === 'type') return piece.qual;
      q = piece.parent || '';
    }
    return null;
  }

  binding(name, from) {
    let q = this.own.byQual.has(from) ? from : '';
    for (let k = 0; k < UP_MAX; k++) {
      const m = this.binds.get(q);
      if (m && m.has(name)) return m.get(name);
      if (q === '') return null;
      q = this.parentOf(q);
    }
    return null;
  }

  hit(path, piece, via) {
    return { path, qual: piece.qual, kind: piece.kind, line: piece.line, via };
  }

  // A bare name.
  bare(name, from) {
    if (IMPLICIT_SELF.has(this.language)) {
      const cls = this.classOf(from);
      const own = cls ? this.memberOf(this.path, cls, name) : null;
      if (own) return this.hit(this.path, own, 'self');
    }
    if (this.language === 'csharp') {
      const spaced = this.csharpName(name, from);
      if (spaced) return spaced;
    }
    const top = this.own.top.get(name);
    if (top) return this.hit(this.path, top, 'scope');
    const b = this.binding(name, from);
    if (b) {
      if (b.t === 'piece') return this.hit(b.path, b.piece, 'import');
      if (b.t === 'ns') {
        // A whole module that is called: the piece it exports as itself.
        const whole = this.handed(b.path, 'default', this.p === 'js');
        return whole ? this.hit(whole.path, whole.piece, 'import') : null;
      }
      return null;
    }
    return this.mate(name) || this.star(name);
  }

  // A name that needs no import and is no piece at the top of this file (the five
  // languages with packages): of the namespace, of the package, of a file visible whole.
  visible(name, from) {
    if (!PACKAGED.has(this.language)) return null;
    return (this.language === 'csharp' ? this.csharpName(name, from) : null) || this.mate(name) || this.star(name);
  }

  // The classes a class of this file names after `extends`.
  basesOf(classQual) {
    const out = [];
    for (const ref of this.reading.refs) {
      if (ref.kind !== 'extends' || ref.from !== classQual) continue;
      const base = this.named(ref.name, ref.on, classQual);
      if (base && base.kind === 'class') out.push(base);
    }
    return out;
  }

  inClass(classQual, name, ownToo) {
    if (ownToo) {
      const own = this.memberOf(this.path, classQual, name);
      if (own) return this.hit(this.path, own, 'self');
    }
    for (const base of this.basesOf(classQual)) {
      const piece = this.memberOf(base.path, base.qual, name);
      if (piece) return this.hit(base.path, piece, 'self');
    }
    return null;
  }

  // name written after a receiver: on.name
  member(name, on, from) {
    const cls = this.classOf(from);
    if (this.selfWords.includes(on)) return cls ? this.inClass(cls, name, true) : null;
    if (on === 'super' || on === 'super()') return cls ? this.inClass(cls, name, false) : null;
    if (this.language === 'rust' && on.includes('::')) {
      // a::b::name(): the path as a `use` would read it.
      const got = this.rustPath([...on.split('::'), name], from);
      return got && got.piece ? this.hit(got.file, got.piece, got.file === this.path ? 'class' : 'import') : null;
    }
    const b = this.binding(on, from);
    if (b) {
      if (b.t === 'ns') {
        const got = this.handed(b.path, name, this.p === 'js');
        return got ? this.hit(got.path, got.piece, 'import') : null;
      }
      if (b.t === 'pkg') {
        // Go: pkg.Name is the exported piece Name of one file of the package.
        const got = this.inFiles(b.files, name, true);
        return got ? this.hit(got.path, got.piece, 'import') : null;
      }
      if (b.t === 'piece' && b.piece.kind === 'class') {
        const piece = this.memberOf(b.path, b.piece.qual, name);
        return piece ? this.hit(b.path, piece, 'class') : null;
      }
      return null;
    }
    const top = this.own.top.get(on);
    if (top) {
      if (top.kind !== 'class') return null;
      const piece = this.memberOf(this.path, top.qual, name);
      return piece ? this.hit(this.path, piece, 'class') : null;
    }
    const known = this.typedOf(on, from);
    if (known) {
      const piece = this.memberOf(known.path, known.piece.qual, name);
      return piece ? this.hit(known.path, piece, 'typed') : null;
    }
    const seen = this.visible(on, from);
    if (seen && (seen.kind === 'class' || seen.kind === 'type')) {
      const piece = this.memberOf(seen.path, seen.qual, name);
      return piece ? this.hit(seen.path, piece, 'class') : null;
    }
    return null;
  }

  named(name, on, from) {
    if (typeof name !== 'string' || name === '') return null;
    return on === null || on === undefined ? this.bare(name, from) : this.member(name, on, from);
  }

  // What a name written in this file stands for: "login", "handlers.login".
  resolve(text, from = '') {
    if (typeof text !== 'string' || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(text)) return null;
    const cut = text.lastIndexOf('.');
    const got = cut < 0 ? this.bare(text, from) : this.member(text.slice(cut + 1), text.slice(0, cut), from);
    return got && CODE_KINDS.has(got.kind) ? got : null;
  }

  // ── a name whose class the file says ───────────────────────────────────────

  typedKey(name, from) {
    for (const word of this.selfWords) {
      if (name.startsWith(`${word}.`)) {
        const cls = this.classOf(from);
        return cls ? `${cls}\n${name}` : null;
      }
    }
    return `${this.own.byQual.has(from) ? from : ''}\n${name}`;
  }

  typedOf(on, from) {
    const key = this.typedKey(on, from);
    const own = key ? this.typed.get(key) : undefined;
    if (own !== undefined) return own;
    return from !== '' && !on.includes('.') ? this.typed.get(`\n${on}`) || null : null;
  }

  // `const x = new Name(…)`, `this.x = new Name(…)` (js); `x = Name(…)`, `self.x = Name(…)`
  // (py): the line itself says which class x is. Only a line that starts with it counts.
  bindTyped() {
    if (this.p !== 'js' && this.p !== 'py') return;
    for (const ref of this.reading.refs) {
      if (ref.kind !== (this.p === 'js' ? 'ref' : 'call') || !ref.text) continue;
      const target = this.named(ref.name, ref.on, ref.from);
      if (!target || target.kind !== 'class') continue;
      const cls = escapeForPattern(ref.name);
      const pattern =
        this.p === 'js'
          ? new RegExp(`^(?:export\\s+)?(?:(?:const|let|var)\\s+)?((?:this\\.)?[A-Za-z_$][\\w$]*)\\s*(?::\\s*[\\w$.<>\\[\\], |]+)?=\\s*(?:await\\s+)?new\\s+(?:[\\w$]+\\.)*${cls}\\b`)
          : new RegExp(`^((?:self\\.)?[A-Za-z_]\\w*)\\s*(?::\\s*[\\w.\\[\\], |]+)?=\\s*(?:await\\s+)?(?:\\w+\\.)*${cls}\\(`);
      const m = pattern.exec(ref.text);
      if (!m) continue;
      const key = this.typedKey(m[1], ref.from);
      if (!key) continue;
      const piece = this.info(target.path).byQual.get(target.qual);
      const before = this.typed.get(key);
      if (before === undefined) this.typed.set(key, { path: target.path, piece });
      else if (before && (before.path !== target.path || before.piece.qual !== target.qual)) this.typed.set(key, null);
    }
  }
}

// The scope of a file, for the code that resolves a name written in it.
export function scopeOf(view, path, reading) {
  const scope = new Scope(view, path, reading);
  return { resolve: (text, from = '') => scope.resolve(text, from) };
}

const LINK_KIND = new Map([
  ['call', 'calls'],
  ['ref', 'refers'],
  ['extends', 'extends'],
]);

function ruleOf(p, kind, via) {
  if (kind === 'extends') return `${p}-extends`;
  if (kind === 'ref') return via === 'scope' || via === 'self' ? `${p}-ref-scope` : `${p}-ref-import`;
  if (via === 'star') return p === 'html' ? 'html-call-script' : `${p}-call-import`;
  return `${p}-call-${via}`;
}

// The links out of one file, and the count of what was not resolved.
//   unresolved: { import, 'import-outside', 'import-name', call, 'call-member', ref, extends }
//     import          a module text that looks like a path of the project and names no file
//     import-outside  a module that is not of the project (a package)
//     import-name     the file is there, the imported name is no piece of it
//     call            a bare name that is no piece of the file and no import
//     call-member     a call on a receiver whose class the file does not say
export function explainFile(view, path, reading) {
  const unresolved = { import: 0, 'import-outside': 0, 'import-name': 0, call: 0, 'call-member': 0, ref: 0, extends: 0 };
  const language = reading && reading.language;
  if (!reading || reading.state !== 'read' || !language || !(FAMILY.has(language) || PACKAGED.has(language))) return { links: [], unresolved };
  const scope = new Scope(view, path, reading);
  const p = scope.p;
  const fileId = view.idAt(path, '');
  const made = new Map();
  const add = (kind, fromQual, toPath, toQual, rule, line) => {
    const from = view.idAt(path, fromQual) || fileId;
    const to = view.idAt(toPath, toQual);
    if (!from || !to || from === to) return;
    const key = `${kind}\n${from}\n${to}\n${rule}`;
    let link = made.get(key);
    if (!link) {
      link = { kind, from, to, how: 'extracted', score: 100, evidence: [], rule };
      made.set(key, link);
    }
    if (link.evidence.length < EVIDENCE_MAX && !link.evidence.some((e) => e.line === line)) link.evidence.push({ path, line });
  };

  for (const done of scope.imports) {
    const { ref } = done;
    // One file, or the files of a package or a namespace.
    const files = done.files || (done.file ? [done.file] : []);
    if (!files.length) {
      if (done.outside) unresolved['import-outside'] += 1;
      else unresolved.import += 1;
      continue;
    }
    for (const file of files) add('imports', ref.from, file, '', `${p}-import`, ref.line);
    if (!done.named) continue;
    // The piece may stand in another file than the one the import names (a re-export).
    if (done.piece) add('imports', ref.from, done.pieceFile || done.file, done.piece.qual, ref.re ? `${p}-reexport` : `${p}-import-name`, ref.line);
    else unresolved['import-name'] += 1;
  }

  // CSS has imports only: what var(--x) names is a key of a style sheet, not a piece of code.
  if (p !== 'css') {
    for (const ref of reading.refs) {
      const kind = LINK_KIND.get(ref.kind);
      if (!kind) continue;
      const target = scope.named(ref.name, ref.on, ref.from);
      if (!target || !CODE_KINDS.has(target.kind)) {
        if (ref.kind === 'call') unresolved[ref.on === null ? 'call' : 'call-member'] += 1;
        else unresolved[ref.kind] += 1;
        continue;
      }
      add(kind, ref.from, target.path, target.qual, ruleOf(p, ref.kind, target.via), ref.line);
    }
  }
  return { links: [...made.values()], unresolved };
}

export function resolveFile(view, path, reading) {
  return explainFile(view, path, reading).links;
}

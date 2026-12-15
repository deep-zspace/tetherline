/* Tetherline syntax highlighter: a small, dependency-free tokenizer for the languages that show up in
 * Claude Code sessions. It returns HTML-escaped markup with <span class="tk-…"> tokens:
 *   tk-c comment · tk-s string · tk-n number · tk-k keyword · tk-t type/builtin · tk-l literal
 *   tk-f function · tk-p property/key · tk-v variable · tk-a attribute/decorator · tk-g tag
 *   tk-ad / tk-dl / tk-hk  diff added / removed / hunk
 * Good-enough highlighting, never wrong text: every character of the input comes out exactly once.
 */
(function (root) {
  'use strict';
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const set = s => new Set(s.trim().split(/\s+/));

  const LANGS = {};
  const ALIAS = {};
  function def(names, spec) { const [n, ...rest] = names.split(/\s+/); LANGS[n] = spec; for (const a of rest) ALIAS[a] = n; }

  // Shared rule pieces (regex sources). Order in a language's rule list matters: first match wins.
  const R = {
    lineSlash: ['c', '//[^\n]*'],
    block: ['c', '/\\*[\\s\\S]*?(?:\\*/|$)'],
    hash: ['c', '#[^\n]*'],
    dash2: ['c', '--[^\n]*'],
    dq: ['s', '"(?:[^"\\\\\n]|\\\\.)*"?'],
    sq: ['s', "'(?:[^'\\\\\n]|\\\\.)*'?"],
    bt: ['s', '`(?:[^`\\\\]|\\\\.)*`?'],
    num: ['n', '\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\\d[\\d_]*(?:\\.[\\d_]+)?(?:[eE][+-]?\\d+)?)[a-zA-Z]*\\b'],
    ident: ['id', '[A-Za-z_$][\\w$]*'],
  };

  def('js javascript jsx mjs cjs ts typescript tsx mts', {
    rules: [R.lineSlash, R.block, R.bt, R.dq, R.sq, ['a', '@[A-Za-z_]\\w*'], R.num, R.ident],
    kw: set('async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield as type interface enum implements private protected public readonly declare namespace abstract keyof infer satisfies'),
    types: set('Array Object String Number Boolean Promise Map Set WeakMap Symbol Date RegExp Error JSON Math console window document process require module exports Buffer any unknown never string number boolean void bigint undefined'),
    lit: set('true false null undefined NaN Infinity'),
  });
  def('json jsonc json5', {
    rules: [R.lineSlash, R.block, ['p', '"(?:[^"\\\\\n]|\\\\.)*"(?=\\s*:)'], R.dq, R.num, R.ident],
    lit: set('true false null'),
  });
  def('python py pyi', {
    rules: [R.hash, ['s', '[rRbBfFuU]{0,2}"""[\\s\\S]*?(?:"""|$)'], ['s', "[rRbBfFuU]{0,2}'''[\\s\\S]*?(?:'''|$)"], ['s', '[rRbBfFuU]{1,2}"(?:[^"\\\\\n]|\\\\.)*"?'], ['s', "[rRbBfFuU]{1,2}'(?:[^'\\\\\n]|\\\\.)*'?"], R.dq, R.sq, ['a', '@[A-Za-z_][\\w.]*'], R.num, R.ident],
    kw: set('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'),
    types: set('int float str bool list dict set tuple bytes object type len range print open super self cls isinstance enumerate zip map filter sorted any all min max sum Exception ValueError KeyError TypeError'),
    lit: set('True False None'),
  });
  def('bash sh shell zsh console shellsession ksh fish', {
    rules: [R.hash, R.dq, R.sq, ['v', '\\$\\{[^}\\n]*\\}|\\$[A-Za-z_]\\w*|\\$[0-9@#?*!$-]'], ['a', '(?<=\\s|^)--?[A-Za-z][\\w-]*'], R.num, ['id', '[A-Za-z_][\\w.-]*']],
    kw: set('if then else elif fi for while until do done case esac function in select return exit break continue local export readonly declare set unset shift source eval exec trap'),
    types: set('echo printf cd ls cat grep sed awk find xargs git gh docker kubectl npm npx node python python3 pip curl wget ssh scp rsync make cmake sudo chmod chown mkdir rm cp mv ln tar test true false read sort uniq head tail wc tee env which code claude adb systemctl journalctl ros2 colcon'),
    lit: set(''),
  });
  def('c h cpp c++ cc cxx hpp hh hxx cuda cu objc objectivec', {
    rules: [R.lineSlash, R.block, ['a', '#\\s*\\w+(?:[^\\n]*)?'], R.dq, R.sq, R.num, R.ident],
    kw: set('auto break case catch class const constexpr continue default delete do else enum explicit extern for friend goto if inline mutable namespace new noexcept operator private protected public register return sizeof static static_cast dynamic_cast reinterpret_cast const_cast struct switch template this throw try typedef typename union using virtual volatile while override final co_await co_return co_yield concept requires'),
    types: set('int long short char float double void bool unsigned signed size_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t std string vector map unordered_map set shared_ptr unique_ptr optional'),
    lit: set('true false nullptr NULL'),
  });
  def('go golang', {
    rules: [R.lineSlash, R.block, R.bt, R.dq, R.sq, R.num, R.ident],
    kw: set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
    types: set('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any make new len cap append copy delete panic recover print println'),
    lit: set('true false nil iota'),
  });
  def('rust rs', {
    rules: [R.lineSlash, R.block, R.dq, ['s', "'(?:[^'\\\\\\n]|\\\\.)'"], ['a', '#!?\\[[^\\]\\n]*\\]'], R.num, ['f', '[A-Za-z_]\\w*!'], R.ident],
    kw: set('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'),
    types: set('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc HashMap HashSet Some None Ok Err'),
    lit: set('true false'),
  });
  def('java kotlin kt kts scala groovy csharp cs swift dart', {
    rules: [R.lineSlash, R.block, ['s', '"""[\\s\\S]*?(?:"""|$)'], R.dq, R.sq, ['a', '@[A-Za-z_]\\w*'], R.num, R.ident],
    kw: set('abstract as break case catch class const continue default do else enum extends final finally for fun func guard if implements import in interface is let new object override package private protected public return sealed static super switch this throw throws try val var void when where while yield using namespace struct async await get set init deinit extension protocol'),
    types: set('String Int Long Double Float Boolean Char Byte Short Unit Any List Map Set Array Integer Object string int bool double float var dynamic Optional'),
    lit: set('true false null nil'),
  });
  def('ruby rb', { rules: [R.hash, R.dq, R.sq, ['v', '@{1,2}\\w+|\\$\\w+'], ['l', ':[A-Za-z_]\\w*'], R.num, R.ident], kw: set('alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require'), types: set('puts print attr_accessor attr_reader'), lit: set('true false nil') });
  def('php', { rules: [R.lineSlash, R.hash, R.block, R.dq, R.sq, ['v', '\\$\\w+'], R.num, R.ident], kw: set('abstract and as break case catch class const continue declare default do echo else elseif extends final for foreach function global if implements include interface namespace new or private protected public require return static switch throw trait try use var while'), types: set(''), lit: set('true false null') });
  def('lua', { rules: [['c', '--\\[\\[[\\s\\S]*?(?:\\]\\]|$)'], R.dash2, R.dq, R.sq, R.num, R.ident], kw: set('and break do else elseif end for function goto if in local not or repeat return then until while'), types: set('print pairs ipairs require table string math'), lit: set('true false nil') });
  def('sql mysql postgres postgresql sqlite psql', {
    rules: [R.dash2, R.block, R.sq, R.dq, R.num, R.ident],
    kw: set('select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full on group by order having limit offset as distinct union all case when then else end is null like in between exists returning with begin commit rollback grant revoke default unique check constraint if'),
    types: set('int integer bigint smallint text varchar char boolean bool date time timestamp timestamptz json jsonb uuid serial real float double numeric decimal count sum avg min max now coalesce'),
    lit: set('true false null'), ci: true,
  });
  def('yaml yml', {
    rules: [R.hash, R.dq, R.sq, ['p', '[A-Za-z_][\\w.-]*(?=\\s*:(?:\\s|$))'], ['a', '[&*][\\w-]+|!![\\w]+'], R.num, ['id', '[A-Za-z_][\\w.-]*']],
    lit: set('true false null yes no on off True False Null'),
  });
  def('toml ini cfg conf properties env dotenv', {
    rules: [R.hash, ['c', ';[^\\n]*'], ['g', '^\\s*\\[\\[?[^\\]\\n]*\\]\\]?'], R.dq, R.sq, ['p', '[A-Za-z_][\\w.-]*(?=\\s*=)'], R.num, R.ident],
    lit: set('true false'),
  });
  def('html xml svg xhtml vue plist', {
    rules: [['c', '<!--[\\s\\S]*?(?:-->|$)'], ['g', '</?[A-Za-z][\\w:.-]*|/?>'], ['p', '[A-Za-z_:][\\w:.-]*(?==)'], R.dq, R.sq],
  });
  def('css scss sass less', {
    rules: [R.block, R.lineSlash, R.dq, R.sq, ['a', '@[\\w-]+'], ['p', '[\\w-]+(?=\\s*:[^;{]*[;}])'], ['v', '--[\\w-]+|\\$[\\w-]+'], ['g', '[.#][A-Za-z_][\\w-]*'], ['n', '-?\\d*\\.?\\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?'], ['l', '#[\\da-fA-F]{3,8}\\b']],
  });
  def('dockerfile docker containerfile', {
    rules: [R.hash, R.dq, R.sq, ['v', '\\$\\{[^}\\n]*\\}|\\$\\w+'], ['id', '[A-Za-z_][\\w.-]*']],
    kw: set('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS'),
  });
  def('makefile make mk', { rules: [R.hash, R.dq, R.sq, ['v', '\\$\\([^)\\n]*\\)|\\$\\{[^}\\n]*\\}|\\$[@<^?*]'], ['f', '^[\\w./%-]+(?=\\s*:(?!=))'], R.ident], kw: set('ifeq ifneq ifdef ifndef else endif include define endef export override') });
  def('cmake', { rules: [R.hash, R.dq, ['v', '\\$\\{[^}\\n]*\\}'], R.num, R.ident], kw: set('if elseif else endif foreach endforeach function endfunction macro endmacro while endwhile return set unset option project cmake_minimum_required add_executable add_library target_link_libraries target_include_directories find_package include install message list string'), ci: true, lit: set('ON OFF TRUE FALSE') });
  def('proto protobuf', { rules: [R.lineSlash, R.block, R.dq, R.num, R.ident], kw: set('syntax package import option message enum service rpc returns repeated optional required oneof map reserved stream'), types: set('double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 bool string bytes'), lit: set('true false') });
  def('diff patch udiff', { diff: true });
  def('markdown md mdx', { rules: [['g', '^#{1,6} [^\\n]*'], ['s', '`[^`\\n]*`'], ['a', '\\*\\*[^*\\n]+\\*\\*'], ['p', '\\[[^\\]\\n]*\\]\\([^)\\n]*\\)']] });

  // File name / extension -> language
  const EXT = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', json: 'json', jsonc: 'json', py: 'python', pyi: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', cu: 'c', m: 'c', go: 'go', rs: 'rust', java: 'java', kt: 'java', kts: 'java', scala: 'java', cs: 'java', swift: 'java', dart: 'java', groovy: 'java', gradle: 'java', rb: 'ruby', php: 'php', lua: 'lua', sql: 'sql', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'toml', cfg: 'toml', conf: 'toml', env: 'toml', properties: 'toml', html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', launch: 'html', urdf: 'html', xacro: 'html', sdf: 'html', css: 'css', scss: 'css', sass: 'css', less: 'css', md: 'markdown', mdx: 'markdown', diff: 'diff', patch: 'diff', proto: 'proto', cmake: 'cmake', mk: 'makefile' };
  function langForFile(file) {
    const base = String(file || '').split('/').pop();
    if (/^Dockerfile|\.dockerfile$|^Containerfile/i.test(base)) return 'dockerfile';
    if (/^(GNUm|M|m)akefile$/.test(base)) return 'makefile';
    if (/^CMakeLists\.txt$/i.test(base)) return 'cmake';
    if (/^\.(bashrc|zshrc|profile|bash_profile)$/.test(base)) return 'bash';
    const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
    return EXT[ext] || null;
  }
  function resolve(lang) {
    const l = String(lang || '').toLowerCase().trim();
    return LANGS[l] ? l : ALIAS[l] || (EXT[l] ? EXT[l] : null);
  }

  const compiled = new Map();
  function regexFor(name) {
    let re = compiled.get(name);
    if (re) return re;
    const spec = LANGS[name];
    re = new RegExp(spec.rules.map(r => `(${r[1]})`).join('|'), 'gm' + (spec.ci ? 'i' : ''));
    compiled.set(name, re);
    return re;
  }
  const span = (cls, text) => `<span class="tk-${cls}">${esc(text)}</span>`;

  function highlightDiff(code) {
    return code.split('\n').map(l => {
      if (/^(\+\+\+|---)( |$)/.test(l)) return span('c', l);
      if (l.startsWith('@@')) return span('hk', l);
      if (l.startsWith('+')) return span('ad', l);
      if (l.startsWith('-')) return span('dl', l);
      return esc(l);
    }).join('\n');
  }

  /** Highlighted HTML for `code` in `lang` (a fence label, alias or file extension); escaped plain text if unknown. */
  function highlight(code, lang) {
    code = String(code == null ? '' : code);
    const name = resolve(lang);
    if (!name || code.length > 200000) return esc(code);
    const spec = LANGS[name];
    if (spec.diff) return highlightDiff(code);
    const re = regexFor(name);
    re.lastIndex = 0;
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
      if (m[0] === '') { re.lastIndex++; continue; }
      if (m.index > last) out += esc(code.slice(last, m.index));
      let k = 1; while (m[k] === undefined) k++;
      const cls = spec.rules[k - 1][0];
      const text = m[0];
      if (cls === 'id') {
        const key = spec.ci ? text.toLowerCase() : text;
        const has = s => s && (s.has(text) || (spec.ci && s.has(key)) || (spec.ci && s.has(text.toUpperCase())));
        if (has(spec.kw)) out += span('k', text);
        else if (has(spec.lit)) out += span('l', text);
        else if (has(spec.types)) out += span('t', text);
        else if (code[re.lastIndex] === '(') out += span('f', text);
        else if (/^[A-Z][a-z]\w*$/.test(text) && name !== 'bash' && name !== 'yaml' && name !== 'sql') out += span('t', text);
        else out += esc(text);
      } else out += span(cls, text);
      last = re.lastIndex;
    }
    if (last < code.length) out += esc(code.slice(last));
    return out;
  }

  const api = { highlight, langForFile, resolve, languages: () => Object.keys(LANGS) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Syntax = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

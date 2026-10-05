/**
 * Finds the texts of the game in its source: every string and template literal with
 * Cyrillic letters in it. Russian is written in the code as it is; other languages are
 * dictionaries keyed by the Russian text (shared/src/i18n.ts), so the list of texts is
 * simply the list of such literals. The test of the dictionaries walks the source with this.
 */

export interface SourceText {
  /** The text as the dictionaries know it: placeholders of a template are {0}, {1}, … */
  key: string;
  kind: 'string' | 'template';
  /** Offsets of the literal in the source, quotes included. */
  start: number;
  end: number;
  /** 1-based line of the literal. */
  line: number;
  /** The literal is already an argument or a tag of `t`. */
  marked: boolean;
  /** The literal stands outside every function: it is evaluated when the module loads. */
  topLevel: boolean;
}

const CYRILLIC = /[А-Яа-яЁё]/;

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };

/** The value of the inside of a string or template literal: escapes resolved. */
function cook(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i] ?? '';
    if (next === 'u') {
      if (raw[i + 1] === '{') {
        const close = raw.indexOf('}', i);
        out += String.fromCodePoint(parseInt(raw.slice(i + 2, close), 16));
        i = close;
      } else {
        out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
        i += 4;
      }
    } else if (next === 'x') {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (next === '\n') {
      // A line continuation: nothing.
    } else {
      out += ESCAPES[next] ?? next;
    }
  }
  return out;
}

/** The key of a template: its static parts with numbered placeholders between them. */
export function templateKey(parts: readonly string[]): string {
  let key = parts[0] ?? '';
  for (let i = 1; i < parts.length; i++) key += `{${i - 1}}` + parts[i];
  return key;
}

const CONTROL_WORDS = ['if', 'for', 'while', 'switch', 'catch', 'with'];
const REGEX_BEFORE = ['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await'];

/** The word that ends at `end` (exclusive), or '' when no word ends there. */
function wordBefore(source: string, end: number): string {
  let j = end - 1;
  while (j >= 0 && /[A-Za-z0-9_$]/.test(source[j]!)) j--;
  return source.slice(j + 1, end);
}

function skipSpace(source: string, i: number): number {
  while (i < source.length && /\s/.test(source[i]!)) i++;
  return i;
}

/** From an opening bracket or quote at `i`: the offset after its match. Strings and templates inside are stepped over. */
function skipGroup(source: string, i: number): number {
  const open = source[i]!;
  if (open === "'" || open === '"' || open === '`') {
    let j = i + 1;
    while (j < source.length && source[j] !== open) {
      if (source[j] === '\\') j++;
      else if (open === '`' && source[j] === '$' && source[j + 1] === '{') j = skipGroup(source, j + 1) - 1;
      j++;
    }
    return j + 1;
  }
  const close = open === '(' ? ')' : open === '[' ? ']' : open === '{' ? '}' : '>';
  let j = i + 1;
  while (j < source.length && source[j] !== close) {
    const ch = source[j]!;
    if (ch === '/' && source[j + 1] === '/') {
      while (j < source.length && source[j] !== '\n') j++;
    } else if (ch === '/' && source[j + 1] === '*') {
      const end = source.indexOf('*/', j + 2);
      j = end < 0 ? source.length : end + 2;
    } else if ("'\"`([{".includes(ch) || (open === '<' && ch === '<')) {
      j = skipGroup(source, j);
    } else if (open === '<' && ch === '=' && source[j + 1] === '>') {
      // `=>` inside a type's angle brackets: its `>` does not close them.
      j += 2;
    } else {
      j++;
    }
  }
  return j + 1;
}

/**
 * From `i`, just after the `:` of a return type: the offset after the type. A type is a chain of
 * terms joined by `|`, `&`, `is`, `extends`, `keyof`…; a term is a name with its `<…>` and `[]`,
 * a literal, or a bracketed group, which may be a whole function type.
 */
function skipType(source: string, i: number): number {
  for (;;) {
    i = skipSpace(source, i);
    // Leading `|` or `&` of a union written over several lines.
    while (source[i] === '|' || source[i] === '&') i = skipSpace(source, i + 1);
    const ch = source[i];
    if (ch === undefined) return i;
    if (ch === '(') {
      i = skipSpace(source, skipGroup(source, i));
      // A function type: `(a: A) => R`.
      if (source[i] === '=' && source[i + 1] === '>') {
        i += 2;
        continue;
      }
    } else if (ch === '{' || ch === '[' || ch === "'" || ch === '"' || ch === '`') {
      i = skipGroup(source, i);
    } else if (/[A-Za-z0-9_$.-]/.test(ch)) {
      while (i < source.length && /[A-Za-z0-9_$.-]/.test(source[i]!)) i++;
      if (source[i] === '<') i = skipGroup(source, i);
    } else {
      return i;
    }
    while (source[i] === '[') i = skipGroup(source, i);
    const next = skipSpace(source, i);
    if (source[next] === '|' || source[next] === '&') {
      i = next + 1;
      continue;
    }
    // `x is T`, `T extends U`, `keyof T`, `typeof x`, `asserts x`, `readonly T[]`, `infer U`, `unique symbol`.
    const word = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(next))?.[0];
    if (word && ['is', 'extends', 'keyof', 'typeof', 'asserts', 'readonly', 'infer', 'unique'].includes(wordBefore(source, i) || '') ) {
      i = next;
      continue;
    }
    if (word && ['is', 'extends'].includes(word)) {
      i = next + word.length;
      continue;
    }
    return i;
  }
}

/** Every literal with Cyrillic letters in a TypeScript source, in order. Comments are skipped. */
export function sourceTexts(source: string): SourceText[] {
  const found: SourceText[] = [];
  /**
   * Open brackets around the current position. `fn` marks those whose inside runs when a function
   * is called, not when the module loads: a body `{`, and a parameter list `(` with its defaults.
   */
  const stack: { fn: boolean; control: boolean }[] = [];
  /** Arrows with an expression for a body, by the depth of `stack` at which the expression began. */
  const arrows: number[] = [];
  /** The next `{` opens a function body. */
  let pendingBody = false;
  /** Offsets just after the `)` of `if (…)`, `while (…)` and the like: a `/` there starts a regex. */
  const afterControl = new Set<number>();

  const inFunction = (): boolean => arrows.length > 0 || stack.some((entry) => entry.fn);

  const lineOf = (offset: number): number => {
    let line = 1;
    for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
    return line;
  };

  const markedAt = (start: number, kind: 'string' | 'template'): boolean => {
    let i = start - 1;
    if (kind === 'template') return source[i] === 't' && !/[A-Za-z0-9_$.]/.test(source[i - 1] ?? '');
    while (i >= 0 && /\s/.test(source[i]!)) i--;
    return source[i] === '(' && source[i - 1] === 't' && !/[A-Za-z0-9_$.]/.test(source[i - 2] ?? '');
  };

  const push = (key: string, kind: 'string' | 'template', start: number, end: number): void => {
    if (!CYRILLIC.test(key)) return;
    found.push({ key, kind, start, end, line: lineOf(start), marked: markedAt(start, kind), topLevel: !inFunction() });
  };

  /** A `/` at `at` starts a regular expression, not a division, when what stands before it cannot end a value. */
  const regexAllowed = (at: number): boolean => {
    let i = at - 1;
    while (i >= 0 && /\s/.test(source[i]!)) i--;
    if (i < 0) return true;
    const ch = source[i]!;
    if (ch === ')') return afterControl.has(i + 1);
    // `i++ / 2`: after a postfix operator stands a value.
    if ((ch === '+' || ch === '-') && source[i - 1] === ch) return false;
    if ('(,=:[!&|?{};+-*%<>~^'.includes(ch)) return true;
    if (/[A-Za-z_$]/.test(ch)) return REGEX_BEFORE.includes(wordBefore(source, i + 1));
    return false;
  };

  /**
   * Is the `(` at `open` the parameter list of a function? It is when its `)` is followed by a
   * body `{` or by `=>`, straight away or after a return type; `if (…) {` and the like are not.
   */
  const isParamList = (open: number): boolean => {
    let before = open - 1;
    while (before >= 0 && /\s/.test(source[before]!)) before--;
    if (CONTROL_WORDS.includes(wordBefore(source, before + 1))) return false;
    let i = skipSpace(source, skipGroup(source, open));
    if (source[i] === ':') i = skipSpace(source, skipType(source, i + 1));
    return source[i] === '{' || (source[i] === '=' && source[i + 1] === '>');
  };

  /** Arrows whose expression has ended: the bracket it stood in is closed, or a `,` or `;` came at its depth. */
  const endArrows = (depth: number, inclusive: boolean): void => {
    while (arrows.length > 0 && (inclusive ? arrows[arrows.length - 1]! >= depth : arrows[arrows.length - 1]! > depth)) arrows.pop();
  };

  /** Reads a quoted string starting at `i` (the opening quote); returns the offset after the closing one. */
  const readString = (i: number): number => {
    const quote = source[i]!;
    let j = i + 1;
    while (j < source.length && source[j] !== quote) j += source[j] === '\\' ? 2 : 1;
    push(cook(source.slice(i + 1, j)), 'string', i, j + 1);
    return j + 1;
  };

  /** Reads a template literal starting at `i` (the backtick); returns the offset after the closing one. */
  const readTemplate = (i: number): number => {
    const parts: string[] = [];
    let j = i + 1;
    let chunk = j;
    while (j < source.length && source[j] !== '`') {
      if (source[j] === '\\') {
        j += 2;
      } else if (source[j] === '$' && source[j + 1] === '{') {
        parts.push(cook(source.slice(chunk, j)));
        stack.push({ fn: false, control: false });
        j = readCode(j + 2, stack.length);
        chunk = j;
      } else {
        j++;
      }
    }
    parts.push(cook(source.slice(chunk, j)));
    push(templateKey(parts), 'template', i, j + 1);
    return j + 1;
  };

  /**
   * Reads code from `i`. Inside a template placeholder `until` is the depth of `stack` with the
   * placeholder's own `{` on it: the `}` that closes it ends the reading.
   */
  function readCode(i: number, until: number): number {
    while (i < source.length) {
      const ch = source[i]!;
      const next = source[i + 1];
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i++;
      } else if (ch === '/' && next === '*') {
        i = source.indexOf('*/', i + 2);
        i = i < 0 ? source.length : i + 2;
      } else if (ch === "'" || ch === '"') {
        i = readString(i);
      } else if (ch === '`') {
        i = readTemplate(i);
      } else if (ch === '/' && regexAllowed(i)) {
        let j = i + 1;
        let inClass = false;
        while (j < source.length && (inClass || source[j] !== '/') && source[j] !== '\n') {
          if (source[j] === '\\') j++;
          else if (source[j] === '[') inClass = true;
          else if (source[j] === ']') inClass = false;
          j++;
        }
        i = j + 1;
      } else if (ch === '=' && next === '>') {
        i += 2;
        if (source[skipSpace(source, i)] === '{') pendingBody = true;
        else arrows.push(stack.length);
      } else if (ch === '(') {
        let before = i - 1;
        while (before >= 0 && /\s/.test(source[before]!)) before--;
        stack.push({ fn: isParamList(i), control: CONTROL_WORDS.includes(wordBefore(source, before + 1)) });
        i++;
      } else if (ch === '[') {
        stack.push({ fn: false, control: false });
        i++;
      } else if (ch === '{') {
        stack.push({ fn: pendingBody, control: false });
        pendingBody = false;
        i++;
      } else if (ch === ')' || ch === ']' || ch === '}') {
        if (ch === '}' && until > 0 && stack.length === until) {
          endArrows(stack.length, true);
          stack.pop();
          return i + 1;
        }
        endArrows(stack.length, true);
        const closed = stack.pop();
        i++;
        if (ch === ')' && closed?.control) afterControl.add(i);
        if (ch === ')' && closed?.fn) {
          // A return type may stand between the list and the body: its braces are not the body.
          const after = skipSpace(source, i);
          if (source[after] === ':') i = skipType(source, after + 1);
          const body = skipSpace(source, i);
          if (source[body] === '{') pendingBody = true;
        }
      } else if (ch === ';' || ch === ',') {
        endArrows(stack.length, true);
        i++;
      } else {
        i++;
      }
    }
    return i;
  }

  readCode(0, 0);
  return found;
}

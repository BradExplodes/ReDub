// Reads the Godot ConfigFile text format used by dub packs:
//   [section]
//   key=<string | number | bool | null | [array] | {dict} | Type(...)>
// Files are often hand-edited, so a bad value skips that key instead of failing the file.

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };

export function parseConfig(text) {
  const result = {};
  let section = (result[''] = {});
  let i = 0;
  text = text.replace(/^\uFEFF/, '');

  const skipLine = () => {
    while (i < text.length && text[i] !== '\n') i++;
  };
  const skipSpace = () => {
    while (i < text.length) {
      if (/\s/.test(text[i])) i++;
      else if (text[i] === ';') skipLine();
      else break;
    }
  };

  function string() {
    let out = '';
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        const c = text[++i];
        if (c === 'u') {
          out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
          i += 4;
        } else out += ESCAPES[c] ?? c ?? '';
        i++;
      } else out += text[i++];
    }
    if (i >= text.length) throw new Error('Unterminated string');
    i++;
    return out;
  }

  function list(close) {
    const items = [];
    i++;
    for (;;) {
      skipSpace();
      if (i >= text.length) throw new Error('Unterminated list');
      if (text[i] === close) {
        i++;
        return items;
      }
      if (text[i] === ',' || text[i] === ':') i++;
      else items.push(value());
    }
  }

  function value() {
    skipSpace();
    const c = text[i];
    if (c === '"') return string();
    if (c === '[') return list(']');
    if (c === '{') {
      const flat = list('}');
      const dict = {};
      for (let k = 0; k < flat.length; k += 2) dict[String(flat[k])] = flat[k + 1];
      return dict;
    }
    if (c === '&' && text[i + 1] === '"') {
      i++;
      return string();
    }
    const word = /^[^\s,:()[\]{}";]+/.exec(text.slice(i, i + 200))?.[0];
    if (!word) throw new Error(`Unexpected ${c}`);
    i += word.length;
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    if (!Number.isNaN(Number(word))) return Number(word);
    // Type(...) or Array[Type](...)
    const type = /^\[\w+\]/.exec(text.slice(i, i + 100));
    if (type) i += type[0].length;
    if (text[i] === '(') {
      const args = list(')');
      return args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    }
    throw new Error(`Unknown value ${word}`);
  }

  for (;;) {
    skipSpace();
    if (i >= text.length) return result;
    const rest = text.slice(i, i + 300);
    const header = /^\[([^\]\r\n]*)\]/.exec(rest);
    const key = /^([^=\r\n]+?)[ \t]*=/.exec(rest);
    if (header) {
      section = result[header[1]] ??= {};
      i += header[0].length;
    } else if (key) {
      i += key[0].length;
      const start = i;
      try {
        section[key[1].trim()] = value();
      } catch {
        i = start;
        skipLine();
      }
    } else skipLine();
  }
}

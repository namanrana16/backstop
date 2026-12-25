// Redaction rules used by export-sessions.mjs.

const SECRET_NAME = /token|secret|passw(or)?d|api[_-]?key|private[_-]?key|authorization|cookie/i;
// Not "basalt".
const SALT_NAME = /(?:^|[_-])salt$/i;
const JOINED_SALT_NAME = /[a-z]Salt$|[A-Z]SALT$/;
// Names that merely mention a secret word: token counts, ids, locations of secrets.
const HARMLESS_NAME = /tokens|tokeni[sz]|token[_-]?(type|count|limit|usage|budget)|(name|id|url|uri|path|file|env|type)$/i;

export const isSecretName = (name) =>
  (SECRET_NAME.test(name) || SALT_NAME.test(name) || JOINED_SALT_NAME.test(name)) && !HARMLESS_NAME.test(name);

export function isPlaceholder(value) {
  return (
    value.length < 4 ||
    /^([$%<{^~*]|\[REDACTED|process\.env|import\.meta|os\.environ)/.test(value) ||
    /your[-_ ]|xxxx|\*\*\*|\.\.\.|…|change[-_]?me|example|placeholder|dummy/i.test(value) ||
    /^(true|false|null|none|undefined|string|number|required|optional)$/i.test(value) ||
    /^[A-Z]+(_[A-Z]+)+$/.test(value) || // the name of another variable
    /^[\w$.]+\(/.test(value) || // a function call
    /^[a-z_$][A-Za-z_$]*(\.[A-Za-z_$]+)+$/.test(value) // a property access
  );
}

const token = (kind, re) => ({ kind, re });

const isAllowedEmail = (email) =>
  /^(noreply@anthropic\.com|git@github\.com)$/i.test(email) ||
  /[@.](example\.(com|org|net)|example|test|invalid)$/i.test(email) ||
  /\.(png|jpe?g|gif|svg|webp)$/i.test(email); // icon@2x.png

// A quoted value may hold spaces; a bare one ends at the first. Three groups, then one.
// Lengths are bounded so hostile input stays linear.
const VALUE = String.raw`(?:(\\{0,16}["'\x60])(?![\s,;+)}\]])((?:(?!\Q)[^\r\n\\]){1,300})\Q|((?:\\{0,16}["'\x60])?)([^\s"'\x60\\]+))`;
const valueAt = (group) => VALUE.replaceAll('\\Q', `\\${group}`);

/** Puts the mark where the value was, keeping the quotes and any trailing punctuation. */
function markValue(before, [quote, quoted, open, bare], mark, keep) {
  const value = quoted ?? bare.replace(/[,;)}\]]+$/, '');
  if (isPlaceholder(value) || !keep(value, quoted !== undefined || open !== '')) return null;
  return quoted !== undefined ? before + quote + mark + quote : before + open + mark + bare.slice(value.length);
}

// Lowercase names are everywhere in code and prose, so only a literal-looking value counts.
function isLiteral(name, value, isQuoted) {
  if (value.length < 6 || !/\d/.test(value)) return false;
  if (isQuoted) return true;
  if (/^[\d.]{1,7}(ms|s)?$/.test(value) && !/passw|secret|key/i.test(name)) return false; // a setting
  // Indexing, a property, a call or a typed array. Names in code hold at most one digit, at the end: P4ss.word isn't one.
  return !/^[A-Za-z_$][\w$]*(\??\.[A-Za-z_$][\w$]*)*\[|^[A-Za-z_$]+\d?(\??\.[A-Za-z_$]+\d?)+!?$|^[\w$.?]+\(|^(Uint|Int|Float|BigInt|BigUint)\d{1,3}(Clamped)?(Array)?$/.test(value);
}

// {"name": "API_TOKEN", "value": "..."}, as hosting dashboards and their CLIs print it.
const Q = String.raw`(\\{0,16}["'])`;
const COLON = String.raw`\2\s{0,40}:\s{0,40}\2`;
// Other fields may stand between the two, such as "type":"plain".
const FIELD = String.raw`\2[\w-]{1,40}\2\s{0,40}:\s{0,40}(?:\2[^"'\\\r\n]{0,80}\2|true|false|null|\d{1,20}|\[[^\]\r\n]{0,200}\])\s{0,40},\s{0,40}`;
const COMMA = String.raw`\2\s{0,40},\s{0,40}(?:${FIELD}){0,4}\2`;
const PAIR_VALUE = String.raw`((?:(?!\2)[^\r\n\\]){1,500})`;
const isSecretPair = (name, value) => isSecretName(name) && !isPlaceholder(value);

// Basic is also an English word, so without its header the text must decode to user:password.
const isUserPassword = (encoded) => /^[ -~]*:[ -~]+$/.test(Buffer.from(encoded, 'base64').toString('latin1'));

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Order matters: specific formats run before the generic name=value rules.
// `replace` returns the new text, or null to leave the match alone.
const RULES = [
  token('private-key', /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN)[\s\S])*?-----END [A-Z ]*-----|[A-Za-z0-9+/=\s\\]{40,})/g),
  {
    kind: 'url-credentials',
    re: /((?:postgres(?:ql)?|mysql|mariadb|rediss?|mongodb|amqps?|https?)(?:\+\w+)?:\/\/)([^\s"'`<>/\\:]{0,200}:[^\s"'`<>\\]{0,500})@/gi,
    replace: ([match, scheme, userinfo], mark) => {
      const password = userinfo.slice(userinfo.indexOf(':') + 1);
      // In http URLs an "@" after a slash belongs to the path, not to credentials.
      if (/^http/i.test(scheme) && userinfo.includes('/')) return null;
      return /^(\$|<|\{|\[REDACTED|\*\*\*)/.test(password) || !password ? null : `${scheme}${mark}@`;
    },
  },
  token('stripe-key', /(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g),
  token('webhook-secret', /(?<![A-Za-z0-9])whsec_[A-Za-z0-9+/=]{10,}/g),
  token('github-token', /(?<![A-Za-z0-9])(?:gh[posru]_[A-Za-z0-9]{16,}|github_pat_\w{22,})/g),
  token('shopify-token', /(?<![A-Za-z0-9])shp(?:at|ss|ca|pa)_[A-Fa-f0-9]{16,}/g),
  token('anthropic-key', /(?<![\w-])sk-ant-[\w-]{16,}/g),
  token('openai-key', /(?<![\w-])sk-(?:proj-|svcacct-)?(?=[\w-]*\d)[\w-]{20,}/g),
  token('slack-token', /(?<![A-Za-z0-9])xox[a-z]-[A-Za-z0-9-]{10,}/g),
  token('slack-webhook', /https:(?:\\?\/){2}hooks\.slack\.com(?:\\?\/)(?!\S{0,200}\.\.\.)[\w/\\-]{8,}/g),
  token('aws-key', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g),
  token('jwt', /(?<![\w-])eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*/g),
  token('supabase-key', /(?<![A-Za-z0-9_])(?:sb_secret_[\w-]{10,}|sbp_[A-Za-z0-9]{16,})/g),
  token('google-key', /(?<![\w-])AIza[\w-]{35}(?![\w-])/g),
  token('npm-token', /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g),
  // A digit or capital early on tells a key from an identifier such as re_export_all.
  token('resend-key', /(?<![A-Za-z0-9_])re_(?=\w{0,40}?[A-Z0-9])(?:[A-Za-z0-9]{1,12}_)?[A-Za-z0-9]{16,}(?!\w)/g),
  token('discord-webhook', /https:(?:\\?\/){2}(?:(?:ptb|canary)\.)?discord(?:app)?\.com\\?\/api\\?\/(?:v\d{1,2}\\?\/)?webhooks\\?\/\d+\\?\/[\w-]{10,}/g),
  {
    // A workspace link or receiving address is the key to it. The path word stays.
    kind: 'workspace-token',
    re: /(\\{0,16}\/(?:w|in)\\{0,16}\/)[0-9a-f]{40}(?![0-9a-f])/gi,
    replace: ([, path], mark) => path + mark,
  },
  {
    // The operator command takes the workspace token as a bare argument.
    kind: 'workspace-token',
    re: /(\boperator(?:\.ts)?[ \t]{1,8}(?:--[ \t]{1,8})?[\w-]{1,40}[ \t]{1,8}["']?)[0-9a-f]{40}(?![0-9a-f])/gi,
    replace: ([, command], mark) => command + mark,
  },
  {
    kind: 'basic-auth',
    re: /((?:Authorization[\\"']{0,18}[ \t]{0,8}[:=][ \t]{0,8}[\\"']{0,18})?)\b(Basic[ \t]+)([\w+/-]{8,}={0,2})(?![\w+/=-])/gi,
    replace: ([, header, scheme, encoded], mark) =>
      header || isUserPassword(encoded) ? header + scheme + mark : null,
  },
  {
    kind: 'bearer',
    re: /\b(Bearer\s+)((?=[A-Za-z._~+/=-]*\d)[\w.~+/=-]{12,})/gi,
    replace: ([, prefix], mark) => prefix + mark,
  },
  {
    // All of it goes if any pair in it looks like a session. In code a cookie's name and value are apart.
    kind: 'cookie',
    re: /((?<![\w-])(?:(?:Set-)?Cookie:[ \t]{0,8}|(?:-b|--cookie)(?:=|[ \t]{1,8})\\{0,16}["']?))([\w.-]{1,100}=(?:"[^\r\n"\\]{1,4000}"|[^\r\n"'`\\]{1,4000}))/gi,
    replace: ([, before, pairs], mark) =>
      pairs.split(';').some((pair) => /=(?!["']?(?:\[REDACTED|[<$]))\S{6}/.test(pair)) ? before + mark : null,
  },
  {
    kind: 'cli-secret',
    re: new RegExp(String.raw`(?<![\w-])(--(?:[A-Za-z]{1,20}[-_]){0,3}(?:secret|token|password|api[-_]?key)(=|[ \t]+))` + valueAt(3), 'g'),
    replace: ([, flag, separator, ...value], mark) =>
      markValue(flag, value, mark, (text, isQuoted) =>
        // "the --token flag" is a sentence, not a value.
        !text.startsWith('-') && (isQuoted || separator === '=' || !/^[A-Za-z]{1,11}$/.test(text))),
  },
  {
    // The whole name is matched once, then judged, so a long run of letters stays linear.
    kind: 'env-value',
    re: new RegExp(
      String.raw`(?<![\w-])(?=[\w-]*?(?:token|secret|passw|api[_-]?key|private[_-]?key|salt))([\w-]+)(=|[ \t]+=[ \t]*|:[ \t]+)` + valueAt(3),
      'gi',
    ),
    replace: ([, name, separator, ...value], mark) => {
      if (!isSecretName(name)) return null;
      // A leading n, t or r is the tail of an escape such as \n in a raw string.
      const bare = name.replace(/^[ntr](?=[A-Z])/, '');
      const isConstant = bare === bare.toUpperCase();
      return markValue(name + separator, value, mark, (text, isQuoted) =>
        isConstant ? !(separator.startsWith(':') && !/\d/.test(text)) : isLiteral(name, text, isQuoted));
    },
  },
  {
    // Quoted key and value in JSON or JS source, including escaped quotes.
    kind: 'secret-field',
    re: /(\\{0,16}["'])([\w-]{1,60})\1([ \t]*:[ \t]*)(\\{0,16}["'])((?:(?!\4)[^\r\n\\]){1,500})\4/g,
    replace: ([, keyQuote, name, colon, quote, value], mark) =>
      isSecretName(name) && !isPlaceholder(value)
        ? keyQuote + name + keyQuote + colon + quote + mark + quote
        : null,
  },
  {
    kind: 'secret-pair',
    re: new RegExp(`(${Q}(?:name|key)${COLON}([\\w-]{1,80})${COMMA}value${COLON})${PAIR_VALUE}(?=\\2)`, 'g'),
    replace: ([, before, , name, value], mark) => (isSecretPair(name, value) ? before + mark : null),
  },
  {
    // The same pair with the value written first.
    kind: 'secret-pair',
    re: new RegExp(`(${Q}value${COLON})${PAIR_VALUE}(?=${COMMA}(?:name|key)${COLON}([\\w-]{1,80})\\2)`, 'g'),
    replace: ([, before, , value, name], mark) => (isSecretPair(name, value) ? before + mark : null),
  },
  {
    // In a query string the @ is written %40.
    kind: 'email',
    re: /(?<![\w.+%-])[\w.+%-]+%40(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![\w-])/g,
    replace: ([email], mark) => (isAllowedEmail(email.replace('%40', '@')) ? null : mark),
  },
  {
    kind: 'email',
    re: /(?<![\w.+-])[\w.+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![\w-])/g,
    replace: ([email], mark) => (isAllowedEmail(email) ? null : mark),
  },
];

/** Home-directory usernames in Windows, WSL, macOS, Linux and encoded-folder paths. */
function userRule(user) {
  // The current user is listed first so names containing spaces are matched whole.
  const known = user ? `${escapeRegExp(user)}(?![\\w-])|` : '';
  const prefix = String.raw`(?:[A-Za-z]:[\\/]+[Uu]sers[\\/]+|\/Users\/|\/home\/|\/mnt\/[a-z]\/[Uu]sers\/|[A-Za-z]--Users-|(?<![\w-])-home-)`;
  return {
    kind: 'username',
    re: new RegExp(`(${prefix})(${known}[^\\\\/\\s"'\`<>:*?|$%{}\\[\\]()-][^\\\\/\\s"'\`<>:*?|)\\]-]*)`, 'g'),
    replace: ([, start, name]) =>
      /^(Public|Shared|Default|user|username|\.+)$/i.test(name) ? null : `${start}<user>`,
  };
}

const countNewlines = (text) => text.split('\n').length - 1;

/** Redacts one string. `onHit(kind, lineOffset)` is called once per replacement. */
export function redactString(input, onHit = () => {}, user = '') {
  let text = input;
  for (const { kind, re, replace } of [...RULES, userRule(user)]) {
    // Lines are counted from the previous hit, so many hits stay linear.
    let counted = 0;
    let line = 0;
    text = text.replace(re, (...args) => {
      const match = args[0];
      const offset = args.at(-2);
      const mark = `[REDACTED:${kind}]`;
      const result = replace ? replace(args.slice(0, -2), mark) : mark;
      if (result === null) return match;
      line += countNewlines(text.slice(counted, offset));
      counted = offset;
      onHit(kind, line);
      // Keep the line count stable so --check reports correct line numbers.
      return result + '\n'.repeat(countNewlines(match) - countNewlines(result));
    });
  }
  return text;
}

function redactValue(value, onHit, user, key = '') {
  if (typeof value === 'string') {
    const clean = redactString(value, onHit, user);
    // A password may hold spaces; several lines under such a key are a document, not a secret.
    if (!isSecretName(key) || /[\r\n]|\[REDACTED/.test(clean) || isPlaceholder(clean)) return clean;
    onHit('secret-field', 0);
    return '[REDACTED:secret-field]';
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, onHit, user, key));
  if (value === null || typeof value !== 'object') return value;
  // In a name/value pair the name says whether the value is secret.
  const named = value.name ?? value.key;
  const pairName = typeof named === 'string' && isSecretName(named) ? named : '';
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [
      redactString(name, onHit, user),
      redactValue(child, onHit, user, name === 'value' && pairName ? pairName : name),
    ]),
  );
}

function parseJsonLine(line) {
  if (!/^\s*[{[]/.test(line)) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * Redacts a whole file. JSON lines are redacted value by value, so they stay valid JSON.
 * Runs of other lines are redacted together, so multi-line PEM blocks are caught.
 */
export function redactText(text, onHit = () => {}, user = '') {
  const output = [];
  let plain = [];
  let lineNumber = 1;
  const flushPlain = () => {
    if (!plain.length) return;
    const start = lineNumber - plain.length;
    output.push(redactString(plain.join('\n'), (kind, offset) => onHit(kind, start + offset), user));
    plain = [];
  };

  for (const line of text.split('\n')) {
    const json = parseJsonLine(line);
    if (json === undefined) {
      plain.push(line);
    } else {
      flushPlain();
      let changed = false;
      const clean = redactValue(json, (kind) => {
        changed = true;
        onHit(kind, lineNumber);
      }, user);
      const ending = line.endsWith('\r') ? '\r' : '';
      output.push(changed ? JSON.stringify(clean) + ending : line);
    }
    lineNumber += 1;
  }
  flushPlain();
  return output.join('\n');
}

// Redaction rules used by export-sessions.mjs.

const SECRET_NAME = /token|secret|passw(or)?d|api[_-]?key|private[_-]?key|authorization|cookie/i;
// Names that merely mention a secret word: token counts, ids, locations of secrets.
const HARMLESS_NAME = /tokens|tokeni[sz]|token[_-]?(type|count|limit|usage|budget)|(name|id|url|uri|path|file|env|type)$/i;

export const isSecretName = (name) => SECRET_NAME.test(name) && !HARMLESS_NAME.test(name);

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

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Order matters: specific formats run before the generic name=value rules.
// `replace` returns the new text, or null to leave the match alone.
const RULES = [
  token('private-key', /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z ]*-----|[A-Za-z0-9+/=\s\\]{40,})/g),
  {
    kind: 'url-credentials',
    re: /((?:postgres(?:ql)?|mysql|mariadb|rediss?|mongodb|amqps?|https?)(?:\+\w+)?:\/\/)([^\s"'`<>/\\]*:[^\s"'`<>\\]*)@/gi,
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
  token('slack-webhook', /https:(?:\\?\/){2}hooks\.slack\.com(?:\\?\/)(?!\S*\.\.\.)[\w/\\-]{8,}/g),
  token('aws-key', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g),
  token('jwt', /(?<![\w-])eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*/g),
  {
    kind: 'bearer',
    re: /\b(Bearer\s+)((?=[A-Za-z._~+/=-]*\d)[\w.~+/=-]{12,})/gi,
    replace: ([, prefix], mark) => prefix + mark,
  },
  {
    // UPPER_CASE names only, so ordinary code like `const token = next()` survives.
    kind: 'env-value',
    re: /(?<![A-Z0-9_])([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY)[A-Z0-9_]*)(=|[ \t]+=[ \t]*|:[ \t]+)((?:\\{0,16}["'`])?)([^\s"'`\\]+)/g,
    replace: ([, name, separator, quote, raw], mark) => {
      const value = raw.replace(/[,;)}\]]+$/, '');
      const looksLikeProse = separator.startsWith(':') && !/\d/.test(value);
      if (!isSecretName(name) || isPlaceholder(value) || looksLikeProse) return null;
      return name + separator + quote + mark + raw.slice(value.length);
    },
  },
  {
    // Quoted key and value in JSON or JS source, including escaped quotes.
    kind: 'secret-field',
    re: /(\\{0,16}["'])([\w-]{1,60})\1([ \t]*:[ \t]*)(\\{0,16}["'])([^\s"'\\]+)\4/g,
    replace: ([, keyQuote, name, colon, quote, value], mark) =>
      isSecretName(name) && !isPlaceholder(value)
        ? keyQuote + name + keyQuote + colon + quote + mark + quote
        : null,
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
    text = text.replace(re, (...args) => {
      const match = args[0];
      const offset = args.at(-2);
      const mark = `[REDACTED:${kind}]`;
      const result = replace ? replace(args.slice(0, -2), mark) : mark;
      if (result === null) return match;
      onHit(kind, countNewlines(text.slice(0, offset)));
      // Keep the line count stable so --check reports correct line numbers.
      return result + '\n'.repeat(countNewlines(match) - countNewlines(result));
    });
  }
  return text;
}

function redactValue(value, onHit, user, key = '') {
  if (typeof value === 'string') {
    const clean = redactString(value, onHit, user);
    if (!isSecretName(key) || /\s|\[REDACTED/.test(clean) || isPlaceholder(clean)) return clean;
    onHit('secret-field', 0);
    return '[REDACTED:secret-field]';
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, onHit, user, key));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, child]) => [
      redactString(name, onHit, user),
      redactValue(child, onHit, user, name),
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

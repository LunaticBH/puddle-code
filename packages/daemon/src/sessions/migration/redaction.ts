/**
 * Credential-looking values in a command line, replaced by `[redacted]` before
 * the move dialog shows it (SPEC §5, "Migration preflight"). Only the text
 * shown changes: the review's fingerprint hashes the command as it ran.
 *
 * Every pattern takes time linear in the command's length: it runs on the event
 * loop once per listed process, and a Windows command line may hold 32,767
 * characters. So a name is found by a lookahead before it is consumed, a scheme
 * starts only where no scheme character precedes it, a quoted stretch that must
 * close ends at the next quote, a program's command is scanned once, and a
 * PowerShell table is read to its end by one scan that counts its brackets.
 *
 * The seven rules the dialog first hid values with (FIRST_RULES) run on their
 * own as well, and every character they hide stays hidden. The later rules read
 * quotes in other ways, so without this they could show a value those hid.
 * Each rule keeps, for each character, its place in the command (Shown), so
 * the two results are joined in one more linear pass.
 */

const REDACTED = '[redacted]';

/** `key` as `[kK][eE][yY]`, for the patterns whose flags must keep their case. */
const anyCase = (text: string) =>
  text.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

/** Words in any case, as alternatives. */
const words = (list: readonly string[]) => list.map(anyCase).join('|');

const SECRET_WORDS = ['token', 'secret', 'pass', 'pwd', 'key', 'auth', 'credential'];
const SECRET_NAME = String.raw`(?=[\w.-]*?(?:${SECRET_WORDS.join('|')}))[\w.-]+`;
/**
 * One part of a header or table key, between `-` and `_`, that names a
 * secret: a credential word (`Key`, `Token`, `Auth`, `Authorization`,
 * `Password`, `Cookie`, `Session`), a word ending in one (`CSRFToken`,
 * `AdminPassword`, `SessionCookie`, `BasicAuth`), or a kind of key or pass
 * (`apikey`, `HmacKey`, `StorePass`). A word that only holds one in its
 * middle, such as `Monkey`, `Author`, `Passthrough` or `Bypass`, does not count.
 */
const HEADER_PART = `(?:${[
  `[a-zA-Z0-9]*(?:${words(['token', 'secret', 'password', 'passwd', 'passphrase', 'passcode', 'pwd', 'cookie', 'credential', 'auth', 'authorization', 'authentication'])})[sS]?`,
  `(?:${words(['api', 'access', 'account', 'admin', 'app', 'auth', 'client', 'developer', 'enc', 'encryption', 'hmac', 'licence', 'license', 'master', 'pass', 'private', 'secret', 'service', 'session', 'shared', 'signing', 'ssh', 'subscription', 'user'])})?${anyCase('key')}[sS]?`,
  `[a-zA-Z0-9]*(?:${words(['store', 'key', 'db', 'admin', 'root', 'user', 'master', 'proxy'])})${anyCase('pass')}`,
  `${anyCase('pass')}(?:${words(['word', 'wd', 'phrase', 'code'])})?`,
  anyCase('pwd'),
  `${anyCase('auth')}(?:${words(['orization', 'entication', 'n', 'z'])})?`,
  `(?:${words(['credential', 'cookie'])})[sS]?`,
  `${anyCase('session')}(?:${anyCase('id')})?`,
].join('|')})`;
/** A header or table key with such a part. Header names hold no dot. */
const NAMES_SECRET = String.raw`(?=(?:[\w-]*[-_])?${HEADER_PART}(?![a-zA-Z0-9]))`;
const HEADER_NAME = String.raw`${NAMES_SECRET}[\w-]+`;
/** The same, starting with a word character, so that a `--flag` is never a key. */
const BARE_KEY = String.raw`${NAMES_SECRET}\w[\w-]*`;
/** The same with dots between its parts (`db.password`), for a shell or query name. */
const PART_NAME = String.raw`(?=(?:[\w.-]*[-_.])?${HEADER_PART}(?![a-zA-Z0-9]))\w[\w.-]*`;
/** The scheme word of an authorisation value, dropped with the value. */
const SCHEME = `(?:${['bearer', 'basic', 'token', 'digest'].map(anyCase).join('|')})`;

/** The programs whose password flags are known, grouped by rule (see PROGRAMS). */
const MYSQL = [
  'mysql',
  'mysqldump',
  'mysqladmin',
  'mysqlimport',
  'mysqlshow',
  'mysqlcheck',
  'mysqlslap',
  'mysqlpump',
  'mysqlsh',
  'mariadb',
  'mariadb-dump',
  'mariadb-admin',
  'mariadb-import',
  'mariadb-show',
  'mariadb-check',
  'mariadb-slap',
];
const MONGO = [
  'mongo',
  'mongosh',
  'mongodump',
  'mongorestore',
  'mongoexport',
  'mongoimport',
  'mongostat',
  'mongotop',
  'mongofiles',
];
const LDAP = [
  'ldapsearch',
  'ldapadd',
  'ldapmodify',
  'ldapdelete',
  'ldapwhoami',
  'ldappasswd',
  'ldapcompare',
  'ldapmodrdn',
  'ldapexop',
];
const SEVEN_ZIP = ['7z', '7za', '7zr', '7zz'];
const RAR = ['rar', 'unrar'];
const REGISTRY_CLIENTS = ['docker', 'podman', 'nerdctl', 'buildah', 'skopeo'];
const CAPITAL_P = ['zip', 'unzip', 'sqlcmd', 'bcp'];
const REDIS = ['redis-cli', 'valkey-cli'];
const PROGRAM_NAMES = [
  'curl',
  ...MYSQL,
  ...SEVEN_ZIP,
  ...RAR,
  'sshpass',
  ...MONGO,
  ...REGISTRY_CLIENTS,
  ...CAPITAL_P,
  ...REDIS,
  ...LDAP,
];
/**
 * Longest first, so that `mysqldump` is tried before `mysql`. Every name, word
 * and `.exe` below is in any case, while HEAD itself keeps case for `-c`.
 */
const NAMES = words([...PROGRAM_NAMES].sort((a, b) => b.length - a.length));
const EXE = String.raw`(?:\.${anyCase('exe')})?`;
/** Words that run the program after them, without options of their own. */
const PREFIXES = String.raw`(?:(?:${words(['sudo', 'doas', 'env', 'exec', 'nohup', 'time', 'command', 'xargs'])})\s+)*`;
const UNQUOTED_PATH = String.raw`(?:[^\s"'|&;()]*[\\/])?`;
/**
 * A shell operator that starts a listed program by its bare name
 * (`;mysql -p...`). A value never takes one in, so that the program's own
 * password is still found. A path before the name could be part of the value.
 */
const PROGRAM_AFTER = String.raw`[|&;(]\s*${PREFIXES}(?:${NAMES})${EXE}["']?(?:\s|$)`;
/**
 * An `Authorization:` or bearer value also stops past a quote before a later
 * bearer value or `Authorization:` header, which those patterns, run first,
 * would otherwise never see.
 */
const AUTHORISATION_AFTER = String.raw`${PROGRAM_AFTER}|\b${anyCase('bearer')}\s|${anyCase('authorization')}\s*:`;
/**
 * What a quote inside an unquoted value most likely starts instead: an
 * assignment (`'TOKEN = x`), which the assignment pattern then hides.
 */
const STARTS_ASSIGNMENT = String.raw`(?:\$env:)?[\w.-]+\s*=`;

/**
 * The body of a double-quoted value after its opening quote: an escaped
 * character (`\"`) or a doubled quote (`""`, as PowerShell writes one) does not
 * end it, and a quote that never closes runs to the end of the line.
 */
const QUOTED_BODY = String.raw`(?:\\[^]?|""|[^"\\])*`;
/**
 * An unquoted value: up to a space or a quote, then on through a quoted stretch
 * that closes right before a space or the end (`ab"cd ef"`, as Windows reads one
 * argument), or through quotes that more of the value follows (`ab"cd`). A
 * stretch that ends in `=`, `:` or a space after other text (`ab" --key= "`,
 * not the `" "` between two arguments) may end in a name
 * whose value its closing quote opens, so the rest of the line goes too. A quote
 * followed by a space, the end or a shell operator is left shown: it is most
 * likely the closing quote of an argument that holds the value
 * (`cmd /c "tool --password=abc"`). So is one that starts an assignment
 * (STARTS_ASSIGNMENT). A value stops before a shell operator that starts a
 * listed program (PROGRAM_AFTER). Past a quote it stops before `stop` too.
 */
const unquoted = (stop: string) => {
  const first = String.raw`(?:(?!${PROGRAM_AFTER})[^\s'"])`;
  const later = String.raw`(?:(?!${stop})[^\s'"])`;
  return String.raw`${first}+(?:"[^"]*[^"=:\s]"(?=\s|$)|"[^"]*[^\s"][=:\s]"[^]*|'[^']*[^'=:\s]'(?=\s|$)|'[^']*[^\s'][=:\s]'[^]*|(?:["'](?!${STARTS_ASSIGNMENT})(?![|&;<>(){}[\],])${later}+)*)`;
};
const UNQUOTED = unquoted(PROGRAM_AFTER);
/** A value: quoted up to its closing quote, or unquoted as above. */
const SECRET_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|${UNQUOTED})`;
/** The same for an `Authorization:` or bearer value. */
const AUTHORISATION_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|${unquoted(AUTHORISATION_AFTER)})`;
/**
 * A value of an assignment found by the later patterns, unless already hidden
 * or a quoted key that a table pattern hides (`"Token"= x`, `$h["Key"]= x`).
 */
const LATER_VALUE = String.raw`(?!\[redacted\])(?!(?:\$\w+\[)?["'][^"'\s]*["']\]?\s*=)${SECRET_VALUE}`;
/** A value in a PowerShell table, which ends at `;` or `}` as well. */
const TABLE_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|(?:(?!${PROGRAM_AFTER})[^\s'";}])+)`;
/** A flag that takes its value after `=` or `:`, or a `NAME=` assignment. */
const ARGUMENT = String.raw`(?:(?:--?|/)${SECRET_NAME}[:=]|${SECRET_NAME}=)`;
/** `-H` or `--header` before a header, glued or apart. Case is kept: `-h` is help. */
const HEADER_FLAG = String.raw`(?:-H\s*|--header(?:\s+|=))`;

const TABLE_BARE_KEY = new RegExp(String.raw`([{;]\s*${BARE_KEY}\s*=\s*)${TABLE_VALUE}`, 'g');

/**
 * A command as the rules rewrite it: its text, and for each character the
 * place it had in the command, or -1 inside an inserted `[redacted]`. So the
 * characters a set of rules hid can be told apart from those it kept.
 */
interface Shown {
  readonly text: string;
  readonly from: Int32Array;
}

function shown(text: string): Shown {
  const from = new Int32Array(text.length);
  for (let at = 0; at < from.length; at++) from[at] = at;
  return { text, from };
}
const part = (input: Shown, start: number, end = input.text.length): Shown => ({
  text: input.text.slice(start, end),
  from: input.from.subarray(start, end),
});

function join(parts: readonly Shown[]): Shown {
  let text = '';
  for (const piece of parts) text += piece.text;
  const from = new Int32Array(text.length);
  let at = 0;
  for (const piece of parts) {
    from.set(piece.from, at);
    at += piece.from.length;
  }
  return { text, from };
}

type Step = (input: Shown) => Shown;

/** Each match of `pattern` in `text`, as `String.prototype.replace` finds them. */
function matches(pattern: RegExp, text: string): RegExpExecArray[] {
  if (!pattern.global) {
    const match = pattern.exec(text);
    return match ? [match] : [];
  }
  const found: RegExpExecArray[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[0] === '') pattern.lastIndex++;
    found.push(match);
  }
  return found;
}

/**
 * Replaces the middle of each match of `pattern` by `[redacted]`: `keep` says
 * how many characters of the match to keep at its start and at its end.
 */
const hideWithin =
  (pattern: RegExp, keep: (match: RegExpExecArray) => readonly [number, number]): Step =>
  (input) => {
    const found = matches(pattern, input.text);
    if (found.length === 0) return input;
    let text = '';
    const from = new Int32Array(input.text.length + found.length * REDACTED.length);
    let at = 0;
    let last = 0;
    const copy = (end: number) => {
      text += input.text.slice(last, end);
      for (; last < end; last++) from[at++] = input.from[last]!;
    };
    for (const match of found) {
      const [head, tail] = keep(match);
      copy(match.index + head);
      text += REDACTED;
      from.fill(-1, at, at + REDACTED.length);
      at += REDACTED.length;
      last = match.index + match[0].length - tail;
    }
    copy(input.text.length);
    return { text, from: from.subarray(0, at) };
  };

/** `$1[redacted]$2` and the like: what the replacement keeps of the match around `[redacted]`. */
const replace = (pattern: RegExp, replacement: string): Step => {
  // Each side as its literal length and the groups it names.
  const side = (template = '') => ({
    literal: template.replace(/\$\d/g, '').length,
    groups: [...template.matchAll(/\$(\d)/g)].map(([, group]) => Number(group)),
  });
  const [before, after] = replacement.split(REDACTED).map(side);
  const length = ({ literal, groups }: ReturnType<typeof side>, match: RegExpExecArray) =>
    groups.reduce((sum, group) => sum + (match[group]?.length ?? 0), literal);
  return hideWithin(pattern, (match) => [length(before!, match), length(after!, match)]);
};

/**
 * Where a PowerShell table whose `@` is at `start` ends: after the `}` that
 * closes it, counting nested braces (`@{a=@{...}}`, `$(if($x){1})`) outside
 * quotes, or the end of the line. A double-quoted string ends at its next
 * quote unescaped by `\`, or also by a backtick when `backtick` is set.
 */
function tableEnd(text: string, start: number, backtick: boolean): number {
  let depth = 0;
  for (let at = start + 1; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      for (at++; at < text.length && text[at] !== '"'; at++) {
        if (text[at] === '\\' || (backtick && text[at] === '`')) at++;
      }
    } else if (char === "'") {
      at = text.indexOf("'", at + 1);
      if (at === -1) return text.length;
    } else if (char === '{') {
      depth++;
    } else if (char === '}' && --depth === 0) {
      return at + 1;
    }
  }
  return text.length;
}

/**
 * Each bare key inside a PowerShell table opened by `@{`, never of an awk or
 * shell block. Whether a backtick escapes a quote decides where the table
 * ends, so it runs to the later of the two readings: hiding too much is safer
 * than showing a key. Each character is read at most twice.
 */
const tableBareKeys = replace(TABLE_BARE_KEY, `$1${REDACTED}`);
function tableKeys(input: Shown): Shown {
  const { text } = input;
  const parts: Shown[] = [];
  let from = 0;
  for (let at = text.indexOf('@{'); at !== -1; at = text.indexOf('@{', from)) {
    const end = Math.max(tableEnd(text, at, false), tableEnd(text, at, true));
    parts.push(part(input, from, at), tableBareKeys(part(input, at, end)));
    from = end;
  }
  if (parts.length === 0) return input;
  parts.push(part(input, from));
  return join(parts);
}

const REDACTIONS: readonly Step[] = [
  // A whole quoted `"--password=a b"` or `"API_KEY=a b"` argument, up to its
  // closing quote. Windows keeps a command line's quotes as typed. It runs first,
  // so no value pattern takes the argument's opening quote for its own value.
  replace(new RegExp(String.raw`"(${ARGUMENT})${QUOTED_BODY}("|$)`, 'gi'), `"$1${REDACTED}$2`),
  replace(new RegExp(String.raw`'(${ARGUMENT})[^']*('|$)`, 'gi'), `'$1${REDACTED}$2`),
  // `scheme://user:pa/ss@host`: a password holding a slash, when what follows
  // the colon is not a port. It stops at a later `://`, so each URL is read once.
  replace(
    /(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/:@'"[\]]+:(?!\d*(?:[/?#\s'"]|$))[^\s@/'"]*\/(?:[^\s@'":]|:(?!\/\/))*@/gi,
    `$1${REDACTED}@`,
  ),
  // `scheme://user:password@host`: the whole userinfo part, to the last `@`
  // before the path, so a password holding `@` is hidden whole.
  replace(/(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/'"]+@/gi, `$1${REDACTED}@`),
  // An `Authorization:` header value, with its scheme word.
  replace(
    new RegExp(String.raw`(authorization\s*:\s*)(?:${SCHEME}\s+)?${AUTHORISATION_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ),
  replace(
    new RegExp(String.raw`(\bbearer\s+)(?!\[redacted\])${AUTHORISATION_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ),
  // `--api-key value`, `--password=value`, `--api-key "a b"`, `-Password:value`,
  // `/password:value` and similar flags. A flag-like word after a space
  // (`--password-stdin -p x`) goes with the word after it, unless that word
  // starts an assignment, which the assignment pattern then hides.
  replace(
    new RegExp(
      String.raw`(\s(?:--?${SECRET_NAME}(?:[:=]|\s+)|/${SECRET_NAME}[:=]))(?:(?<=\s)-[^\s'"]*\s+(?=[^\s-])(?![^\s=]*\s*=))?${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ),
  // `GITHUB_TOKEN=value`, `TOKEN="value"`, PowerShell's `$env:TOKEN = 'value'`
  // and similar assignments. The lookbehind consumes nothing, so a value that
  // ends at a quote leaves that quote to start the next assignment, and an
  // assignment right after a value already hidden is still found.
  replace(
    new RegExp(
      String.raw`((?<=^|[\s'"]|\[redacted\])(?:\$env:)?${SECRET_NAME}\s*=\s*)${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ),
  // The same after `:`, as in npm's `//host/:_authToken=value` or after
  // `$env:`. It runs after the patterns above, so a value it takes in can
  // never hide a name that one of them needed.
  replace(
    new RegExp(String.raw`((?<=:)${SECRET_NAME}\s*=\s*)${LATER_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ),
  // A header such as `X-Api-Key: value` or `Cookie: a=b` after `-H` or
  // `--header`: in double quotes, in single quotes, then as `ps` shows it.
  replace(
    new RegExp(
      String.raw`((?:^|\s)(?:"(?:-H\s*|--header=)|${HEADER_FLAG}")${HEADER_NAME}\s*:\s*)${QUOTED_BODY}("|$)`,
      'g',
    ),
    `$1${REDACTED}$2`,
  ),
  replace(
    new RegExp(
      String.raw`((?:^|\s)(?:'(?:-H\s*|--header=)|${HEADER_FLAG}')${HEADER_NAME}\s*:\s*)[^']*('|$)`,
      'g',
    ),
    `$1${REDACTED}$2`,
  ),
  replace(
    new RegExp(
      String.raw`((?:^|\s)${HEADER_FLAG}${HEADER_NAME}\s*:\s*)(?:${SCHEME}\s+)?${SECRET_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ),
  // A PowerShell table entry such as `-Headers @{ 'X-Api-Key' = 'value' }`, a
  // key set by index (`$h["X-Api-Key"] = ...`), and a bare key in a table.
  replace(
    new RegExp(
      String.raw`((?:^|[\s{;[])(?:"${HEADER_NAME}"|'${HEADER_NAME}')\]?\s*=\s*)${TABLE_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ),
  tableKeys,
  // An assignment right after a shell operator (`cd /x;TOKEN=value`,
  // `(TOKEN=value ...)`) or a URL query's `?` or `&`. It runs last, so a
  // value it takes in can never hide a name that one of the patterns above
  // needed. Its name needs a credential part, as a header's does, with dots
  // allowed between parts, so that `;passed=0` and `?author=x` stay shown.
  replace(
    new RegExp(
      String.raw`((?<=[;&|(?])(?:\$env:)?${PART_NAME}\s*=\s*)(?![;&|(?])${LATER_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ),
];

/** A value as the first rules read it: quoted, or unquoted up to a space or a quote. */
const FIRST_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|[^\s'"]+)`;
/**
 * The seven rules the move dialog first hid values with. They run on their
 * own, and whatever they hide stays hidden (see redactCommand), so that no
 * rule above, which may read quotes in another way, shows what they hid.
 */
const FIRST_RULES: readonly Step[] = [
  replace(new RegExp(String.raw`"(${ARGUMENT})${QUOTED_BODY}("|$)`, 'gi'), `"$1${REDACTED}$2`),
  replace(new RegExp(String.raw`'(${ARGUMENT})[^']*('|$)`, 'gi'), `'$1${REDACTED}$2`),
  replace(/(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, `$1${REDACTED}@`),
  replace(
    new RegExp(String.raw`(authorization\s*:\s*)(?:${SCHEME}\s+)?${FIRST_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ),
  replace(
    new RegExp(String.raw`(\bbearer\s+)(?!\[redacted\])${FIRST_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ),
  replace(
    new RegExp(
      String.raw`(\s(?:--?${SECRET_NAME}(?:[:=]|\s+)|/${SECRET_NAME}[:=]))${FIRST_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ),
  replace(
    new RegExp(
      String.raw`((?<=^|[\s'"]|\[redacted\])(?:\$env:)?${SECRET_NAME}\s*=\s*)${FIRST_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ),
];

/**
 * The text of `widened` with every character that `first` hid hidden too.
 * Each run of hidden characters, `[redacted]` included, then shows as one
 * `[redacted]`. When `first` hid nothing that `widened` shows, `widened` is
 * returned as it is.
 */
function union(widened: Shown, first: Shown, length: number): string {
  const kept = new Uint8Array(length);
  for (const at of first.from) if (at >= 0) kept[at] = 1;
  if (widened.from.every((at) => at < 0 || kept[at] === 1)) return widened.text;
  let text = '';
  let hiding = false;
  for (let index = 0; index < widened.text.length; index++) {
    const at = widened.from[index]!;
    if (at >= 0 && kept[at] === 1) {
      text += widened.text[index];
      hiding = false;
    } else if (!hiding) {
      text += REDACTED;
      hiding = true;
    }
  }
  return text;
}

/**
 * Flags that are a password only for some programs (`-p` names a port for ssh
 * and psql, parents for mkdir and a prompt for claude), each from that tool's
 * own documentation. Each rule rewrites the rest of its program's command.
 */
type ProgramRule = Step;

/** `-pVALUE`, glued: a bare `-p` asks for the password instead. */
const glued = (flag: string): ProgramRule =>
  replace(new RegExp(String.raw`(\s${flag})(?=\S)${SECRET_VALUE}`, 'g'), `$1${REDACTED}`);

/** `-p VALUE` or `-pVALUE`. A value that starts with `-` is the next flag. */
const either = (flag: string): ProgramRule =>
  replace(
    new RegExp(String.raw`(\s${flag}(?:\s+(?=[^\s-])|(?=\S)))${SECRET_VALUE}`, 'g'),
    `$1${REDACTED}`,
  );

/**
 * A registry client's `login -p VALUE`: its other subcommands use `-p` for
 * ports. `login` may follow the client's own options (`--config DIR`,
 * `-H HOST`, `--tls`). An option's value never starts with `-`, so each
 * option is read one way and the check stays linear.
 */
const loginPassword = either('-p');
const LOGIN = /^(?:\s+-[\w-]+(?:=\S*|\s+[^\s-]\S*)?)*\s+login(?=\s|$)/;
const login: ProgramRule = (rest) => (LOGIN.test(rest.text) ? loginPassword(rest) : rest);

/**
 * sshpass runs the command after its own options, which may use `-p` for a
 * port, so only `-p` among sshpass's own leading options counts.
 */
const SSHPASS = new RegExp(
  String.raw`^((?:\s+-(?:[fdP]\s*\S+|[evhV]))*\s+-p(?:\s+|(?=\S)))${SECRET_VALUE}`,
);
const sshpass: ProgramRule = replace(SSHPASS, `$1${REDACTED}`);

/**
 * curl's `-u`, `-U`, `--user` and `--proxy-user` take `user:password`: what
 * follows the first colon goes. A value with no colon (curl asks) stays.
 * Short flags may be grouped, as in `-su`.
 */
const CURL_USER = new RegExp(
  String.raw`(\s(?:-[a-tv-zA-TV-Z]*[uU]|--(?:proxy-)?user)(?:\s+|=)?)(?:("[^":]*:)${QUOTED_BODY}("|$)|('[^':]*:)[^']*('|$)|([^\s"':]*:)${UNQUOTED})`,
  'g',
);
const curl: ProgramRule = hideWithin(CURL_USER, ([, flag = '', dq, dqEnd, sq, sqEnd, plain]) =>
  dq !== undefined
    ? [flag.length + dq.length, dqEnd?.length ?? 0]
    : sq !== undefined
      ? [flag.length + sq.length, sqEnd?.length ?? 0]
      : [flag.length + (plain?.length ?? 0), 0],
);

const rarHeaders = glued('-hp');
const rarFiles = glued('-p');
const rar: ProgramRule = (rest) => rarHeaders(rarFiles(rest));

const PROGRAMS = new Map<string, ProgramRule>([
  ['curl', curl],
  ...MYSQL.map((name): [string, ProgramRule] => [name, glued('-p')]),
  ...SEVEN_ZIP.map((name): [string, ProgramRule] => [name, glued('-p')]),
  ...RAR.map((name): [string, ProgramRule] => [name, rar]),
  ['sshpass', sshpass],
  ...MONGO.map((name): [string, ProgramRule] => [name, either('-p')]),
  ...REGISTRY_CLIENTS.map((name): [string, ProgramRule] => [name, login]),
  ...CAPITAL_P.map((name): [string, ProgramRule] => [name, either('-P')]),
  ...REDIS.map((name): [string, ProgramRule] => [name, either('-a')]),
  ...LDAP.map((name): [string, ProgramRule] => [name, either('-w')]),
]);

const PATH = String.raw`(?:"[^"]*[\\/]|'[^']*[\\/]|[^\s"'|&;()]*[\\/])?`;
/**
 * A `-c` script, `cmd /c`, `/k` or PowerShell's `-Command`, which `ps` shows
 * without its quotes. `-c` is lower case only: `-C` is a directory for git,
 * make and tar, and counts only right after pwsh or powershell, which read it
 * as `-Command`.
 */
const INNER_HEAD = String.raw`\s(?:-c|/[cCkK]|${anyCase('-command')}|-C(?<=\b(?:${words(['pwsh', 'powershell'])})${EXE}["']?\s-C))\s+`;
/** The program itself, `.exe` and a closing quote aside. */
const PROGRAM = String.raw`(${NAMES})(${EXE}["']?)(?=\s|$)`;
/**
 * A program at the head of a command: at the start, after `|`, `&`, `;` or
 * `(`, or after an inner head. Its command runs to the next such operator
 * outside quotes, or to an inner head that names another listed program.
 */
const HEAD = new RegExp(
  String.raw`((?:(?:^|[|&;(])\s*|${INNER_HEAD})${PREFIXES}${PATH})${PROGRAM}((?:"[^"]*(?:"|$)|'[^']*(?:'|$)|(?!${INNER_HEAD}${UNQUOTED_PATH}(?:${NAMES})${EXE}(?:\s|$))[^|&;"'])*)`,
  'g',
);
/** A program right after an opening quote (`bash -c "curl ..."`): its command ends at that quote. */
const QUOTE_HEAD = new RegExp(
  String.raw`(\s(["'])${PREFIXES}${UNQUOTED_PATH})${PROGRAM}((?:(?!\2)[^|&;])*)`,
  'gi',
);

/** Each head's program rule, on the rest of its command (the last group). */
const heads =
  (pattern: RegExp): Step =>
  (input) => {
    const parts: Shown[] = [];
    let last = 0;
    for (const match of matches(pattern, input.text)) {
      const name = match[match.length - 3]!;
      const rest = match[match.length - 1]!;
      const end = match.index + match[0].length;
      const rule = PROGRAMS.get(name.toLowerCase())!;
      parts.push(part(input, last, end - rest.length), rule(part(input, end - rest.length, end)));
      last = end;
    }
    if (parts.length === 0) return input;
    parts.push(part(input, last));
    return join(parts);
  };
const programHeads = heads(HEAD);
const quotedProgramHeads = heads(QUOTE_HEAD);

function programs(input: Shown): Shown {
  return quotedProgramHeads(programHeads(input));
}

/**
 * A command line with credential-looking values replaced by `[redacted]`, so a
 * token passed on the command line never reaches a route reply. It errs towards
 * hiding: a flag such as `--author` or `--passthrough` loses its value too, so
 * does the word after `-H key:` as `ps` shows `grep -H key: file`, so does a
 * host after a userinfo whose query holds `@`, and so does text after a listed
 * program named in quoted prose (`git commit -m "zip -P is the flag"`), which
 * reads as `bash -c "zip -P ..."` does. So does an awk assignment right after
 * `;` (`awk '{a=1;token=$1}'` loses `$1}`), the rest of a URL query after a
 * credential value, the word after a flag-like word after a password flag
 * (`--password-stdin -u me` loses `-u me`), and the rest of the line after a
 * quoted stretch inside a value that ends in `=`, `:` or a space. So does a
 * name after a shell operator or `?` that is the plural of a credential word
 * (`;keys=` and `?keys=`), and whatever the first rules took into a value
 * (`TOKEN=x;mysql -pX` shows as `TOKEN=[redacted] -p[redacted]`).
 * Known gaps: a positional secret or a flag whose name says nothing, a header
 * value with spaces as `ps` shows it (only its first word goes), a header given
 * as httpie's `Name:value` or added with `.Add(...)`, a header whose name holds
 * no credential part (`X-Request-Sig`, `X-Signature`), a name glued from words
 * where the credential word is not at the end or a key or pass has an unlisted
 * prefix (`tokenuser`, `MonkeyKey`), a name that starts with `-` or `.` after a
 * shell operator or `?` (`;-token=x`), an assignment glued after a `{` that
 * opens no table (`{TOKEN=x`), a quoted part glued before more of an unquoted value
 * (`ab"cd ef"gh` keeps ` ef"gh`, `TOKEN=""x` keeps `x`), a chain of empty
 * assignments (`TOKEN= KEY= x`, where the first takes the second's name), a
 * quoted key taken in as an empty value (`TOKEN= "Token"= x`), a URL password
 * holding both `/` and `://`, curl's `-x user:pass@host` without a scheme,
 * `smbclient -U user%password`, a `-C` script after anything but pwsh or
 * powershell, a registry client's option value holding a space before
 * `login`, a path before a listed program right after an empty value
 * (`TOKEN=;/usr/bin/mysql -pX`), and a password flag of a program that is not
 * named at the head of a command (`FOO=1 mysql -pX`, `sudo -u root mysql -pX`)
 * or not in the list above.
 */
export function redactCommand(command: string): string {
  const widened = programs(REDACTIONS.reduce((text, step) => step(text), shown(command)));
  const first = FIRST_RULES.reduce((text, step) => step(text), shown(command));
  return union(widened, first, command.length);
}

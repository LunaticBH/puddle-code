/**
 * Credential-looking values in a command line, replaced by `[redacted]` before
 * the move dialog shows it (SPEC §5, "Migration preflight"). Only the text
 * shown changes: the review's fingerprint hashes the command as it ran.
 *
 * Every pattern takes time linear in the command's length: it runs on the event
 * loop once per listed process, and a Windows command line may hold 32,767
 * characters. So a name is found by a lookahead before it is consumed, a scheme
 * starts only where no scheme character precedes it, a quoted stretch that must
 * close ends at the next quote, and a program's command is scanned once.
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
 * `Password`, `Cookie`, `Session`), a word ending in token or secret
 * (`CSRFToken`), or a kind of key (`apikey`). A word that only holds one, such
 * as `Monkey`, `Author` or `Passthrough`, does not count.
 */
const HEADER_PART = `(?:${[
  `[a-zA-Z0-9]*(?:${words(['token', 'secret'])})[sS]?`,
  `(?:${words(['api', 'access', 'account', 'admin', 'app', 'auth', 'client', 'licence', 'license', 'master', 'pass', 'private', 'secret', 'service', 'session', 'signing', 'subscription'])})?${anyCase('key')}[sS]?`,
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
/** The scheme word of an authorisation value, dropped with the value. */
const SCHEME = `(?:${['bearer', 'basic', 'token', 'digest'].map(anyCase).join('|')})`;

/**
 * The body of a double-quoted value after its opening quote: an escaped
 * character (`\"`) or a doubled quote (`""`, as PowerShell writes one) does not
 * end it, and a quote that never closes runs to the end of the line.
 */
const QUOTED_BODY = String.raw`(?:\\[^]?|""|[^"\\])*`;
/**
 * An unquoted value: up to a space or a quote, then on through a quoted stretch
 * that closes right before a space or the end (`ab"cd ef"`, as Windows reads one
 * argument), or through quotes that more of the value follows (`ab"cd`). A quote
 * followed by a space, the end or a shell operator is left shown: it is most
 * likely the closing quote of an argument that holds the value
 * (`cmd /c "tool --password=abc"`). So is one that starts an assignment
 * (`'TOKEN = x`), which the assignment pattern then hides.
 */
const UNQUOTED = String.raw`[^\s'"]+(?:"[^"]*"(?=\s|$)|'[^']*'(?=\s|$)|(?:["'](?!(?:\$env:)?[\w.-]+\s*=)[^\s'"|&;<>(){}[\],][^\s'"]*)*)`;
/** A value: quoted up to its closing quote, or unquoted as above. */
const SECRET_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|${UNQUOTED})`;
/** A value in a PowerShell table, which ends at `;` or `}` as well. */
const TABLE_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|[^\s'";}]+)`;
/** A flag that takes its value after `=` or `:`, or a `NAME=` assignment. */
const ARGUMENT = String.raw`(?:(?:--?|/)${SECRET_NAME}[:=]|${SECRET_NAME}=)`;
/** `-H` or `--header` before a header, glued or apart. Case is kept: `-h` is help. */
const HEADER_FLAG = String.raw`(?:-H\s*|--header(?:\s+|=))`;

/**
 * A PowerShell table from its `@{`, to its closing `}` outside quotes or the
 * end of the line, and a bare key inside it.
 */
const TABLE = new RegExp(String.raw`@\{(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|[^}"'])*`, 'g');
const TABLE_BARE_KEY = new RegExp(String.raw`([{;]\s*${BARE_KEY}\s*=\s*)${TABLE_VALUE}`, 'g');

type Replacement = string | ((match: string) => string);

const REDACTIONS: ReadonlyArray<[RegExp, Replacement]> = [
  // A whole quoted `"--password=a b"` or `"API_KEY=a b"` argument, up to its
  // closing quote. Windows keeps a command line's quotes as typed. It runs first,
  // so no value pattern takes the argument's opening quote for its own value.
  [new RegExp(String.raw`"(${ARGUMENT})${QUOTED_BODY}("|$)`, 'gi'), `"$1${REDACTED}$2`],
  [new RegExp(String.raw`'(${ARGUMENT})[^']*('|$)`, 'gi'), `'$1${REDACTED}$2`],
  // `scheme://user:pa/ss@host`: a password holding a slash, when what follows
  // the colon is not a port. It stops at a later `://`, so each URL is read once.
  [
    /(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/:@'"[\]]+:(?!\d*(?:[/?#\s'"]|$))[^\s@/'"]*\/(?:[^\s@'":]|:(?!\/\/))*@/gi,
    `$1${REDACTED}@`,
  ],
  // `scheme://user:password@host`: the whole userinfo part, to the last `@`
  // before the path, so a password holding `@` is hidden whole.
  [/(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/'"]+@/gi, `$1${REDACTED}@`],
  // An `Authorization:` header value, with its scheme word.
  [
    new RegExp(String.raw`(authorization\s*:\s*)(?:${SCHEME}\s+)?${SECRET_VALUE}`, 'gi'),
    `$1${REDACTED}`,
  ],
  [new RegExp(String.raw`(\bbearer\s+)(?!\[redacted\])${SECRET_VALUE}`, 'gi'), `$1${REDACTED}`],
  // `--api-key value`, `--password=value`, `--api-key "a b"`, `-Password:value`,
  // `/password:value` and similar flags.
  [
    new RegExp(
      String.raw`(\s(?:--?${SECRET_NAME}(?:[:=]|\s+)|/${SECRET_NAME}[:=]))${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  // `GITHUB_TOKEN=value`, `TOKEN="value"`, PowerShell's `$env:TOKEN = 'value'`
  // and similar assignments, also after `:` (npm's `//host/:_authToken=value`).
  // The lookbehind consumes nothing, so a value that ends at a quote leaves
  // that quote to start the next assignment, and an assignment right after a
  // value already hidden is still found.
  [
    new RegExp(
      String.raw`((?<=^|[\s'":]|\[redacted\])(?:\$env:)?${SECRET_NAME}\s*=\s*)${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  // A header such as `X-Api-Key: value` or `Cookie: a=b` after `-H` or
  // `--header`: in double quotes, in single quotes, then as `ps` shows it.
  [
    new RegExp(
      String.raw`((?:^|\s)(?:"(?:-H\s*|--header=)|${HEADER_FLAG}")${HEADER_NAME}\s*:\s*)${QUOTED_BODY}("|$)`,
      'g',
    ),
    `$1${REDACTED}$2`,
  ],
  [
    new RegExp(
      String.raw`((?:^|\s)(?:'(?:-H\s*|--header=)|${HEADER_FLAG}')${HEADER_NAME}\s*:\s*)[^']*('|$)`,
      'g',
    ),
    `$1${REDACTED}$2`,
  ],
  [
    new RegExp(
      String.raw`((?:^|\s)${HEADER_FLAG}${HEADER_NAME}\s*:\s*)(?:${SCHEME}\s+)?${SECRET_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  // A PowerShell table entry such as `-Headers @{ 'X-Api-Key' = 'value' }`, a
  // key set by index (`$h["X-Api-Key"] = ...`), and a bare key after the `{`
  // or a `;` of a table opened by `@{`, never of an awk or shell block.
  [
    new RegExp(
      String.raw`((?:^|[\s{;[])(?:"${HEADER_NAME}"|'${HEADER_NAME}')\]?\s*=\s*)${TABLE_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  [TABLE, (table) => table.replace(TABLE_BARE_KEY, `$1${REDACTED}`)],
];

/**
 * Flags that are a password only for some programs (`-p` names a port for ssh
 * and psql, parents for mkdir and a prompt for claude), each from that tool's
 * own documentation. Each rule rewrites the rest of its program's command.
 */
type ProgramRule = (rest: string) => string;

/** `-pVALUE`, glued: a bare `-p` asks for the password instead. */
const glued = (flag: string): ProgramRule => {
  const pattern = new RegExp(String.raw`(\s${flag})(?=\S)${SECRET_VALUE}`, 'g');
  return (rest) => rest.replace(pattern, `$1${REDACTED}`);
};

/** `-p VALUE` or `-pVALUE`. A value that starts with `-` is the next flag. */
const either = (flag: string): ProgramRule => {
  const pattern = new RegExp(String.raw`(\s${flag}(?:\s+(?=[^\s-])|(?=\S)))${SECRET_VALUE}`, 'g');
  return (rest) => rest.replace(pattern, `$1${REDACTED}`);
};

/**
 * A registry client's `login -p VALUE`: its other subcommands use `-p` for
 * ports. `login` may follow the client's own options (`--config DIR`,
 * `-H HOST`, `--tls`). An option's value never starts with `-`, so each
 * option is read one way and the check stays linear.
 */
const loginPassword = either('-p');
const LOGIN = /^(?:\s+-[\w-]+(?:=\S*|\s+[^\s-]\S*)?)*\s+login(?=\s|$)/;
const login: ProgramRule = (rest) => (LOGIN.test(rest) ? loginPassword(rest) : rest);

/**
 * sshpass runs the command after its own options, which may use `-p` for a
 * port, so only `-p` among sshpass's own leading options counts.
 */
const SSHPASS = new RegExp(
  String.raw`^((?:\s+-(?:[fdP]\s*\S+|[evhV]))*\s+-p(?:\s+|(?=\S)))${SECRET_VALUE}`,
);
const sshpass: ProgramRule = (rest) => rest.replace(SSHPASS, `$1${REDACTED}`);

/**
 * curl's `-u`, `-U`, `--user` and `--proxy-user` take `user:password`: what
 * follows the first colon goes. A value with no colon (curl asks) stays.
 * Short flags may be grouped, as in `-su`.
 */
const CURL_USER = new RegExp(
  String.raw`(\s(?:-[a-tv-zA-TV-Z]*[uU]|--(?:proxy-)?user)(?:\s+|=)?)(?:("[^":]*:)${QUOTED_BODY}("|$)|('[^':]*:)[^']*('|$)|([^\s"':]*:)${UNQUOTED})`,
  'g',
);
const curl: ProgramRule = (rest) =>
  rest.replace(
    CURL_USER,
    (
      _match,
      flag: string,
      dq?: string,
      dqEnd?: string,
      sq?: string,
      sqEnd?: string,
      plain?: string,
    ) =>
      dq !== undefined
        ? `${flag}${dq}${REDACTED}${dqEnd}`
        : sq !== undefined
          ? `${flag}${sq}${REDACTED}${sqEnd}`
          : `${flag}${plain}${REDACTED}`,
  );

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
const rarHeaders = glued('-hp');
const rarFiles = glued('-p');
const rar: ProgramRule = (rest) => rarHeaders(rarFiles(rest));

const PROGRAMS = new Map<string, ProgramRule>([
  ['curl', curl],
  ...MYSQL.map((name): [string, ProgramRule] => [name, glued('-p')]),
  ...['7z', '7za', '7zr', '7zz'].map((name): [string, ProgramRule] => [name, glued('-p')]),
  ['rar', rar],
  ['unrar', rar],
  ['sshpass', sshpass],
  ...MONGO.map((name): [string, ProgramRule] => [name, either('-p')]),
  ...['docker', 'podman', 'nerdctl', 'buildah', 'skopeo'].map((name): [string, ProgramRule] => [
    name,
    login,
  ]),
  ...['zip', 'unzip', 'sqlcmd', 'bcp'].map((name): [string, ProgramRule] => [name, either('-P')]),
  ...['redis-cli', 'valkey-cli'].map((name): [string, ProgramRule] => [name, either('-a')]),
  ...LDAP.map((name): [string, ProgramRule] => [name, either('-w')]),
]);

/**
 * Longest first, so that `mysqldump` is tried before `mysql`. Every name, word
 * and `.exe` below is in any case, while HEAD itself keeps case for `-c`.
 */
const NAMES = words([...PROGRAMS.keys()].sort((a, b) => b.length - a.length));
const EXE = String.raw`(?:\.${anyCase('exe')})?`;
/** Words that run the program after them, without options of their own. */
const PREFIXES = String.raw`(?:(?:${words(['sudo', 'doas', 'env', 'exec', 'nohup', 'time', 'command', 'xargs'])})\s+)*`;
const PATH = String.raw`(?:"[^"]*[\\/]|'[^']*[\\/]|[^\s"'|&;()]*[\\/])?`;
const UNQUOTED_PATH = String.raw`(?:[^\s"'|&;()]*[\\/])?`;
/**
 * A `-c` script, `cmd /c`, `/k` or PowerShell's `-Command`, which `ps` shows
 * without its quotes. `-c` is lower case only: `-C` is a directory for git,
 * make and tar.
 */
const INNER_HEAD = String.raw`\s(?:-c|/[cCkK]|${anyCase('-command')})\s+`;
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

function programs(command: string): string {
  const rewrite = (prefix: string, name: string, suffix: string, rest: string) =>
    `${prefix}${name}${suffix}${PROGRAMS.get(name.toLowerCase())!(rest)}`;
  return command
    .replace(HEAD, (_match, prefix: string, name: string, suffix: string, rest: string) =>
      rewrite(prefix, name, suffix, rest),
    )
    .replace(
      QUOTE_HEAD,
      (_match, prefix: string, _quote: string, name: string, suffix: string, rest: string) =>
        rewrite(prefix, name, suffix, rest),
    );
}

/**
 * A command line with credential-looking values replaced by `[redacted]`, so a
 * token passed on the command line never reaches a route reply. It errs towards
 * hiding: a flag such as `--author` or `--passthrough` loses its value too, so
 * does the word after `-H key:` as `ps` shows `grep -H key: file`, so does a
 * host after a userinfo whose query holds `@`, and so does text after a listed
 * program named in quoted prose (`git commit -m "zip -P is the flag"`), which
 * reads as `bash -c "zip -P ..."` does.
 * Known gaps: a positional secret or a flag whose name says nothing, a header
 * value with spaces as `ps` shows it (only its first word goes), a header given
 * as httpie's `Name:value` or added with `.Add(...)`, a header whose name holds
 * no credential part (`X-Request-Sig`), a quoted part glued before more of an
 * unquoted value (`ab"cd ef"gh` keeps ` ef"gh`), a URL password holding both
 * `/` and `://`, curl's `-x user:pass@host` without a scheme,
 * `smbclient -U user%password`, a `-C` script (only PowerShell reads `-C` as
 * `-Command`), a registry client's option value holding a space before
 * `login`, and a password flag of a program that is not named at the head of a
 * command (`FOO=1 mysql -pX`, `sudo -u root mysql -pX`) or not in the list
 * above.
 */
export function redactCommand(command: string): string {
  return programs(
    REDACTIONS.reduce(
      (text, [pattern, replacement]) =>
        typeof replacement === 'string'
          ? text.replace(pattern, replacement)
          : text.replace(pattern, replacement),
      command,
    ),
  );
}

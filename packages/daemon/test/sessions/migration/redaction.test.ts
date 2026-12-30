import { describe, expect, it } from 'vitest';
import { redactCommand } from '../../../src/sessions/migration/redaction.js';

// Every value here is made up and matches no real provider's format.
describe('command redaction of the gaps left on 2026-12-29', () => {
  it.each([
    // A header whose name says key, token, secret, auth, password or cookie,
    // after -H or --header, in any quoting.
    ['curl -H "X-Api-Key: S3CR3T" https://h', 'curl -H "X-Api-Key: [redacted]" https://h'],
    ['curl -H "X-Auth-Token: ab cd" https://h', 'curl -H "X-Auth-Token: [redacted]" https://h'],
    ["curl -H 'X-Api-Key: ab cd' https://h", "curl -H 'X-Api-Key: [redacted]' https://h"],
    // As `ps` shows it, the shell's quotes gone.
    ['curl -H X-Api-Key: S3CR3T https://h', 'curl -H X-Api-Key: [redacted] https://h'],
    ['curl -H X-Api-Key:S3CR3T https://h', 'curl -H X-Api-Key:[redacted] https://h'],
    ['curl -H"X-Api-Key: S3CR3T" https://h', 'curl -H"X-Api-Key: [redacted]" https://h'],
    [
      'curl --header "Cookie: sid=S3CR3T; theme=dark" https://h',
      'curl --header "Cookie: [redacted]" https://h',
    ],
    [
      'wget --header="X-Api-Key: S3CR3T" https://h',
      'wget --header="X-Api-Key: [redacted]" https://h',
    ],
    [
      'wget "--header=X-Api-Key: S3CR3T" https://h',
      'wget "--header=X-Api-Key: [redacted]" https://h',
    ],
    [
      'curl -H "X-Client-Secret: S3CR3T" -H "X-Session-Password: S3CR3T" https://h',
      'curl -H "X-Client-Secret: [redacted]" -H "X-Session-Password: [redacted]" https://h',
    ],
    [
      'curl -H X-Upstream-Auth: Bearer S3CR3T https://h',
      'curl -H X-Upstream-Auth: [redacted] https://h',
    ],
    // A PowerShell -Headers table, and a key set by index.
    [
      "Invoke-RestMethod -Uri https://h -Headers @{ 'X-Api-Key' = 'S3CR3T' }",
      "Invoke-RestMethod -Uri https://h -Headers @{ 'X-Api-Key' = [redacted] }",
    ],
    [
      `irm https://h -Headers @{"X-Api-Key"="S3CR3T";Cookie='sid=S3CR3T'}`,
      `irm https://h -Headers @{"X-Api-Key"=[redacted];Cookie=[redacted]}`,
    ],
    [
      'irm https://h -Headers @{Authorization="Bearer S3CR3T"}',
      'irm https://h -Headers @{Authorization=[redacted]}',
    ],
    [`$h["X-Api-Key"] = "S3CR3T"; irm https://h`, `$h["X-Api-Key"] = [redacted]; irm https://h`],
    // curl's user and password: what follows the first colon.
    ['curl -u user:S3CR3T https://h', 'curl -u user:[redacted] https://h'],
    ['curl -uuser:S3CR3T https://h', 'curl -uuser:[redacted] https://h'],
    ['curl -su user:S3CR3T https://h', 'curl -su user:[redacted] https://h'],
    ['curl -U user:S3CR3T https://h', 'curl -U user:[redacted] https://h'],
    ['curl --user user:S3CR3T https://h', 'curl --user user:[redacted] https://h'],
    ['curl --user user:pass:word https://h', 'curl --user user:[redacted] https://h'],
    [
      'curl --proxy-user user:S3CR3T -x http://proxy:3128 https://h',
      'curl --proxy-user user:[redacted] -x http://proxy:3128 https://h',
    ],
    ['curl -u "user:ab cd" https://h', 'curl -u "user:[redacted]" https://h'],
    ["curl -u 'user:ab cd' https://h", "curl -u 'user:[redacted]' https://h"],
    ['/usr/bin/curl -u user:S3CR3T https://h', '/usr/bin/curl -u user:[redacted] https://h'],
    [
      '"C:\\Windows\\System32\\curl.exe" -u user:S3CR3T https://h',
      '"C:\\Windows\\System32\\curl.exe" -u user:[redacted] https://h',
    ],
    ['CURL.EXE -u user:S3CR3T https://h', 'CURL.EXE -u user:[redacted] https://h'],
    ['ls | curl -u user:S3CR3T https://h', 'ls | curl -u user:[redacted] https://h'],
    ['make && curl -u user:S3CR3T https://h', 'make && curl -u user:[redacted] https://h'],
    ['true; curl -u user:S3CR3T https://h', 'true; curl -u user:[redacted] https://h'],
    ['sudo curl -u user:S3CR3T https://h', 'sudo curl -u user:[redacted] https://h'],
    ['bash -c "curl -u user:S3CR3T https://h"', 'bash -c "curl -u user:[redacted] https://h"'],
    ["eval 'curl -u user:S3CR3T https://h'", "eval 'curl -u user:[redacted] https://h'"],
    // `ps` drops the quotes of a `-c` script.
    ['sh -c curl -u user:S3CR3T https://h', 'sh -c curl -u user:[redacted] https://h'],
    ['cmd /c curl -u user:S3CR3T https://h', 'cmd /c curl -u user:[redacted] https://h'],
    // curl's own -c (a cookie jar) does not end its command.
    ['curl -c jar.txt -u user:S3CR3T https://h', 'curl -c jar.txt -u user:[redacted] https://h'],
    // A URL's userinfo runs to the last @ before its path, and may hold a slash.
    ['git clone https://user:p@ss@host/repo', 'git clone https://[redacted]@host/repo'],
    ['git clone https://user:ab/cd@host/repo', 'git clone https://[redacted]@host/repo'],
    ['git clone https://user:a/b@c@host/repo', 'git clone https://[redacted]@host/repo'],
    ['git clone https://user:ab/cd@host/@scope/x', 'git clone https://[redacted]@host/@scope/x'],
    // An unquoted value that holds a quote.
    ['tool --password=ab"cd run', 'tool --password=[redacted] run'],
    ["tool --password=ab'cd run", 'tool --password=[redacted] run'],
    ['tool --password=ab"cd ef" run', 'tool --password=[redacted] run'],
    ['API_KEY=ab"cd node x', 'API_KEY=[redacted] node x'],
    // -p and its kin, only where the program's own documentation makes it a password.
    ['mysql -uroot -pS3CR3T app', 'mysql -uroot -p[redacted] app'],
    ['mysqldump -pS3CR3T app', 'mysqldump -p[redacted] app'],
    ['mariadb -p"ab cd" app', 'mariadb -p[redacted] app'],
    [
      '"C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe" -uroot -pS3CR3T',
      '"C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe" -uroot -p[redacted]',
    ],
    ['sshpass -p S3CR3T ssh -p 2222 user@host', 'sshpass -p [redacted] ssh -p 2222 user@host'],
    ['sshpass -e -pS3CR3T ssh host', 'sshpass -e -p[redacted] ssh host'],
    ['mongosh -u admin -p S3CR3T --port 27017', 'mongosh -u admin -p [redacted] --port 27017'],
    ['mongodump -u admin -p S3CR3T', 'mongodump -u admin -p [redacted]'],
    [
      'docker login -u user -p S3CR3T registry.test',
      'docker login -u user -p [redacted] registry.test',
    ],
    ['podman login -p S3CR3T registry.test', 'podman login -p [redacted] registry.test'],
    ['zip -P S3CR3T out.zip a.txt', 'zip -P [redacted] out.zip a.txt'],
    ['unzip -P S3CR3T in.zip', 'unzip -P [redacted] in.zip'],
    ['7z x -pS3CR3T in.7z', '7z x -p[redacted] in.7z'],
    ['rar a -hpS3CR3T out.rar dir', 'rar a -hp[redacted] out.rar dir'],
    ['sqlcmd -S db -U sa -P S3CR3T', 'sqlcmd -S db -U sa -P [redacted]'],
    ['redis-cli -h host -p 6379 -a S3CR3T', 'redis-cli -h host -p 6379 -a [redacted]'],
    [
      'ldapsearch -x -D cn=admin -w S3CR3T -p 389',
      'ldapsearch -x -D cn=admin -w [redacted] -p 389',
    ],
  ])('%s', (command, redacted) => {
    expect(redactCommand(command)).toBe(redacted);
  });

  // Ordinary text near the new patterns stays shown.
  it.each([
    'curl -H "Accept: application/json" https://h',
    'curl -H "Content-Type: text/plain" -H X-Request-Id: 42 https://h',
    'irm https://h -Headers @{ Accept = "text/html"; "X-Request-Id" = "42" }',
    'du -h /tmp',
    'docker run -u 1000:1000 image',
    'git push -u origin main',
    'python -u server.py',
    'sudo -u postgres psql -p 5432 app',
    'curl -u user https://h:8443/x',
    'curl -o out:file https://h',
    'npm view https://registry.npmjs.org/@types/node',
    'curl http://host:8080/@scope/pkg',
    'curl http://[::1]:8080/a@b',
    'open file://C:/Users/a@b/x',
    'curl https://host/path@v2',
    'cmd /c "tool --name=abc" && echo done',
    'mkdir -p /tmp/x',
    'ssh -p 2222 host',
    'psql -p 5432 app',
    'claude -p "hello there"',
    'scp -P 2222 f host:',
    'git commit -p',
    'docker run -p 8080:80 image',
    'docker login -u user registry.test && docker run -p 8080:80 image',
    'mysql -u root -p app',
    'mongosh -u admin -p --port 27017',
    'sshpass -f pw.txt ssh -p 2222 host',
    '7z x -p in.7z',
    'sqlcmd -S db -p',
    'redis-cli -p 6379',
  ])('keeps %s', (command) => {
    expect(redactCommand(command)).toBe(command);
  });

  it('keeps the closing quote of an argument that holds the value', () => {
    expect(redactCommand('cmd /c "tool --password=abc" && echo done')).toBe(
      'cmd /c "tool --password=[redacted]" && echo done',
    );
    expect(redactCommand('cmd /c "tool --password=abc" "next arg"')).toBe(
      'cmd /c "tool --password=[redacted]" "next arg"',
    );
  });

  // Each new pattern is linear too: 32,767 characters, the longest Windows
  // command line, of the runs each one could stumble on.
  it('takes linear time on hostile command lines for the new patterns', () => {
    const fill = (unit: string, prefix = '') => (prefix + unit.repeat(32_767)).slice(0, 32_767);
    const inputs = [
      fill('"'),
      fill("'"),
      fill('""'),
      fill(`"'`),
      fill('a"'),
      fill('a"', ' --key='),
      fill(' --key a"'),
      fill(' --key a\\"'),
      fill(' --key=a" '),
      fill('@'),
      fill('@', 'a://'),
      fill('@', 'a://u:'),
      fill('/', 'a://u:x'),
      fill('a://u:x/'),
      fill('a://u:x/@'),
      fill(':@/'),
      fill(' -H'),
      fill(' -H "'),
      fill(" -H '"),
      fill(' -H key:'),
      fill('key', ' -H '),
      fill('key', ' -H "'),
      fill(' --header='),
      fill(' -H "key: \\'),
      fill(";'key'="),
      fill('"key"='),
      fill('["key"]='),
      fill('{key=a;'),
      fill(';', '@{'),
      fill(' ', '@{'),
      fill(' -u'),
      fill(' -u a:', 'curl'),
      fill('curl -u '),
      fill('|curl'),
      fill('| curl -u a:b'),
      fill(';mysql -p'),
      fill(' "curl'),
      fill(` "curl -c curl`),
      fill(' -c curl'),
      fill(' -c "'),
      fill('/', 'curl "'),
      fill('/', ';"'),
      fill('sudo '),
      fill(' -p x', 'sshpass'),
      fill(' -f x', 'sshpass'),
      fill('x', '"C:\\'),
    ];
    for (const input of inputs) {
      const start = performance.now();
      redactCommand(input);
      expect(performance.now() - start, input.slice(0, 16)).toBeLessThan(100);
    }
  });
});

describe('command redaction after the check of 2026-12-29', () => {
  it.each([
    // `login` after the registry client's own leading options.
    [
      'docker --config /x login -u me -p S3CR3T reg.test',
      'docker --config /x login -u me -p [redacted] reg.test',
    ],
    ['docker -H tcp://h.test login -p S3CR3T', 'docker -H tcp://h.test login -p [redacted]'],
    ['docker --tls login -p S3CR3T reg.test', 'docker --tls login -p [redacted] reg.test'],
    ['podman --log-level=info login -pS3CR3T', 'podman --log-level=info login -p[redacted]'],
    // An assignment after `:`, as in an npm registry setting.
    [
      'npm config set //registry.test/:_authToken=S3CR3T',
      'npm config set //registry.test/:_authToken=[redacted]',
    ],
    // A header part that names a session, a kind of key or ends in token.
    ['curl -H "X-Session-Id: S3CR3T" https://h', 'curl -H "X-Session-Id: [redacted]" https://h'],
    ['curl -H "apikey: S3CR3T" https://h', 'curl -H "apikey: [redacted]" https://h'],
    ['curl -H "X-CSRFToken: S3CR3T" https://h', 'curl -H "X-CSRFToken: [redacted]" https://h'],
    [`$h["X_API_KEY"] = "S3CR3T"`, `$h["X_API_KEY"] = [redacted]`],
    // A bare key inside a PowerShell table, after `;` too.
    [
      'irm https://h -Headers @{ Accept = "text/html"; X-Api-Key = "S3CR3T" }',
      'irm https://h -Headers @{ Accept = "text/html"; X-Api-Key = [redacted] }',
    ],
    // `/C` and `-Command` keep any case.
    ['cmd /C curl -u user:S3CR3T https://h', 'cmd /C curl -u user:[redacted] https://h'],
    [
      'pwsh -COMMAND curl -u user:S3CR3T https://h',
      'pwsh -COMMAND curl -u user:[redacted] https://h',
    ],
  ])('%s', (command, redacted) => {
    expect(redactCommand(command)).toBe(redacted);
  });

  it.each([
    // `-C` is a directory flag (git, make, tar), not a `-c` script.
    'git -C mongo log -p main',
    'git -C mysql log -pretty',
    'make -C zip -P 4',
    'tar -C zip -xf a.tar',
    // A brace that does not open a PowerShell table.
    "awk '{author=$1; print author}' file.txt",
    "awk '{token=$1; print token}' file.txt",
    // A header word inside another word.
    'curl -H "X-Monkey-Id: 42" https://h',
    'curl -H "X-Author: someone" https://h',
    'curl -H X-Passthrough: 1 https://h',
    // A registry client's options before another subcommand.
    'docker --config /x run -p 8080:80 image',
  ])('keeps %s', (command) => {
    expect(redactCommand(command)).toBe(command);
  });

  it('takes linear time on hostile command lines for the changed patterns', () => {
    const fill = (unit: string, prefix = '') => (prefix + unit.repeat(32_767)).slice(0, 32_767);
    const inputs = [
      fill(' -a b', 'docker'),
      fill(' -a -b', 'docker'),
      fill(' --x=y', 'docker'),
      fill(' --x= ', 'docker'),
      fill(' -C curl'),
      fill(' -c -C curl'),
      fill('a-', ' -H "'),
      fill('a_', ' -H "'),
      fill('a-token', ' -H '),
      fill('-key', ' -H "x'),
      fill(';a-', '@{'),
      fill('; a = b', '@{'),
      fill('"a', '@{'),
      fill('\\"', '@{"'),
      fill('@{'),
      fill('{a=b;'),
      fill(':key='),
      fill(':a'),
    ];
    for (const input of inputs) {
      const start = performance.now();
      redactCommand(input);
      expect(performance.now() - start, input.slice(0, 16)).toBeLessThan(100);
    }
  });
});

describe('command redaction after the second check of 2026-12-29', () => {
  it.each([
    // A header or table key part that ends in a credential word, or names a
    // kind of key or pass.
    ['curl -H "X-HmacKey: S3CR3T" https://h', 'curl -H "X-HmacKey: [redacted]" https://h'],
    [
      'curl -H "X-EncryptionKey: S3CR3T" https://h',
      'curl -H "X-EncryptionKey: [redacted]" https://h',
    ],
    ['curl -H "X-SharedKey: S3CR3T" https://h', 'curl -H "X-SharedKey: [redacted]" https://h'],
    [
      'curl -H "X-SessionCookie: S3CR3T" https://h',
      'curl -H "X-SessionCookie: [redacted]" https://h',
    ],
    ['curl -H "X-AuthCookie: S3CR3T" https://h', 'curl -H "X-AuthCookie: [redacted]" https://h'],
    ['curl -H "X-BasicAuth: S3CR3T" https://h', 'curl -H "X-BasicAuth: [redacted]" https://h'],
    [
      'curl -H "X-UserPassword: S3CR3T" https://h',
      'curl -H "X-UserPassword: [redacted]" https://h',
    ],
    ['curl -H "X-AdminPwd: S3CR3T" https://h', 'curl -H "X-AdminPwd: [redacted]" https://h'],
    [
      'curl -H "X-KeyPassphrase: S3CR3T" https://h',
      'curl -H "X-KeyPassphrase: [redacted]" https://h',
    ],
    [
      'curl -H "X-ProxyAuthorization: S3CR3T" https://h',
      'curl -H "X-ProxyAuthorization: [redacted]" https://h',
    ],
    [
      "iwr https://h -Headers @{'DbPassword'='S3CR3T'}",
      "iwr https://h -Headers @{'DbPassword'=[redacted]}",
    ],
    [
      "iwr https://h -Body @{user='a';AdminPassword='S3CR3T'}",
      "iwr https://h -Body @{user='a';AdminPassword=[redacted]}",
    ],
    [
      'iwr https://h -Body @{RootPassword=S3CR3T}',
      'iwr https://h -Body @{RootPassword=[redacted]}',
    ],
    ['iwr https://h -Body @{StorePass=S3CR3T}', 'iwr https://h -Body @{StorePass=[redacted]}'],
    // A value never takes in a later bearer value or Authorization header.
    ['echo bearer a"bearer S3CR3T', 'echo bearer [redacted]"bearer [redacted]'],
    ['echo authorization:a"bearer S3CR3T', 'echo authorization:[redacted]"bearer [redacted]'],
    ["echo authorization:a'bearer S3CR3T", "echo authorization:[redacted]'bearer [redacted]"],
    [
      'echo authorization:a"authorization: S3CR3T',
      'echo authorization:[redacted]"authorization: [redacted]',
    ],
    // A quoted stretch that ends in a name whose value its closing quote opens.
    ['tool --password=ab" --api-key= " S3CR3T', 'tool --password=[redacted]'],
    // An assignment after `:` never takes in the next assignment's name.
    ['x :key=""" TOKEN="S3CR3T"', 'x :key=[redacted]'],
    // A table read to its own closing brace, past nesting, a subexpression and
    // a backtick escape.
    [
      "iwr https://h -Headers @{a=@{ApiKey='S3CR3T'};Token='S3CR3T'}",
      'iwr https://h -Headers @{a=@{ApiKey=[redacted]};Token=[redacted]}',
    ],
    [
      "iwr https://h -Headers @{Note=$(if($x){1}else{2});ApiKey='S3CR3T'}",
      'iwr https://h -Headers @{Note=$(if($x){1}else{2});ApiKey=[redacted]}',
    ],
    [
      'iwr https://h -Headers @{Note=$(@{x=1});ApiKey=S3CR3T}',
      'iwr https://h -Headers @{Note=$(@{x=1});ApiKey=[redacted]}',
    ],
    [
      'iwr https://h -Headers @{Note="a`"}";ApiKey=S3CR3T}',
      'iwr https://h -Headers @{Note="a`"}";ApiKey=[redacted]}',
    ],
    // An assignment after a shell operator or in a URL query.
    ['cd /x;TOKEN=S3CR3T ./run', 'cd /x;TOKEN=[redacted] ./run'],
    [
      "sh -c 'cd /x;GITHUB_TOKEN=S3CR3T ./deploy'",
      "sh -c 'cd /x;GITHUB_TOKEN=[redacted] ./deploy'",
    ],
    ['cd /x&&TOKEN=S3CR3T ./run', 'cd /x&&TOKEN=[redacted] ./run'],
    ['cd /x|TOKEN=S3CR3T ./run', 'cd /x|TOKEN=[redacted] ./run'],
    ['(TOKEN=S3CR3T ./run)', '(TOKEN=[redacted] ./run)'],
    ["$a=1;$env:TOKEN='S3CR3T'", '$a=1;$env:TOKEN=[redacted]'],
    ['curl https://h.test:8080/a?token=S3CR3T', 'curl https://h.test:8080/a?token=[redacted]'],
    [
      'curl "https://api.test/x?format=json&api_key=S3CR3T"',
      'curl "https://api.test/x?format=json&api_key=[redacted]"',
    ],
    // A value never takes in a shell operator that starts a listed program.
    ['x:token=;mysql -pS3CR3T', 'x:token=;mysql -p[redacted]'],
    ['curl -H Session:;mysql -pS3CR3T', 'curl -H Session:;mysql -p[redacted]'],
    ['iwr @{session=|redis-cli -a S3CR3T}', 'iwr @{session=|redis-cli -a [redacted]'],
    // The first rules hide `;mysql` as part of the value, so it stays hidden.
    ['TOKEN=;mysql -pS3CR3T', 'TOKEN=[redacted] -p[redacted]'],
    ['TOKEN=x;mysql -pS3CR3T', 'TOKEN=[redacted] -p[redacted]'],
    ['tool --password=;S3CR3T', 'tool --password=[redacted]'],
    // A flag-like word after a password flag goes with the word after it.
    ['docker login --password-stdin -p S3CR3T', 'docker login --password-stdin [redacted]'],
    ['tool --password -S3CR3T', 'tool --password [redacted]'],
    // `-C` after pwsh or powershell is `-Command`.
    ['pwsh -C mysql -pS3CR3T', 'pwsh -C mysql -p[redacted]'],
    ['powershell.exe -C mysql -pS3CR3T', 'powershell.exe -C mysql -p[redacted]'],
  ])('%s', (command, redacted) => {
    expect(redactCommand(command)).toBe(redacted);
  });

  it.each([
    // A part that only holds a credential word in its middle, or a key or
    // pass with an unlisted prefix.
    'curl -H "X-Cache-Bypass: 1" https://h',
    'curl -H "X-Turkey: 1" https://h',
    // An ordinary query and an awk block after a table.
    'curl https://api.test/x?x=1&y=2',
    "iwr @{a=1} https://h | awk '{token=$1}'",
    // `-C` after any other program is still a directory.
    'git -C pwsh log -p main',
  ])('keeps %s', (command) => {
    expect(redactCommand(command)).toBe(command);
  });

  it('hides on purpose an awk assignment right after `;`', () => {
    expect(redactCommand("awk '{a=1;token=$1}' file.txt")).toBe(
      "awk '{a=1;token=[redacted]' file.txt",
    );
  });

  it('takes linear time on hostile command lines for the patterns changed again', () => {
    const fill = (unit: string, prefix = '') => (prefix + unit.repeat(32_767)).slice(0, 32_767);
    const inputs = [
      fill(';'),
      fill(';mysql '),
      fill(' ;mysql'),
      fill('token=;mysql '),
      fill(';sudo mysql '),
      fill(';token=', 'cd'),
      fill('?a=', 'curl '),
      fill('{'),
      fill('}', '@{'),
      fill('@{a=@{'),
      fill('`"', '@{"'),
      fill('"`', '@{'),
      fill('$(', '@{'),
      fill('xpassword-', ' -H "'),
      fill('ApiKey', ' -H '),
      fill('storepass_', '@{'),
      fill('a" --key= "', 'token='),
      fill('a"=" ', 'token='),
      fill('a"bearer ', 'authorization:'),
      fill('a"authorization:', 'bearer '),
      fill(' --password -x'),
      fill(' --password -x y'),
      fill(' pwsh -C'),
      fill(' pwsh -C mysql'),
      fill(' -c 7z'),
      fill(' -c mysql', 'curl'),
    ];
    for (const input of inputs) {
      const start = performance.now();
      redactCommand(input);
      expect(performance.now() - start, input.slice(0, 16)).toBeLessThan(100);
    }
  });
});

describe('command redaction after the third check of 2026-12-30', () => {
  it.each([
    // What the first seven rules hid stays hidden, however the later rules
    // read the quotes: a quoted stretch that takes in a later name and its
    // opening quote of the other kind,
    ['echo bearer b" key=\'" S3CR3T', 'echo bearer [redacted]'],
    ["echo 'key='token=\"' S3CR3T", "echo 'key=[redacted]"],
    // an inner value that takes a quoted stretch, so the outer quoted value
    // closes at a later quote,
    ['key=" -KEY=X"y" key="S3CR3T', 'key=[redacted]'],
    ["tool -KeY - ' secret='S3CR3T", 'tool -KeY [redacted]'],
    // and a URL userinfo that starts with `@`.
    ['git clone x://@Authorization:@S3CR3T/r', 'git clone x://[redacted]'],
    // A table read past its nested braces, for a key only the table counts.
    [
      "iwr https://h -Headers @{a=@{x=1}; Cookie='S3CR3T'}",
      'iwr https://h -Headers @{a=@{x=1}; Cookie=[redacted]}',
    ],
    [
      "iwr https://h -Headers @{Note=$(if($x){1}else{2}); Session='S3CR3T'}",
      'iwr https://h -Headers @{Note=$(if($x){1}else{2}); Session=[redacted]}',
    ],
    // A name after a shell operator with dots between its parts.
    ['cd /x;db.password=S3CR3T ./run', 'cd /x;db.password=[redacted] ./run'],
  ])('%s', (command, redacted) => {
    expect(redactCommand(command)).toBe(redacted);
  });

  it.each([
    // A name after a shell operator or in a query that holds a credential
    // word without being one.
    'bash -c "total=0;passed=0;for t in tests/*.sh; do total=\\$((total+1)); done"',
    'gh api "repos/team/app/commits?author=dev&per_page=5"',
    'curl -s "http://localhost:3000/api/books?author=Austen&format=json"',
    'curl "https://api.example.test/search?keyword=compass&page=1"',
    'curl "http://localhost:8080/api/items?sortKey=name&order=asc"',
  ])('keeps %s', (command) => {
    expect(redactCommand(command)).toBe(command);
  });

  it('takes linear time with the first rules joined and dotted names', () => {
    const fill = (unit: string, prefix = '', suffix = '') =>
      (prefix + unit.repeat(32_767)).slice(0, 32_767 - suffix.length) + suffix;
    const inputs = [
      fill('key=" -KEY=X"y" '),
      fill('bearer a"'),
      fill('TOKEN=x;mysql '),
      fill('a.', ';', 'token=x'),
      fill(';a.b'),
      fill('a.', '?', 'key=x'),
    ];
    for (const input of inputs) {
      const start = performance.now();
      redactCommand(input);
      expect(performance.now() - start, input.slice(0, 16)).toBeLessThan(100);
    }
  });

  it('hides on purpose a value named keys after a shell operator or `?`', () => {
    expect(redactCommand('wget "http://localhost:8000/export?keys=id,name&format=csv"')).toBe(
      'wget "http://localhost:8000/export?keys=[redacted]"',
    );
  });
});

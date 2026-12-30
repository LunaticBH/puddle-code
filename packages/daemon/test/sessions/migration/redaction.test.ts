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

import { afterEach, expect, test } from "bun:test"
import { BoxRenderable, RGBA, TextareaRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { ComposerGhost, type Composer } from "../src/ghost"
import { PersonalModel, WordPredictor } from "../src/predictor"
import { completionQuery } from "../src/prose"
import { maskShell, shellGrammar, shellWords } from "../src/shell"
import { parseQuillCommand, resolveOptions } from "../src/options"

const words = (text: string) => shellWords(text).map((word) => word.text)
const query = (text: string) => completionQuery(text, text.length, [], false, shellGrammar)

function trained(commands: string[], times = 3) {
  const model = new PersonalModel(undefined, shellGrammar)
  model.observe(commands.flatMap((text, row) => Array.from({ length: times }, (_, index) => ({ id: `${row}:${index}`, text }))))
  const predictor = new WordPredictor([], shellGrammar)
  predictor.setPersonal(model.snapshot())
  return { model, predictor }
}

test("shell words keep commands, subcommands and flags and drop paths, assignments, quotes and substitutions", () => {
  expect(words("git commit -m 'fix things' --amend")).toEqual(["git", "commit", "-m", "--amend"])
  expect(words("bun run test:unit && rtk gain")).toEqual(["bun", "run", "test:unit", "rtk", "gain"])
  expect(words("cd ~/Documents/x ; ls -la ./src")).toEqual(["cd", "ls", "-la"])
  expect(words("FOO=bar make build $(date) ${HOME} $PATH")).toEqual(["make", "build"])
  expect(words("echo \"unterminated quote")).toEqual(["echo"])
  expect(words("cat a/b | grep -v foo.txt > out.log")).toEqual(["cat", "grep", "-v", "foo.txt", "out.log"])
  expect(maskShell("git status").length).toBe("git status".length)
})

test("commands that look like they carry secrets are never learned or completed", () => {
  for (const command of ["curl -H 'Authorization: x' api", "export API_KEY foo", "gh auth token", "npm login --password hunter2", "echo sk-abc",
    "mysql -uroot -pHunter2 db", "curl -u admin:hunter2 host", "curl --user=admin:hunter2 host", "export AWS_ACCESS_KEY_ID foo",
    "echo sk_live_abc", "git clone ghp_abcdef", "echo github_pat_abc", "echo glpat-abc", "slack xoxb-123", "echo eyJhbGciOiJIUzI1NiJ9",
    "aws AKIAABCDEFGHIJKLMNOP", "curl -b cookie.txt host", "env DB_PWD=x run", "curl -uadmin:pw host", "gpg --passphrase x file",
    "openssl enc -pass pass:hunter2", "sshpass -p hunter2 ssh host", "docker login -p hunter2", "redis-cli -a hunter2", "zip -P hunter2 a.zip f",
    "openssl enc -aes256 -k hunter2 -in f", "echo hunter2 | sudo -S ls", "echo hunter2 | sudo --stdin ls", "az login --key hunter2", "az storage blob list --account-key hunter2", "stripe --api-key=hunter2 get",
    "echo hunter2 | sudo -kS ls", "echo hunter2 | sudo -Sk ls", "echo hunter2 | sudo -iS", "echo hunter2 | sudo -u root -S ls", "unzip -P hunter2 f.zip", "ssh-keygen -N hunter2 -f k",
    "7z a -phunter2 x.7z f", "rar a -hphunter2 x f", "unrar x -phunter2 x", "mongo -u a -p hunter2", "vault login hunter2",
    "redis-cli --pass hunter2 ping", "docker login -psunflower", "http --auth admin:sunflower example.com",
    "curl -su admin:sunflower https://example.com", "curl -U admin:sunflower https://example.com",
    "curl --proxy-user admin:sunflower https://example.com", "docker --context prod login -psunflower",
    "curl -s \\\n-u admin:sunflower host", "curl -E client.pem:sunflower host", "curl --cert client.pem:sunflower host",
    "curl -sE client.pem:sunflower host", "zip -Psunflower backup.zip file", "zip -rP sunflower backup.zip dir",
    "ssh-keygen -p -P sunflower -f id_rsa", "curl -s --us\\\ner admin:sunflower host",
    "curl -d \"first\nlast\" -u admin:sunflower host", "curl \"--user\" admin:sunflower host",
    "ssh-keygen -qN sunflower -f id_rsa", "redis-cli \"AUTH\" sunflower", "curl -u admin\\ user:sunflower host",
    "ssh-keygen -N \"\"sunflower", "redis-cli \\AUTH sunflower", "curl -u \"admin user:\"sunflower host",
    "mysql -Bpsunflower db", "redis-cli A\"\"UTH sunflower", "redis-cli A$'\\x55'TH sunflower",
    "7zz a -psunflower backup.7z docs", "rabbitmqctl authenticate_user alice sunflower",
    "mysqlsh -psunflower"]) {
    expect(words(command)).toEqual([])
    expect(query(command + " ")).toBeUndefined()
  }
  expect(words("deploy a1b2c3d4e5f6a7b8c9d0")).toEqual(["deploy"])
  expect(words("cd ~ && pwd")).toEqual(["cd", "pwd"])
  expect(words("find . -print")).toEqual(["find", "-print"])
  expect(words("git push -u origin main")).toEqual(["git", "push", "-u", "origin", "main"])
  expect(words("docker run -u 1000:1000 img")).toEqual(["docker", "run", "-u", "img"])
  expect(words("npm i cookie-parser")).toEqual(["npm", "i", "cookie-parser"])
  expect(words("curl -k host")).toEqual(["curl", "-k", "host"])
  expect(words("sudo -s ls")).toEqual(["sudo", "-s", "ls"])
  expect(words("gpg --list-keys --keyring ring")).toEqual(["gpg", "--list-keys", "--keyring", "ring"])
  expect(words("aws dynamodb query --key-condition-expression x")).toEqual(["aws", "dynamodb", "query", "--key-condition-expression", "x"])
  expect(words("unzip f.zip")).toEqual(["unzip", "f.zip"])
  expect(words("sudo pacman -Syu")).toEqual(["sudo", "pacman", "-Syu"])
  expect(words("sudo ls -S")).toEqual(["sudo", "ls", "-S"])
  expect(words("ssh-keygen -t ed25519 -N '' -C me")).toEqual(["ssh-keygen", "-t", "ed25519", "-N", "-C", "me"])
  expect(words("mongo --help")).toEqual(["mongo", "--help"])
  expect(words("mysql -P3306 db")).toEqual(["mysql", "-P3306", "db"])
})

test("password flags never reach the model snapshot", () => {
  for (const command of [
    "redis-cli --pass hunter2 ping", "docker login -psunflower", "http --auth admin:sunflower example.com",
    "curl -su admin:sunflower https://example.com", "curl -U admin:sunflower https://example.com",
    "curl --proxy-user admin:sunflower https://example.com", "docker --context prod login -psunflower",
    "curl -s \\\n-u admin:sunflower host", "curl -E client.pem:sunflower host", "curl --cert client.pem:sunflower host",
    "curl -sE client.pem:sunflower host", "zip -Psunflower backup.zip file", "zip -rP sunflower backup.zip dir",
    "ssh-keygen -p -P sunflower -f id_rsa", "curl -s --us\\\ner admin:sunflower host",
    "curl -d \"first\nlast\" -u admin:sunflower host", "curl \"--user\" admin:sunflower host",
    "ssh-keygen -qN sunflower -f id_rsa", "redis-cli \"AUTH\" sunflower", "curl -u admin\\ user:sunflower host",
    "ssh-keygen -N \"\"sunflower", "redis-cli \\AUTH sunflower", "curl -u \"admin user:\"sunflower host",
    "mysql -Bpsunflower db", "redis-cli A\"\"UTH sunflower", "redis-cli A$'\\x55'TH sunflower",
    "7zz a -psunflower backup.7z docs", "rabbitmqctl authenticate_user alice sunflower",
    "mysqlsh -psunflower",
  ]) {
    const snapshot = JSON.stringify(trained([command]).model.snapshot())
    expect(snapshot, command).not.toContain("hunter2")
    expect(snapshot, command).not.toContain("sunflower")
  }
})

test("multiline quoted strings are masked completely", () => {
  for (const [command, expected] of [
    ["echo \"first\nsunflower\nlast\"", ["echo"]],
    ["printf 'first\nsunflower\nlast\n'", ["printf"]],
  ] as const) {
    expect(words(command)).toEqual([...expected])
    const snapshot = JSON.stringify(trained([command]).model.snapshot())
    expect(snapshot).not.toContain("sunflower")
    expect(snapshot).not.toContain("last")
  }
})

test("escaped quotes outside strings do not hide quoted spans", () => {
  const command = 'echo \\"hello\\" "first sunflower last"'
  expect(words(command)).toEqual(["echo"])
  const snapshot = JSON.stringify(trained([command]).model.snapshot())
  expect(snapshot).not.toContain("sunflower")
  expect(snapshot).not.toContain("last")
})

test("nested quoted substitutions are masked completely", () => {
  const command = 'echo "$(echo "first sunflower last")"'
  expect(words(command)).toEqual(["echo"])
  const snapshot = JSON.stringify(trained([command]).model.snapshot())
  expect(snapshot).not.toContain("sunflower")
  expect(snapshot).not.toContain("last")
})

test("escaped spaces keep argument boundaries", () => {
  const command = "FOO=first\\ sunflower make build"
  expect(words(command)).toEqual(["make", "build"])
  expect(JSON.stringify(trained([command]).model.snapshot())).not.toContain("sunflower")
})

test("expansions adjacent to words keep the whole assignment masked", () => {
  for (const command of ['FOO="$HOME"sunflower make build', "FOO=${HOME}sunflower make build"]) {
    expect(words(command)).toEqual(["make", "build"])
    expect(JSON.stringify(trained([command]).model.snapshot())).not.toContain("sunflower")
  }
})

test("ANSI-C quoted strings are masked completely", () => {
  const command = "echo $'don\\'t sunflower today'"
  expect(words(command)).toEqual(["echo"])
  expect(JSON.stringify(trained([command]).model.snapshot())).not.toContain("sunflower")
})

test("positional credentials never reach the shell vocabulary or open a completion", () => {
  for (const prefix of [
    "redis-cli AUTH ", "redis-cli -h localhost auth default ", "valkey-cli Auth ",
    "redis-cli CONFIG SET requirepass ", "redis-cli ACL SETUSER example ",
    "rabbitmqctl add_user example ", "curl -b ",
  ]) {
    const command = prefix + "sampleword"
    expect(words(command)).toEqual([])
    expect(query(prefix)).toBeUndefined()
    expect(query(prefix + "sam")).toBeUndefined()
    const { model, predictor } = trained([command])
    expect(model.snapshot().words).toEqual([])
    expect(predictor.candidates(query("sam")!)).toEqual([])
  }
  expect(words("redis-cli -h localhost GET example")).toEqual(["redis-cli", "-h", "localhost", "GET", "example"])
  expect(words("rabbitmqctl list_users")).toEqual(["rabbitmqctl", "list_users"])
  expect(words("git switch -b feature")).toEqual(["git", "switch", "-b", "feature"])
})

test("shell queries find the flag or word being typed and the next word", () => {
  expect(query("git sta")).toMatchObject({ before: "git ", prefix: "sta", next: false })
  expect(query("git ")).toMatchObject({ prefix: "", next: true })
  expect(query("bun install --fro")).toMatchObject({ prefix: "--fro" })
  expect(query("bun install --")).toMatchObject({ prefix: "--" })
  expect(query("ls | gr")).toMatchObject({ before: "ls | ", prefix: "gr" })
  expect(query("cd ~/Doc")).toBeUndefined()
  expect(query("FOO=ba")).toBeUndefined()
  expect(query("cat a/b")).toBeUndefined()
  expect(query("echo $HO")).toBeUndefined()
  expect(query("echo 'sta")).toBeUndefined()
})

test("completes learned commands, subcommands and flags with their original case", () => {
  const { predictor } = trained(["git status", "git status --short", "bun install --frozen-lockfile", "Makefile build"])
  expect(predictor.candidates(query("git sta")!, 1)[0]).toMatchObject({ suffix: "tus", word: "status" })
  expect(predictor.candidates(query("git ")!, 1)[0]).toMatchObject({ suffix: "status" })
  expect(predictor.candidates(query("bun install --fro")!, 1)[0]).toMatchObject({ suffix: "zen-lockfile" })
  expect(predictor.candidates(query("bun install --")!, 1)[0]).toMatchObject({ suffix: "frozen-lockfile" })
  expect(predictor.candidates(query("Make")!, 1)[0]).toMatchObject({ suffix: "file" })
  expect(predictor.candidates(query("make")!, 1)[0]).toBeUndefined()
})

test("minimum word length also filters shell completions and next words", () => {
  const { model } = trained(["git log", "git status"])
  const predictor = new WordPredictor([], shellGrammar, 5)
  predictor.setPersonal(model.snapshot())
  expect(predictor.candidates(query("git lo")!)).toEqual([])
  expect(predictor.candidates(query("git ")!).map(({ word }) => word)).toEqual(["status"])
  expect(predictor.candidates(query("git statu")!, 1)[0]).toMatchObject({ word: "status", suffix: "s" })
})

test("shell completion never uppercases, capitalizes or corrects typos", () => {
  const { predictor } = trained(["git status --short", "i install"])
  expect(predictor.candidates(query("i ")!, 1)[0]).toMatchObject({ suffix: "install" })
  expect(predictor.candidates(query("git status --SH")!, 1)[0]).toBeUndefined()
  expect(predictor.candidates(query("git statsu")!, 1)[0]).toBeUndefined()
  expect(predictor.candidates(query("git stat")!, 1)[0]?.suffix).toBe("us")
})

test("shell and prose models keep separate vocabularies and snapshots", () => {
  const { model } = trained(["git status"])
  expect(model.snapshot().words.map(([word]) => word).sort()).toEqual(["git", "status"])
  const prose = new PersonalModel()
  prose.observe([{ id: "x", text: "git status --short" }])
  expect(prose.snapshot().words.map(([word]) => word)).not.toContain("--short")
  const restored = new PersonalModel(model.snapshot())
  expect(restored.words.size).toBe(2)
  expect(new PersonalModel(model.snapshot(), shellGrammar).words.size).toBe(2)
})

test("shell options and commands", () => {
  expect(resolveOptions({}).completeShell).toBe(true)
  expect(resolveOptions({ completeShell: false }).completeShell).toBe(false)
  expect(() => resolveOptions({ completeShell: "no" })).toThrow("Quill completeShell must be a boolean")
  expect(parseQuillCommand("shell on")).toEqual({ type: "shell", value: true })
  expect(parseQuillCommand(" Shell OFF ")).toEqual({ type: "shell", value: false })
  expect(parseQuillCommand("shell")).toEqual({ type: "invalid" })
})

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

async function composer(text: string, shell: boolean) {
  const testing = await createTestRenderer({ width: 60, height: 8 })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width: 60, height: 4, paddingLeft: 2, paddingTop: 1 })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2, wrapMode: "word" })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText(text)
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", shell, selected: false, enabled: true }
  const prose = new WordPredictor([{ word: "stable", count: 10 }])
  const { predictor } = trained(["git status"])
  const ghost = new ComposerGhost(editor, prose, () => view, () => RGBA.fromHex("#888888"), testing.renderer, false, predictor)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  return { ...testing, editor, ghost, view }
}

test("the composer ghost uses the shell model in shell mode and accepts into the command", async () => {
  const fixture = await composer("git sta", true)
  expect(fixture.captureCharFrame()).toContain("git status")
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("git status")
})

test("the prose model is used outside shell mode and the shell model is never mixed in", async () => {
  const fixture = await composer("git sta", false)
  expect(fixture.captureCharFrame()).toContain("git stable")
  expect(fixture.captureCharFrame()).not.toContain("status")
})

test("switching mode invalidates a visible suggestion", async () => {
  const fixture = await composer("git sta", true)
  expect(fixture.ghost.visible()).toBe(true)
  fixture.view.shell = false
  expect(fixture.ghost.visible()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("git stable")
})

test("shell completion stays silent when the typed command is already the top match", () => {
  const model = new PersonalModel(undefined, shellGrammar)
  model.observe([["ls", 6], ["lsof", 4]].flatMap(([text, count]) => Array(count as number).fill(text)).map((text, index) => ({ id: String(index), text })))
  const predictor = new WordPredictor([], shellGrammar)
  predictor.setPersonal(model.snapshot())
  expect(predictor.candidates(query("ls")!, 1)).toEqual([])
})

test("commandAwareShell prefers the current command's subcommands and flags past extra arguments", () => {
  const commands = ["git commit --amend", "git commit --amend", "git push --force", "git push --force", "git push --force", "ls --all", "ls --all"]
  const model = new PersonalModel(undefined, shellGrammar)
  model.observe(commands.flatMap((text, row) => [0, 1, 2].map((index) => ({ id: `${row}:${index}`, text }))))
  const build = (commandAwareShell: boolean) => {
    const predictor = new WordPredictor([], shellGrammar, 0, { commandAwareShell })
    predictor.setPersonal(model.snapshot())
    return predictor
  }
  const plain = build(false)
  const aware = build(true)
  expect(plain.candidates(query("git commit -m x ")!, 1)).toEqual([])
  expect(aware.candidates(query("git commit -m x ")!, 1)[0]).toMatchObject({ word: "--amend", suffix: "--amend" })
  expect(aware.candidates(query("git commit -m x --am")!, 1)[0]).toMatchObject({ word: "--amend", suffix: "end" })
  expect(plain.candidates(query("git commit -m x --")!, 1)[0]).toMatchObject({ word: "--force" })
  expect(aware.candidates(query("git commit -m x --")!, 1)[0]).toMatchObject({ word: "--amend" })
  expect(aware.candidates(query("git commit --amend --am")!, 1)).toEqual([])
  expect(aware.candidates(query("git commit --amend ")!, 1)).toEqual([])
  expect(aware.candidates(query("git commit -m x | ls --a")!, 1)[0]).toMatchObject({ word: "--all", suffix: "ll" })
  expect(aware.candidates(query("git commit -m x | --a")!, 1)).toEqual(plain.candidates(query("git commit -m x | --a")!, 1))
  expect(aware.candidates(query("git commit -m x && git push -f x --fo")!, 1)[0]).toMatchObject({ word: "--force" })
})

test("shell ranking distinguishes commands sharing a subcommand and resets across lines", () => {
  const { model } = trained(["docker build --pull", "bun build --outdir", "bun build --outdir"])
  const aware = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  aware.setPersonal(model.snapshot())
  expect(aware.candidates(query("docker build extra --")!, 1)[0]?.word).toBe("--pull")
  expect(aware.candidates(query("bun build --outdir\ndocker build extra ")!, 1)[0]?.word).toBe("--pull")
})

test("commandAwareShell keeps secret commands masked", () => {
  const { model } = trained(["git commit --amend -m token"])
  expect(model.snapshot().words).toEqual([])
  const predictor = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  predictor.setPersonal(model.snapshot())
  expect(predictor.candidates(query("git commit x --am")!, 1)).toEqual([])
})

test("commandAwareShell anchors only flags past arguments and keeps repeatable flags", () => {
  const { model } = trained(["npm run build", "npm run test", "git checkout main", "git checkout main", "docker compose up", "curl -H -H -H", "ls -v"])
  const aware = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  const plain = new WordPredictor([], shellGrammar, 0)
  aware.setPersonal(model.snapshot())
  plain.setPersonal(model.snapshot())
  for (const text of ["npm run build ", "git checkout main ", "docker compose up ", "npm run x b", "git checkout x m"]) {
    expect(aware.candidates(query(text)!, 1)).toEqual(plain.candidates(query(text)!, 1))
  }
  expect(aware.candidates(query("git checkout ")!, 1)[0]?.word).toBe("main")
  expect(aware.candidates(query("curl -H -")!, 1)[0]?.word).toBe("-H")
  expect(aware.candidates(query("ls -v -")!, 1).map(({ word }) => word)).not.toContain("-v")
  expect(aware.candidates(query("npm run build | git checkout x ")!, 1)).toEqual(plain.candidates(query("npm run build | git checkout x ")!, 1))
  expect(aware.candidates(query("npm run x bu")!, 1)).toEqual([])
  expect(aware.candidates(query("git checkout ~/repo ma")!, 1)).toEqual([])
  expect(aware.candidates(query("npm /tmp bu")!, 1)).toEqual([])
  expect(aware.candidates(query('git "checkout" ~/repo ma')!, 1)).toEqual([])
  const repeated = trained(["curl -H foo -H bar"])
  const repeatAware = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  repeatAware.setPersonal(repeated.model.snapshot())
  expect(repeatAware.candidates(query("curl -H foo -H -")!, 1)[0]?.word).toBe("-H")
  expect(repeatAware.candidates(query("curl -H foo -H b")!, 1)).toEqual([])
  const grep = trained(["grep -n foo", "grep -n bar"])
  const grepAware = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  grepAware.setPersonal(grep.model.snapshot())
  expect(grepAware.candidates(query("grep -n foo -")!, 1).map(({ word }) => word)).not.toContain("-n")
})

function aware(commands: string[]) {
  const { model, predictor: plain } = trained(commands)
  const predictor = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  predictor.setPersonal(model.snapshot())
  const words = (source: WordPredictor, text: string) => source.candidates(query(text)!, 5).map(({ word }) => word)
  return { model, on: (text: string) => words(predictor, text), off: (text: string) => words(plain, text) }
}

test("commandAwareShell separates commands when an operator touches a masked token", () => {
  const { on, off } = aware(["npm run build", "git status"])
  for (const text of ["cd ~/repo; npm run ", "sleep 5; npm run ", "cd ~/repo; npm run bu", "cd ~/repo&& npm run ", "(cd ~/repo; npm run ", "FOO=1 npm run "]) {
    expect(off(text), text).toEqual(["build"])
    expect(on(text), text).toEqual(["build"])
  }
  expect(on("cd ~/repo; gi")).toEqual(["git"])
})

test("commandAwareShell ignores operators that do not end a command", () => {
  const { on } = aware(["npm run build", "git commit --amend"])
  for (const text of ["git commit 2>&1 --a", "git commit &>log.txt --a", "git commit x\\;y --a", 'git commit -m "a; b" --a', "git commit \\\n -m x --a"]) {
    expect(on(text), text).toEqual(["--amend"])
  }
})

test("commandAwareShell looks past command wrappers", () => {
  const { on } = aware(["npm run build", "sudo systemctl restart nginx", "git commit --amend"])
  for (const text of ["sudo npm run ", "time npm run ", "if true; then npm run ", "env FOO=1 npm run ", "sudo -u root npm run "]) expect(on(text), text).toEqual(["build"])
  expect(on("sudo systemctl restart ")).toEqual(["nginx"])
  expect(on("sudo git commit -m x ")).toEqual(["--amend"])
})

test("commandAwareShell learns repeated flags across masked values", () => {
  const { model, on } = aware(["docker run --env FOO=1 --env BAR=2 nginx", "docker run --publish 80:80 --publish 443:443", "podman run --label=a=1 --label=b=2", "podman run --label", "git log --max-count 5", "git log | git log --max-count 6"])
  expect(on("docker run --env FOO=1 --e")).toEqual(["--env"])
  expect(on("docker run --publish 80:80 --pu")).toEqual(["--publish"])
  expect(on("podman run --label=a=1 --la")).toEqual(["--label"])
  expect(on("git log --max-count 5 --m")).toEqual([])
  expect(on("git log --max-count=5 --m")).toEqual([])
  expect(model.snapshot().repeats?.map(([flag]) => flag).sort()).toEqual(["--env", "--label", "--publish"])
  expect(new PersonalModel(model.snapshot(), shellGrammar).snapshot()).toEqual(model.snapshot())
})

test("repeated flags count once per command prompt, skip secrets and refresh the predictor", () => {
  const model = new PersonalModel(undefined, shellGrammar)
  model.observe([{ id: "1", text: "docker run --env A=1 --env B=2 --env C=3" }, { id: "2", text: "docker run --env=TOKEN=1 --env=B=2" }])
  expect(model.snapshot().repeats).toEqual([["--env", 1]])
  const predictor = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  const snapshot = model.snapshot()
  predictor.setPersonal(snapshot)
  expect(predictor.setPersonal(snapshot)).toBe(false)
  expect(predictor.setPersonal({ ...snapshot, repeats: [["--env", 2]] })).toBe(true)
  const plain = trained(["git status"]).model.snapshot()
  expect("repeats" in plain).toBe(false)
})

test("commandAwareShell does not let used flags suppress the remaining ones", () => {
  const { on } = aware([...Array(4).fill("git commit --amend"), "git commit --no-edit"])
  expect(on("git commit --amend --")).toEqual(["--no-edit"])
})

test("commandAwareShell anchors survive inert operators when another command shares the flag prefix", () => {
  const { on } = aware(["git commit --amend", ...Array(4).fill("git add --all")])
  for (const text of ["git commit 2>&1 --a", "git commit &>log.txt --a", "git commit x\\;y --a", 'git commit -m "a; b" --a', "git commit \\\n -m x --a"]) {
    expect(on(text)[0], text).toBe("--amend")
  }
})

test("commandAwareShell pairs a subcommand across line continuations but not across masked arguments", () => {
  const { on } = aware(["git checkout main", "cd foo bar"])
  expect(on("git \\\n checkout ma")).toEqual(["main"])
  expect(on("git checkout \\\n ma")).toEqual(["main"])
  expect(on("cd ~/repo foo ba")).toEqual([])
})

test("repeated flags need two prompts, decay and never keep flag-shaped values", () => {
  const command = "docker run --env A=1 --env B=2"
  const once = new PersonalModel(undefined, shellGrammar)
  once.observe([{ id: "1", text: command }, ...[2, 3].map((id) => ({ id: String(id), text: "docker run --env A=1" }))])
  const predictor = new WordPredictor([], shellGrammar, 0, { commandAwareShell: true })
  predictor.setPersonal(once.snapshot())
  expect(predictor.candidates(query("docker run --env A=1 --e")!, 1)).toEqual([])
  once.observe([{ id: "4", text: command }])
  predictor.setPersonal(once.snapshot())
  expect(predictor.candidates(query("docker run --env A=1 --e")!, 1)[0]?.word).toBe("--env")
  const decayed = new PersonalModel({ ...once.snapshot(), words: [["docker", 200_000]], repeats: [["--env", 5], ["--rare", 1]] }, shellGrammar)
  decayed.observe([{ id: "5", text: "docker ps" }])
  expect(decayed.snapshot().repeats).toEqual([["--env", 2]])
  const values = new PersonalModel(undefined, shellGrammar)
  values.observe([{ id: "1", text: "tool -Zm9v= -Zm9v=" }, { id: "2", text: 'git commit -m "one\n--foo=1 --foo=2 --bar --bar"' }, { id: "3", text: "tool -e=A -e=B" }])
  expect(values.snapshot().repeats).toEqual([["-e", 1]])
})

test("credential indicators inside quotes and expansions still mask the whole command", () => {
  for (const text of ["echo sunflower >${SECRET_FILE}", "bash -c 'redis-cli AUTH \"$1\"' _ sunflower", "echo sunflower | sh -c 'sudo -S ls'"]) {
    expect(words(text)).toEqual([])
  }
})

test("container logins with a password are masked without rescanning repeated commands", () => {
  for (const text of ["docker login -psunflower", "docker --context prod login -u me -p sunflower", "podman login -p sunflower host"]) {
    expect(words(text)).toEqual([])
  }
  expect(words("docker login host")).toEqual(["docker", "login", "host"])
  expect(words("docker run -p web")).toEqual(["docker", "run", "-p", "web"])
  const long = "docker login ".repeat(600)
  const start = performance.now()
  maskShell(long)
  expect(performance.now() - start).toBeLessThan(150)
})

test("ordinary commands after a nested database client are still learned", () => {
  expect(words("echo $(mysqlsh --version) && git apply -p1 patch")).toEqual(["echo", "git", "apply", "-p1", "patch"])
})

/**
 * The project as it stood when a desk was copied from it, in git at that desk. Projects, git and the commands are real.
 */
import { access, chmod, mkdir, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AS_IT_WAS, AsItWas, BACK_AND_FORTH, Desk, type DeskChange, type Workspace } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";
import { CART, CART_WITH_DISCOUNT, shop } from "./shop.js";

const there = (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false,
  );
const says = async (on: Desk | Workspace, command: string): Promise<string> => (await on.run(command, 20_000)).outputTail.trimEnd();
const lines = async (on: Desk | Workspace, command: string): Promise<string[]> => (await says(on, command)).split("\n");
const paths = (change: DeskChange): string[] => [...change.files.map((file) => file.path), ...(change.deletes ?? [])];
const BRINGS = { files: [{ path: "src/cart.js", content: CART_WITH_DISCOUNT }, { path: "test/new.test.js", content: "// new\n" }], deletes: ["notes/old.txt"] };

/** A desk with a change on it that knows the project as it was when it was copied. `trial` is what runs there before anybody's own command. */
async function at(workspace: Workspace, change: DeskChange, trial?: string): Promise<Desk> {
  const [desk, was] = await Promise.all([Desk.open(workspace, change), AsItWas.of(workspace, paths(change))]);
  desk.compareWith(was);
  await was?.letGo();
  if (trial !== undefined) await desk.run(trial, 20_000);
  expect(await desk.remember(paths(change))).toBe(true);
  return desk;
}
/** The shop with a history of its own. */
async function withHistory(more = ""): Promise<Workspace> {
  const workspace = await shop();
  await workspace.run(`git init -q -b main && git config user.name someone && git config user.email someone@localhost && git add -A && git commit -qm "why total rounds down" && git tag v1.4.0 ${more}`, 20_000);
  return workspace;
}

describe("a desk that knows the project as it was", () => {
  it("has the change on it as before, and its last commit is what there was without it", async () => {
    const workspace = await shop();
    await workspace.write([{ path: "notes/old.txt", content: "it's old\n" }, { path: ".gitignore", content: "made/\n" }, { path: "made/big.txt", content: "made\n" }, { path: "node_modules/a/index.js", content: "a\n" }]);
    workspace.configure({ ignore: ["made", ".it's/", "*.tmp"] });
    const desk = await at(workspace, BRINGS);
    expect(await says(desk, "git log --format=%s")).toBe(AS_IT_WAS);
    expect((await lines(desk, "git status --short")).sort()).toEqual([" D notes/old.txt", " M src/cart.js", "?? test/new.test.js"]);
    expect(await says(desk, "git show HEAD:notes/old.txt")).toBe("it's old");
    expect([await desk.workspace.read("src/cart.js"), await desk.workspace.read("test/new.test.js"), await desk.workspace.read("notes/old.txt")]).toEqual([CART_WITH_DISCOUNT, "// new\n", null]);
    // Neither what was installed nor what was built is in it.
    expect(await lines(desk, "git ls-files")).toEqual([".gitignore", "notes/old.txt", "package.json", "src/cart.js", "test/cart.test.js"]);

    // As a real reviewer went about it: the change is put aside, and brought back.
    expect(await says(desk, "git stash >/dev/null 2>&1; cat src/cart.js; ls test; git stash pop >/dev/null 2>&1; echo AFTER; cat src/cart.js")).toBe(`${CART}cart.test.js\nnew.test.js\nAFTER\n${CART_WITH_DISCOUNT}`.trimEnd());
    // Somebody who puts it aside and forgets is told, as is whoever writes over it there, and a file that is not where it was.
    expect(await desk.strayed(BRINGS)).toEqual({ files: [], aside: false });
    await desk.run("git stash", 20_000);
    expect(await desk.strayed(BRINGS)).toEqual({ files: ["src/cart.js", "notes/old.txt"], aside: true });
    await desk.run("git stash pop; rm test/new.test.js", 20_000);
    expect(await desk.strayed(BRINGS)).toEqual({ files: ["test/new.test.js"], aside: false });
    // It is given once. What was done there since is not undone.
    await desk.run("git commit -qam mine", 20_000);
    expect(await desk.remember([])).toBe(true);
    expect(await says(desk, "git log -1 --format=%s")).toBe("mine");
    await desk.dispose();
  });

  it("holds none of what the tests left there when the change was tried, nor what they built of it", async () => {
    // The build is one of the project's own files, and the report is new with every run.
    const workspace = await shop();
    await workspace.write([{ path: "lib/cart.js", content: CART }, { path: "report.xml", content: "none yet\n" }]);
    const desk = await at(workspace, BRINGS, "cp src/cart.js lib/cart.js; echo passed > report.xml; echo passed > other.xml");
    expect(await says(desk, "git show HEAD:lib/cart.js")).toBe(CART.trimEnd());
    expect(await lines(desk, "git status --short")).toEqual([" M lib/cart.js", " M report.xml", " M src/cart.js", "?? other.xml", "?? test/new.test.js"]);
    // With the change put aside the build is of the old code as well, and what it was comes back with the change.
    expect(await says(desk, "git stash -q; cat lib/cart.js")).toBe(CART.trimEnd());
    expect(await says(desk, "git stash pop -q; cat lib/cart.js report.xml other.xml")).toBe(`${CART_WITH_DISCOUNT}passed\npassed`);
    await desk.dispose();
  });

  it("is no newer for it: nothing that was built there has to be built again", async () => {
    const workspace = await shop();
    const desk = await at(workspace, BRINGS, "sleep 0.02; touch built");
    expect(await says(desk, "find . -path ./.git -prune -o -type f -newer built -print")).toBe("");
    await desk.dispose();
  });

  it("holds every file as it is there, byte for byte, whatever kind it is and whatever it is called", async () => {
    const workspace = await shop();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
    const [left, odd, named, dash, line] = ["made/kept by hand.js", "app/[slug]/pa'ge.js", "app/größe.js", "-rf", "a\nb.js"];
    // Such as a shell or git would take for something else than a name.
    const names = [left, odd, named, dash, line, "$(touch pwned).js", "`touch pwned`.js", "!not.js", "#hash.js", ":(exclude)x.js", " lead and trail .js", "e\u0301.js", "q\"uote's.js", "src/*.js", "tab\there.js"];
    await workspace.write([{ path: ".gitignore", content: "made/\n" }, { path: ".gitattributes", content: "* text=auto\n*.svg filter=shrink\n" }, { path: "dos.txt", content: "one\r\ntwo\r\n" }, ...names.map((one) => ({ path: one, content: "old\n" })), { path: "app/s/pa'ge.js", content: "another\n" }]);
    await workspace.writeBytes([{ path: "logo.png", bytes }]);
    await workspace.write([{ path: "run.sh", content: "#!/bin/sh\necho it runs\n" }]);
    await chmod(path.join(workspace.root, "run.sh"), 0o755);
    const change = { files: [...names.map((one) => ({ path: one, content: "new\n" })), { path: "dos.txt", content: "one\r\nthree\r\n" }], deletes: ["logo.png", "run.sh"] };
    const desk = await at(workspace, change);
    expect(await says(desk, "git status --short")).toContain(` M ${named}`);
    await desk.run("git stash -q", 20_000);
    expect(await desk.workspace.readBytes("logo.png")).toEqual(bytes);
    expect(await desk.workspace.read("dos.txt")).toBe("one\r\ntwo\r\n");
    expect(await says(desk, "./run.sh")).toBe("it runs");
    expect(await Promise.all(names.map((one) => desk.workspace.read(one)))).toEqual(names.map(() => "old\n"));
    await desk.run("git stash pop -q", 20_000);
    expect(await desk.strayed(change)).toEqual({ files: [], aside: false });
    for (const on of [desk.workspace, workspace]) expect(await there(path.join(on.root, "pwned"))).toBe(false);
    await desk.dispose();
  });

  it("holds what a change touches and the project leaves out, and tells what it lacks", async () => {
    const workspace = await shop();
    await workspace.write([{ path: ".gitignore", content: "local.js\nmade/\n" }, { path: "config/local.js", content: "export const RATE = 1;\n" }, { path: "made/by-hand.js", content: "old\n" }]);
    workspace.configure({ ignore: ["local.js", "made"] });
    const change = { files: [{ path: "config/local.js", content: "export const RATE = 2;\n" }, { path: "src/new.js", content: "new\n" }] };
    const was = (await AsItWas.of(workspace, paths(change))) as AsItWas;
    expect(was.lacks(["src/cart.js", "config/local.js", "src/new.js", "made/by-hand.js"])).toEqual(["src/new.js", "made/by-hand.js"]);
    await was.letGo();
    const desk = await at(workspace, change);
    expect(await lines(desk, "git status --short; git stash -q; cat config/local.js; git stash pop -q; cat config/local.js")).toEqual([" M config/local.js", "?? src/new.js", "export const RATE = 1;", "export const RATE = 2;"]);
    await desk.dispose();
  });

  it("has all of a change that puts a folder where a file was", async () => {
    const workspace = await shop();
    await workspace.write([{ path: "bin/shop", content: "old\n" }]);
    const change = { files: [{ path: "bin/shop/main.js", content: "new\n" }, { path: "src/cart.js", content: CART_WITH_DISCOUNT }], deletes: ["bin/shop"] };
    const desk = await at(workspace, change);
    expect(await desk.strayed(change)).toEqual({ files: [], aside: false });
    expect(await says(desk, "git show HEAD:bin/shop; cat bin/shop/main.js")).toBe("old\nnew");
    await desk.dispose();
  });
});

describe("a project with a history of its own", () => {
  it("has that at a desk, as its tests may ask for it, and no commit more where all of it was in one", async () => {
    const workspace = await withHistory();
    const desk = await at(workspace, BRINGS);
    expect(await lines(desk, "git log --format=%s; git describe --tags; git status --short")).toEqual(["why total rounds down", "v1.4.0", " M src/cart.js", "?? test/new.test.js"]);
    expect(await says(desk, "git stash -q; cat src/cart.js; git stash pop -q")).toBe(CART.trimEnd());
    await desk.dispose();
  });

  it("gets one more at the desk for what was in none yet, so that only the change is put aside there", async () => {
    // What its owner had not committed, a file of theirs that is gone and a link that is new, what they had put aside themselves, and settings that would run something.
    const workspace = await withHistory("&& echo gone > gone.txt && git add gone.txt && git commit -qm two && rm gone.txt && ln -s src/cart.js link.js && echo aside >> package.json && git stash -q && rm -f gone.txt && echo mine >> package.json && echo new > mine.txt && git config core.fsmonitor 'touch ran.txt; false' && git config core.hooksPath hooks && mkdir hooks && printf '#!/bin/sh\\ntouch hooked.txt\\n' > hooks/post-commit && chmod +x hooks/post-commit && git config extensions.worktreeConfig true && git config --worktree core.hooksPath hooks && git config --worktree core.fsmonitor 'touch ran.txt; false'");
    const before = await says(workspace, "git -c core.fsmonitor=false status --short; git -c core.fsmonitor=false log --format=%s; git stash list");
    const desk = await at(workspace, BRINGS);
    expect(await lines(desk, "git log --format=%s; git status --short")).toEqual([AS_IT_WAS, "two", "why total rounds down", " M src/cart.js", "?? test/new.test.js"]);
    expect(await desk.strayed(BRINGS)).toEqual({ files: [], aside: false });
    expect(await says(desk, "git stash -q; tail -n 1 package.json; cat mine.txt; git stash pop -q; git stash list")).toBe("mine\nnew");
    for (const one of ["ran.txt", "hooked.txt"]) for (const on of [desk.workspace, workspace]) expect(await there(path.join(on.root, one))).toBe(false);
    // And nothing of all that is in the project's own.
    expect(await says(workspace, "git -c core.fsmonitor=false status --short; git -c core.fsmonitor=false log --format=%s; git stash list")).toBe(before);
    await desk.dispose();
  });

  it("has a change to a file at a desk that its owner told git not to look at", async () => {
    // As many do with settings of their own machine. Git would say there that nothing changed, and leave the change where it is.
    const workspace = await withHistory("&& git update-index --assume-unchanged src/cart.js && git update-index --skip-worktree package.json && echo mine >> package.json");
    const change = { files: [...BRINGS.files, { path: "package.json", content: "{}\n" }] };
    const desk = await at(workspace, change);
    expect(await lines(desk, "git log --format=%s; git status --short")).toEqual([AS_IT_WAS, "why total rounds down", " M package.json", " M src/cart.js", "?? test/new.test.js"]);
    expect(await says(desk, "git stash -q; cat src/cart.js; tail -n 1 package.json; git stash pop -q; cat package.json")).toBe(`${CART}mine\n{}`);
    expect(await says(workspace, "git ls-files -v | grep -v '^H'")).toBe("S package.json\nh src/cart.js");
    await desk.dispose();
  });

  it("is set as a desk's has to be, whatever its own files for that end with", async () => {
    // None of them ends its last line, as one does that somebody wrote by hand.
    const workspace = await withHistory("&& printf '[some]\\n\\tthing = 1' >> .git/config && printf '*.txt text' > .git/info/attributes && printf 'kept.md' > .git/info/exclude && printf 'one\\r\\n' > dos.txt && echo mine > built.tmp");
    workspace.configure({ ignore: ["*.tmp"] });
    const change = { files: [{ path: "dos.txt", content: "two\r\n" }] };
    const desk = await at(workspace, change);
    expect(await lines(desk, "git log --format='%s, %an'; git config some.thing; git status --short")).toEqual([`${AS_IT_WAS}, desk`, "why total rounds down, someone", "1", " M dos.txt"]);
    await desk.run("git stash -q", 20_000);
    expect(await desk.workspace.read("dos.txt")).toBe("one\r\n");
    await desk.dispose();
  });

  it("is not touched where that is kept behind a link, all of it or a part, and the desk begins anew", async () => {
    const all = await withHistory("&& mv .git store && ln -s $PWD/store .git && echo mine >> package.json");
    const part = await withHistory("&& mkdir store && mv .git/config .git/refs .git/objects store && ln -s $PWD/store/config $PWD/store/refs $PWD/store/objects .git && echo mine >> package.json");
    for (const workspace of [all, part]) {
      const before = await says(workspace, "git log --all --format=%H%s; git status --short; find store -type f | sort | xargs sha256sum");
      expect(before).toContain("why total rounds down");
      const desk = await at(workspace, BRINGS);
      expect(await lines(desk, "git log --format=%s; git stash -q; head -n 1 src/cart.js; git stash pop -q")).toEqual([AS_IT_WAS, "export function total(items) {"]);
      await desk.dispose();
      expect(await says(workspace, "git log --all --format=%H%s; git status --short; find store -type f | sort | xargs sha256sum")).toBe(before);
    }
  });

  it("begins anew where that is somewhere else or cannot be read, and has the files of a project inside it", async () => {
    const [linked, broken] = [await shop(), await withHistory("&& rm -rf .git/objects")];
    await linked.write([{ path: ".git", content: "gitdir: /nowhere/at/all\n" }]).catch(() => undefined);
    await writeFile(path.join(linked.root, ".git"), "gitdir: /nowhere/at/all\n");
    await linked.run("mkdir -p vendor/lib && cd vendor/lib && git init -q && echo 1 > a.js && git add -A && git -c user.name=a -c user.email=a@b commit -qm lib", 20_000);
    for (const workspace of [linked, broken]) {
      const desk = await at(workspace, BRINGS);
      expect(await lines(desk, "git log --format=%s; git stash -q; head -n 1 src/cart.js")).toEqual([AS_IT_WAS, "export function total(items) {"]);
      await desk.dispose();
    }
    const desk = await at(linked, { files: [{ path: "vendor/lib/a.js", content: "2\n" }] });
    expect(await says(desk, "git stash -q; cat vendor/lib/a.js; git stash pop -q; cat vendor/lib/a.js")).toBe("1\n2");
    await desk.dispose();
  });
});

describe("the record of a project", () => {
  const kept = async (): Promise<string[]> => (await readdir(tmpdir())).filter((name) => name.startsWith("ensemble-was-"));

  it("writes nothing to it, and is gone with the last desk that may want it", async () => {
    const workspace = await shop();
    const before = await says(workspace, "find . -type f | sort | xargs ls -l --time-style=full-iso");
    const was = (await AsItWas.of(workspace)) as AsItWas;
    expect(await says(workspace, "find . -type f | sort | xargs ls -l --time-style=full-iso")).toBe(before);
    const dir = (was as unknown as { dir: string }).dir;
    const desks = await Promise.all([1, 2].map(async () => (await Desk.open(workspace)).compareWith(was)));
    await was.letGo();
    await desks[0]?.dispose();
    expect(await there(dir)).toBe(true);
    expect(await desks[1]?.remember([])).toBe(true);
    await desks[1]?.dispose();
    await desks[1]?.dispose();
    expect(await there(dir)).toBe(false);
  });

  it("is not made of a project that git cannot take, and none is made any more once somebody stops the run", async () => {
    const failing = (real: Workspace): Workspace =>
      new Proxy(real, {
        get(target, key) {
          if (key === "run") return async (command: string, ...rest: [number, object]) => target.run(command.replaceAll("g commit", "g no-such-command"), ...rest);
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? (value as (...of: unknown[]) => unknown).bind(target) : value;
        },
      });
    const before = await kept();
    expect(await AsItWas.of(failing(await shop()))).toBeUndefined();
    const stop = new AbortController();
    stop.abort();
    expect(await AsItWas.of(await shop(), [], stop.signal)).toBeUndefined();
    // Other tests may be at it as well, so only what is there and was not before counts, and that for a moment.
    for (let n = 0; n < 50 && (await kept()).some((name) => !before.includes(name)); n++) await new Promise((resolve) => setTimeout(resolve, 100));
    const desk = await Desk.open(await shop(), BRINGS);
    expect(await desk.remember([])).toBe(false);
    expect(await there(path.join(desk.workspace.root, ".git"))).toBe(false);
    await desk.dispose();
  });

  it("is few files, however many the project has, since each desk gets a copy", async () => {
    const workspace = await withHistory();
    await workspace.write(Array.from({ length: 150 }, (_, n) => ({ path: `data/${n}.txt`, content: `${n}\n` })));
    const desk = await at(workspace, BRINGS);
    expect(Number(await says(desk, "find .git/objects -type f | wc -l"))).toBeLessThan(10);
    expect(await says(desk, "git show HEAD:data/149.txt; git show v1.4.0:src/cart.js; git stash -q; cat src/cart.js; git stash pop -q; git fsck --no-dangling 2>&1")).toBe(`149\n${CART}${CART}`.trimEnd());
    await desk.dispose();
  });

  it("is put in the place of what is called so at a desk, and follows no link there", async () => {
    const [workspace, outside] = [await shop(), await tempWorkspace()];
    await outside.write([{ path: "HEAD", content: "mine\n" }]);
    const was = (await AsItWas.of(workspace)) as AsItWas;
    const desk = (await Desk.open(workspace, BRINGS)).compareWith(was);
    await symlink(outside.root, path.join(desk.workspace.root, ".git"));
    expect(await desk.remember([])).toBe(true);
    expect(await outside.read("HEAD")).toBe("mine\n");
    expect((await stat(path.join(desk.workspace.root, ".git"))).isDirectory()).toBe(true);
    expect(await readdir(outside.root)).toEqual(["HEAD"]);
    await desk.dispose();
    await was.letGo();
  });
});

describe("a file of Python that the tests compiled a moment ago", () => {
  it("is run as it is once the change is put aside, and once that is back", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([{ path: "shop/cart.py", content: "def due(cents):\n    return cents > 0\n" }]);
    const change = { files: [{ path: "shop/cart.py", content: "def due(cents):\n    return cents < 0\n" }] };
    const say = "python3 -c 'from shop.cart import due; print(due(1))'";
    // All of it has to be within a second to go wrong, which it is most of the time.
    for (let n = 0; n < 5; n++) {
      const desk = await at(workspace, change, say);
      const { outputTail } = await desk.run(`git stash -q; ${say}; git stash pop -q; ${say}`, 20_000, { env: BACK_AND_FORTH });
      expect(outputTail.trim()).toBe("True\nFalse");
      await desk.dispose();
    }
  });
});

describe("a file of Python that is written anew at a desk", () => {
  it("is run as it is, and not as another of the same size was compiled a moment ago, at the desk or before it was copied", async () => {
    const workspace = await tempWorkspace();
    const [cart, less] = ["def due(cents):\n    return cents > 0\n", "def due(cents):\n    return cents < 0\n"];
    const say = "python3 -c 'from shop.cart import due; print(due(1))'";
    // A second may turn in between. So it is gone about more than once, and each has to be right.
    for (let n = 0; n < 4; n++) {
      await workspace.write([{ path: "shop/cart.py", content: cart }]);
      expect(await says(workspace, say)).toBe("True");
      const desk = await Desk.open(workspace, { files: [{ path: "shop/cart.py", content: less }] });
      const said: string[] = [];
      for (const content of [less, cart, less]) {
        await desk.put({ files: [{ path: "shop/cart.py", content }] });
        said.push(await says(desk, say));
      }
      expect(said).toEqual(["False", "True", "False"]);
      await desk.dispose();
      await rm(path.join(workspace.root, "shop", "__pycache__"), { recursive: true });
    }
  });

  it("takes nothing away through a link that leads out of the desk", async () => {
    const [workspace, outside] = [await tempWorkspace(), await tempWorkspace()];
    await outside.write([{ path: "cart.keep", content: "mine\n" }]);
    await workspace.write([{ path: "shop/cart.py", content: "A = 1\n" }]);
    const desk = await Desk.open(workspace);
    await mkdir(path.join(desk.workspace.root, "shop"), { recursive: true });
    await symlink(outside.root, path.join(desk.workspace.root, "shop", "__pycache__"));
    await desk.put({ files: [{ path: "shop/cart.py", content: "A = 2\n" }] });
    expect(await outside.read("cart.keep")).toBe("mine\n");
    await desk.dispose();
  });
});

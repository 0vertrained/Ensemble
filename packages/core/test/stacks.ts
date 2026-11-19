/**
 * The same small job in several languages: a project that counts words, with one test, asked to grow a
 * function that makes a slug. Nothing in any of them is fetched from a network, so each can be installed and
 * tested anywhere its language is.
 *
 * Each comes with a team's replies, scripted. Everything else in a run on one is real: the project is read,
 * the change is tried on a copy, and the tests are run by the language's own tools, shut in the sandbox.
 */
import { ScriptedProvider, cannotRunHere, programsThatRun, readWorkspace, runTeam, type RunResult, type ScriptedReply, type TeamConfigInput, type Workspace } from "../src/index.js";
import { approveAll, tempWorkspace } from "./helpers.js";

export interface StackCase {
  name: string;
  /** The programs it cannot be run without. */
  needs: string[];
  files: Record<string, string>;
  /** The team's replies. */
  script: Record<string, ScriptedReply[]>;
  /** What the project holds when the run is over, apart from what was there. */
  adds: string[];
}

const request = { title: "Add a slug helper", body: "A function that turns a title into a URL slug: lower case, words joined by single hyphens, no punctuation." };

const prd = {
  title: "A slug helper",
  problem: "Titles are turned into URL slugs by hand.",
  goals: ["One function that makes a slug from a title"],
  nonGoals: ["Letters outside ASCII"],
  acceptanceCriteria: [{ id: "AC-1", statement: "The slug of 'Hello, World!' is 'hello-world'." }],
  hasUserInterface: false,
  cannotDo: [],
};
const approve = [{ verdict: "approve", findings: [] }];
const closing = {
  security_review: [{ verdict: "pass", findings: [] }],
  release_note: [{ title: "Add a slug helper", summary: "Adds a function that makes a URL slug from a title.", changes: ["a slug function"], risks: [] }],
};
const design = (file: string, contract: string, also: string[] = []): object => ({
  approach: "One small function in a file of its own.",
  components: [{ name: "slug", responsibility: "Make a slug from a title", files: [file, ...also] }],
  interfaces: [{ file, contract }],
  decisions: [],
  risks: [],
});
const oneTask = (files: string[]): object => ({ tasks: [{ id: "T-1", title: "slug", description: "Write the slug function.", files, dependsOn: [], criteria: ["AC-1"] }] });
const read = (...paths: string[]): ScriptedReply => ({ use_tools: paths.map((path) => ({ tool: "read_file", path })) });

const python: StackCase = {
  name: "Python",
  needs: ["python3"],
  files: {
    "AGENTS.md": "# Notes for agents\n\n- Functions are named in snake_case.\n- Run the tests with `python3 -m unittest discover -s tests`.\n",
    ".gitignore": "__pycache__/\n*.pyc\n",
    "wordcount.py": 'def count_words(text):\n    """How many words a text has."""\n    return len(text.split())\n',
    "tests/test_wordcount.py":
      "import unittest\n\nfrom wordcount import count_words\n\n\nclass CountWords(unittest.TestCase):\n    def test_counts_words(self):\n        self.assertEqual(count_words('one two  three'), 3)\n\n\nif __name__ == '__main__':\n    unittest.main()\n",
  },
  script: {
    prd: [prd],
    architecture: [design("slug.py", "slugify(title: str) -> str")],
    task_plan: [oneTask(["slug.py"])],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "Add slugify",
        files: [{ path: "slug.py", content: 'import re\n\n\ndef slugify(title):\n    """A URL slug for a title."""\n    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")\n' }],
      },
    ],
    review: approve,
    test_suite: [
      read("tests/test_wordcount.py"),
      {
        files: [
          {
            path: "tests/test_slug.py",
            content: "import unittest\n\nfrom slug import slugify\n\n\nclass Slugify(unittest.TestCase):\n    def test_slug_of_hello_world(self):\n        self.assertEqual(slugify('Hello, World!'), 'hello-world')\n",
          },
        ],
        covers: [{ criterion: "AC-1", test: "test_slug_of_hello_world" }],
      },
    ],
    ...closing,
  },
  adds: ["slug.py", "tests/test_slug.py"],
};

const go: StackCase = {
  name: "Go",
  needs: ["go"],
  files: {
    "go.mod": "module example.com/words\n\ngo 1.21\n",
    "words.go": "// Package words has small helpers for text.\npackage words\n\nimport \"strings\"\n\n// Count says how many words a text has.\nfunc Count(text string) int {\n\treturn len(strings.Fields(text))\n}\n",
    "words_test.go": "package words\n\nimport \"testing\"\n\nfunc TestCount(t *testing.T) {\n\tif got := Count(\"one two  three\"); got != 3 {\n\t\tt.Fatalf(\"Count = %d, want 3\", got)\n\t}\n}\n",
  },
  script: {
    prd: [prd],
    architecture: [design("slug.go", "func Slug(title string) string, in package words")],
    task_plan: [oneTask(["slug.go"])],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "Add Slug",
        files: [
          {
            path: "slug.go",
            content:
              "package words\n\nimport (\n\t\"regexp\"\n\t\"strings\"\n)\n\nvar notWord = regexp.MustCompile(`[^a-z0-9]+`)\n\n// Slug makes a URL slug from a title.\nfunc Slug(title string) string {\n\treturn strings.Trim(notWord.ReplaceAllString(strings.ToLower(title), \"-\"), \"-\")\n}\n",
          },
        ],
      },
    ],
    review: approve,
    test_suite: [
      read("words_test.go"),
      {
        files: [
          {
            path: "slug_test.go",
            content: "package words\n\nimport \"testing\"\n\nfunc TestSlugOfHelloWorld(t *testing.T) {\n\tif got := Slug(\"Hello, World!\"); got != \"hello-world\" {\n\t\tt.Fatalf(\"Slug = %q, want hello-world\", got)\n\t}\n}\n",
          },
        ],
        covers: [{ criterion: "AC-1", test: "TestSlugOfHelloWorld" }],
      },
    ],
    ...closing,
  },
  adds: ["slug.go", "slug_test.go"],
};

const rust: StackCase = {
  name: "Rust",
  needs: ["cargo"],
  files: {
    "Cargo.toml": '[package]\nname = "words"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n',
    ".gitignore": "/target\n",
    "src/lib.rs": "/// How many words a text has.\npub fn count(text: &str) -> usize {\n    text.split_whitespace().count()\n}\n",
    "tests/count.rs": "use words::count;\n\n#[test]\nfn counts_words() {\n    assert_eq!(count(\"one two  three\"), 3);\n}\n",
  },
  script: {
    prd: [prd],
    architecture: [read("src/lib.rs"), design("src/slug.rs", "pub fn slug(title: &str) -> String, public as words::slug::slug", ["src/lib.rs"])],
    task_plan: [oneTask(["src/slug.rs", "src/lib.rs"])],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "Add slug",
        files: [
          {
            path: "src/slug.rs",
            content:
              "/// A URL slug for a title.\npub fn slug(title: &str) -> String {\n    let mut out = String::new();\n    for c in title.to_lowercase().chars() {\n        if c.is_ascii_alphanumeric() {\n            out.push(c);\n        } else if !out.ends_with('-') && !out.is_empty() {\n            out.push('-');\n        }\n    }\n    out.trim_end_matches('-').to_string()\n}\n",
          },
        ],
        edits: [{ path: "src/lib.rs", find: "/// How many words a text has.", replace: "pub mod slug;\n\n/// How many words a text has." }],
      },
    ],
    review: approve,
    test_suite: [
      read("tests/count.rs"),
      {
        files: [{ path: "tests/slug.rs", content: "use words::slug::slug;\n\n#[test]\nfn slug_of_hello_world() {\n    assert_eq!(slug(\"Hello, World!\"), \"hello-world\");\n}\n" }],
        covers: [{ criterion: "AC-1", test: "slug_of_hello_world" }],
      },
    ],
    ...closing,
  },
  adds: ["src/slug.rs", "tests/slug.rs"],
};

export const STACK_CASES: StackCase[] = [python, go, rust];

// ---- the same job, in projects that depend on something that has to be fetched ---------------------------
//
// These need the network once, when the project is installed, so they are run only where that is asked for
// (ENSEMBLE_NET_TESTS=1). After the install nothing in them reaches the network: the change is tried, and the
// tests are run, shut in with what was fetched.

const pythonPackage: StackCase = {
  name: "Python package (pytest)",
  needs: ["python3", "python3-venv"],
  files: {
    "pyproject.toml":
      '[build-system]\nrequires = ["setuptools>=61"]\nbuild-backend = "setuptools.build_meta"\n\n[project]\nname = "shelf"\nversion = "0.1.0"\n\n[project.optional-dependencies]\ntest = ["pytest"]\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n',
    ".gitignore": "__pycache__/\n.venv/\n",
    "src/shelf/__init__.py": "",
    "src/shelf/wordcount.py": 'def count_words(text):\n    """How many words a text has."""\n    return len(text.split())\n',
    "tests/test_wordcount.py": "from shelf.wordcount import count_words\n\n\ndef test_counts_words():\n    assert count_words('one two  three') == 3\n",
  },
  script: {
    prd: [prd],
    architecture: [design("src/shelf/slug.py", "slugify(title: str) -> str, imported as shelf.slug.slugify")],
    task_plan: [oneTask(["src/shelf/slug.py"])],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "Add slugify",
        files: [{ path: "src/shelf/slug.py", content: 'import re\n\n\ndef slugify(title):\n    """A URL slug for a title."""\n    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")\n' }],
      },
    ],
    review: approve,
    test_suite: [
      read("tests/test_wordcount.py"),
      {
        files: [{ path: "tests/test_slug.py", content: "from shelf.slug import slugify\n\n\ndef test_slug_of_hello_world():\n    assert slugify('Hello, World!') == 'hello-world'\n" }],
        covers: [{ criterion: "AC-1", test: "test_slug_of_hello_world" }],
      },
    ],
    ...closing,
  },
  adds: ["src/shelf/slug.py", "tests/test_slug.py"],
};

const goModule: StackCase = {
  name: "Go module with a dependency",
  needs: ["go"],
  files: {
    "go.mod": "module example.com/words\n\ngo 1.21\n\nrequire github.com/google/uuid v1.6.0\n",
    "go.sum": "github.com/google/uuid v1.6.0 h1:NIvaJDMOsjHA8n1jAhLSgzrAzy1Hgr+hNrb57e+94F0=\ngithub.com/google/uuid v1.6.0/go.mod h1:TIyPZe4MgqvfeYDBFedMoGGpEw/LqOeaOT+nhxU+yHo=\n",
    "words.go":
      "// Package words has small helpers for text.\npackage words\n\nimport (\n\t\"strings\"\n\n\t\"github.com/google/uuid\"\n)\n\n// Count says how many words a text has.\nfunc Count(text string) int {\n\treturn len(strings.Fields(text))\n}\n\n// ID is a new name for a text.\nfunc ID() string {\n\treturn uuid.NewString()\n}\n",
    "words_test.go":
      "package words\n\nimport \"testing\"\n\nfunc TestCount(t *testing.T) {\n\tif got := Count(\"one two  three\"); got != 3 {\n\t\tt.Fatalf(\"Count = %d, want 3\", got)\n\t}\n}\n\nfunc TestID(t *testing.T) {\n\tif len(ID()) != 36 {\n\t\tt.Fatal(\"ID is not a UUID\")\n\t}\n}\n",
  },
  script: go.script,
  adds: go.adds,
};

const rustCrate: StackCase = {
  name: "Rust crate with a dependency",
  needs: ["cargo"],
  files: {
    "Cargo.toml": '[package]\nname = "words"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nitoa = "1"\n',
    ".gitignore": "/target\n",
    "src/lib.rs":
      "/// How many words a text has.\npub fn count(text: &str) -> usize {\n    text.split_whitespace().count()\n}\n\n/// The count, written out.\npub fn count_text(text: &str) -> String {\n    itoa::Buffer::new().format(count(text)).to_string()\n}\n",
    "tests/count.rs": "use words::{count, count_text};\n\n#[test]\nfn counts_words() {\n    assert_eq!(count(\"one two  three\"), 3);\n    assert_eq!(count_text(\"one two\"), \"2\");\n}\n",
  },
  script: rust.script,
  adds: rust.adds,
};

const nodePackage: StackCase = {
  name: "Node package with a dependency",
  needs: ["node", "npm"],
  files: {
    "package.json": '{\n  "name": "words",\n  "version": "0.1.0",\n  "type": "module",\n  "scripts": { "test": "node --test" },\n  "dependencies": { "ms": "2.1.3" }\n}\n',
    ".gitignore": "node_modules/\n",
    "src/words.js": 'import ms from "ms";\n\n/** How many words a text has. */\nexport function count(text) {\n  return text.split(/\\s+/).filter(Boolean).length;\n}\n\n/** A length of time, in milliseconds. */\nexport function span(text) {\n  return ms(text);\n}\n',
    "test/words.test.js":
      'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { count, span } from "../src/words.js";\n\ntest("counts words", () => {\n  assert.equal(count("one two  three"), 3);\n  assert.equal(span("2s"), 2000);\n});\n',
  },
  script: {
    prd: [prd],
    architecture: [design("src/slug.js", "export function slugify(title): string")],
    task_plan: [oneTask(["src/slug.js"])],
    "change_set:T-1": [
      {
        taskId: "T-1",
        summary: "Add slugify",
        files: [{ path: "src/slug.js", content: '/** A URL slug for a title. */\nexport function slugify(title) {\n  return title\n    .toLowerCase()\n    .replace(/[^a-z0-9]+/g, "-")\n    .replace(/^-|-$/g, "");\n}\n' }],
      },
    ],
    review: approve,
    test_suite: [
      read("test/words.test.js"),
      {
        files: [
          {
            path: "test/slug.test.js",
            content: 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { slugify } from "../src/slug.js";\n\ntest("slug of hello world", () => {\n  assert.equal(slugify("Hello, World!"), "hello-world");\n});\n',
          },
        ],
        covers: [{ criterion: "AC-1", test: "slug of hello world" }],
      },
    ],
    ...closing,
  },
  adds: ["src/slug.js", "test/slug.test.js"],
};

export const FETCHING_CASES = { python: pythonPackage, go: goModule, rust: rustCrate, node: nodePackage };

// ---- more ways a project is installed, each with one dependency and one test --------------------------------
//
// No team is run on these. What is asked of each is what a run asks of a project before a team can work on it:
// that it installs shut in, with the network, and that its tests then pass on a copy of it with no network.

const wordsJs = "export function count(text) {\n  return text.split(/\\s+/).filter(Boolean).length;\n}\n";
const wordsJsTest =
  'import assert from "node:assert/strict";\nimport test from "node:test";\nimport ms from "ms";\nimport { count } from "../src/words.js";\n\ntest("counts", () => {\n  assert.equal(count("a b"), 2);\n  assert.equal(ms("2s"), 2000);\n});\n';
const nodeWith = (packageManager: string): Record<string, string> => ({
  "package.json": `${JSON.stringify({ name: "words", version: "0.1.0", type: "module", packageManager, scripts: { test: "node --test" }, dependencies: { ms: "2.1.3" } }, null, 2)}\n`,
  "src/words.js": wordsJs,
  "test/words.test.js": wordsJsTest,
});
const wordsJava = 'package words;\n\npublic class Words {\n  public static int count(String text) { return text.trim().split("\\\\s+").length; }\n}\n';
const wordsJavaTest =
  'package words;\n\nimport static org.junit.jupiter.api.Assertions.assertEquals;\nimport org.junit.jupiter.api.Test;\n\nclass WordsTest {\n  @Test void counts() { assertEquals(2, Words.count("a b")); }\n}\n';

export interface InstallCase {
  name: string;
  needs: string[];
  files: Record<string, string>;
  /** Run once, with the network, before the project is read: what a person would have committed, such as a lock file. */
  prepare?: string;
  expect: { stack: string; setup: string; test: string };
}

/** `versions` are those of the tools on this machine, since a project that names its package manager names a version of it. */
export const installCases = (versions: { pnpm: string; bun: string }): InstallCase[] => [
  { name: "pnpm", needs: ["node", "pnpm"], files: nodeWith(`pnpm@${versions.pnpm}`), expect: { stack: "Node (pnpm)", setup: "pnpm install", test: "pnpm test" } },
  // A project that names a version of pnpm other than the one installed. pnpm would fetch that version each time
  // it starts, which a test run, with no network, cannot. It is told to use the one that is here.
  { name: "pnpm, pinned to another version", needs: ["node", "pnpm"], files: nodeWith("pnpm@9.15.4"), expect: { stack: "Node (pnpm)", setup: "pnpm install", test: "pnpm test" } },
  { name: "yarn", needs: ["node", "yarn"], files: nodeWith("yarn@1.22.22"), expect: { stack: "Node (yarn)", setup: "yarn install", test: "yarn test" } },
  { name: "bun", needs: ["node", "bun"], files: nodeWith(`bun@${versions.bun}`), expect: { stack: "Node (bun)", setup: "bun install", test: "bun run test" } },
  {
    name: "uv",
    needs: ["python3", "uv"],
    prepare: "uv lock",
    files: {
      "pyproject.toml": '[project]\nname = "shelf"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n\n[project.optional-dependencies]\ntest = ["pytest"]\n',
      "shelf.py": "def count(text):\n    return len(text.split())\n",
      "tests/test_shelf.py": "from shelf import count\n\n\ndef test_count():\n    assert count('a b') == 2\n",
    },
    expect: { stack: "Python (pytest)", setup: "uv sync --no-install-project --all-extras", test: ".venv/bin/python -m pytest" },
  },
  {
    name: "Bundler",
    needs: ["ruby", "bundle"],
    files: {
      Gemfile: 'source "https://rubygems.org"\n\ngem "minitest"\ngem "rake"\n',
      Rakefile: 'require "rake/testtask"\n\nRake::TestTask.new(:test) do |t|\n  t.libs << "lib" << "test"\n  t.pattern = "test/**/*_test.rb"\nend\n',
      "lib/words.rb": "module Words\n  def self.count(text)\n    text.split.length\n  end\nend\n",
      "test/words_test.rb": 'require "minitest/autorun"\nrequire "words"\n\nclass WordsTest < Minitest::Test\n  def test_count\n    assert_equal 2, Words.count("a b")\n  end\nend\n',
    },
    expect: { stack: "Ruby (Minitest)", setup: "bundle install", test: "bundle exec rake test" },
  },
  {
    name: "Composer",
    needs: ["php", "composer"],
    files: {
      "composer.json": `${JSON.stringify({ name: "example/words", autoload: { "psr-4": { "Words\\": "src/" } }, "require-dev": { "phpunit/phpunit": "^11" } }, null, 2)}\n`,
      "phpunit.xml": '<?xml version="1.0"?>\n<phpunit bootstrap="vendor/autoload.php" cacheDirectory=".phpunit.cache">\n  <testsuites><testsuite name="all"><directory>tests</directory></testsuite></testsuites>\n</phpunit>\n',
      "src/Words.php": "<?php\nnamespace Words;\n\nclass Words\n{\n    public static function count(string $text): int\n    {\n        return count(preg_split('/\\s+/', trim($text)));\n    }\n}\n",
      "tests/WordsTest.php": "<?php\nuse PHPUnit\\Framework\\TestCase;\nuse Words\\Words;\n\nfinal class WordsTest extends TestCase\n{\n    public function testCount(): void\n    {\n        $this->assertSame(2, Words::count('a b'));\n    }\n}\n",
    },
    expect: { stack: "PHP (Composer)", setup: "composer install --no-interaction", test: "vendor/bin/phpunit" },
  },
  {
    name: "Gradle",
    needs: ["java", "gradle"],
    files: {
      "settings.gradle": "rootProject.name = 'words'\n",
      "build.gradle":
        "plugins { id 'java' }\nrepositories { mavenCentral() }\ndependencies {\n  testImplementation 'org.junit.jupiter:junit-jupiter:5.10.2'\n  testRuntimeOnly 'org.junit.platform:junit-platform-launcher'\n}\ntest { useJUnitPlatform() }\n",
      "src/main/java/words/Words.java": wordsJava,
      "src/test/java/words/WordsTest.java": wordsJavaTest,
    },
    expect: { stack: "Java or Kotlin (Gradle)", setup: "gradle --no-daemon -q testClasses && (gradle --no-daemon -q test || true)", test: "gradle --no-daemon --offline test" },
  },
  {
    name: "Maven",
    needs: ["java", "mvn"],
    files: {
      "pom.xml":
        '<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>example</groupId>\n  <artifactId>words</artifactId>\n  <version>0.1.0</version>\n  <properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>\n  <dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.10.2</version><scope>test</scope></dependency></dependencies>\n  <build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.2.5</version></plugin></plugins></build>\n</project>\n',
      "src/main/java/words/Words.java": wordsJava,
      "src/test/java/words/WordsTest.java": wordsJavaTest,
    },
    expect: {
      stack: "Java (Maven)",
      setup: "mvn -B -q -Dmaven.repo.local=.m2/repository dependency:go-offline && (mvn -B -q -Dmaven.repo.local=.m2/repository -Dmaven.test.failure.ignore=true test || true)",
      test: "mvn -B -q -Dmaven.repo.local=.m2/repository -o test",
    },
  },
];

/** A workspace that holds one of the projects. */
export async function projectOf(one: StackCase): Promise<Workspace> {
  const workspace = await tempWorkspace();
  await workspace.write(Object.entries(one.files).map(([path, content]) => ({ path, content })));
  return workspace;
}

/** Whether this machine can run a case where a run's commands run. */
export async function canRun(one: StackCase): Promise<boolean> {
  const workspace = await tempWorkspace();
  try {
    const there = await programsThatRun(workspace, one.needs);
    return one.needs.every((program) => there.has(program));
  } finally {
    await workspace.dispose();
  }
}

/**
 * A run on one of the projects, the way the app starts one: the project is read, the machine is asked whether
 * it can build it, what has to be installed is installed, and the team is given what was read.
 */
export async function runStack(
  one: StackCase,
  script: Record<string, ScriptedReply[]> = {},
  config: TeamConfigInput = {},
  /** Put in the environment of every command besides what the project's stack asks for. */
  env: Record<string, string> = {},
): Promise<{ result: RunResult; provider: ScriptedProvider; workspace: Workspace; setup?: string }> {
  const workspace = await projectOf(one);
  const reading = await readWorkspace(workspace);
  workspace.configure({ ...reading.setting, env: { ...reading.setting.env, ...env } });
  const cannot = await cannotRunHere(workspace, reading);
  if (cannot !== undefined) throw new Error(cannot);
  const setup = reading.facts.setup?.command;
  if (setup !== undefined) {
    const installed = await workspace.run(setup, 300_000, { network: true });
    if (installed.exitCode !== 0) throw new Error(`setup failed: ${installed.outputTail}`);
  }
  const provider = new ScriptedProvider({ ...one.script, ...script });
  const result = await runTeam({
    request,
    workspace,
    provider,
    // Desks are on: a change is tried on a copy of the project, which is where a stack's tools have to work too.
    config: { developers: 1, models: { fast: "f", strong: "s" }, testTimeoutMs: 300_000, trial: true, commands: true, ...reading.config, ...config },
    project: reading.facts,
    approve: approveAll,
  });
  return { result, provider, workspace, ...(setup === undefined ? {} : { setup }) };
}

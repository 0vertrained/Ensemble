/**
 * The owner's password.
 *
 * A private network, or this computer alone, decides who can reach the app.
 * This decides who may use it once reached, so a shared or stolen device on
 * that network is not enough on its own, and neither is a program on this
 * computer, such as the installer of a project the team works on.
 *
 *   - The password is kept only as an scrypt hash with its own salt.
 *   - Signing in gives the browser a random token in a cookie that scripts
 *     cannot read and other sites cannot send. The server keeps only a hash
 *     of the token, so the file on disk signs nobody in.
 *   - Wrong passwords are counted. After five in a row every attempt is
 *     refused for a while, and the wait doubles with each further miss.
 *   - Passwords are checked one at a time, so a burst of guesses cannot
 *     outrun the count.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { RunError } from "./runs.js";

const SCRYPT = { N: 32_768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 } as const;
const SESSION_MS = 30 * 86_400_000;
const MAX_SESSIONS = 20;
const FREE_MISSES = 5;
export const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

interface Saved {
  password?: { salt: string; hash: string; N: number; r: number; p: number };
  sessions?: { id: string; expires: number }[];
}

const derive = (password: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, 64, { ...cost, maxmem: SCRYPT.maxmem }, (error, key) => (error ? reject(error) : resolve(key)));
  });

const idOf = (token: string): string => createHash("sha256").update(token).digest("hex");

export class Owner {
  private misses = 0;
  private lockedUntil = 0;
  private checking: Promise<unknown> = Promise.resolve();
  /** Whoever waits for a password to be chosen. */
  private readonly waiting: (() => void)[] = [];

  private constructor(
    private readonly file: string,
    private saved: Saved,
    private readonly now: () => number,
  ) {}

  static async open(dataDir: string, options: { now?: () => number } = {}): Promise<Owner> {
    const file = path.join(dataDir, "owner.json");
    let saved: Saved = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof parsed === "object" && parsed !== null) saved = parsed as Saved;
    } catch {
      // No password has been chosen yet.
    }
    return new Owner(file, saved, options.now ?? Date.now);
  }

  /** Forget the password and sign every browser out. For an owner who is locked out, run on the machine itself. */
  static async reset(dataDir: string): Promise<boolean> {
    const file = path.join(dataDir, "owner.json");
    const had = await readFile(file).then(
      () => true,
      () => false,
    );
    await rm(file, { force: true });
    return had;
  }

  /** Whether a password has been chosen. Until then the first person to open the app chooses it. */
  get configured(): boolean {
    return this.saved.password !== undefined;
  }

  /** Waits until a password has been chosen, which it does not have to do where there is one. */
  whenChosen(): Promise<void> {
    return this.configured ? Promise.resolve() : new Promise((resolve) => this.waiting.push(resolve));
  }

  private async write(next: Saved): Promise<void> {
    const live = (next.sessions ?? []).filter((s) => s.expires > this.now());
    const kept: Saved = { ...next, sessions: live.slice(-MAX_SESSIONS) };
    await mkdir(path.dirname(this.file), { recursive: true });
    const draft = `${this.file}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(kept, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await chmod(draft, 0o600);
    await rename(draft, this.file);
    this.saved = kept;
  }

  private static acceptable(password: string): void {
    if (password.length < MIN_PASSWORD) throw new RunError(400, `Choose a password of at least ${MIN_PASSWORD} characters. A few unrelated words work well.`);
    if (password.length > MAX_PASSWORD) throw new RunError(400, `Keep the password under ${MAX_PASSWORD} characters.`);
  }

  private async hashed(password: string): Promise<NonNullable<Saved["password"]>> {
    const salt = randomBytes(16);
    const cost = { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
    return { salt: salt.toString("base64"), hash: (await derive(password, salt, cost)).toString("base64"), ...cost };
  }

  private session(): { token: string; entry: { id: string; expires: number } } {
    const token = randomBytes(32).toString("base64url");
    return { token, entry: { id: idOf(token), expires: this.now() + SESSION_MS } };
  }

  /** One password check at a time, counted. */
  private matches(password: string): Promise<boolean> {
    const turn = this.checking.then(async () => {
      const wait = this.lockedUntil - this.now();
      if (wait > 0) {
        const minutes = Math.ceil(wait / 60_000);
        throw new RunError(429, `Too many wrong passwords. Try again in ${wait < 90_000 ? `${Math.ceil(wait / 1000)} seconds` : `${minutes} minutes`}.`);
      }
      const kept = this.saved.password;
      if (kept === undefined) throw new RunError(409, "No password has been chosen yet.");
      let same = false;
      if (password.length <= MAX_PASSWORD) {
        const given = await derive(password, Buffer.from(kept.salt, "base64"), { N: kept.N, r: kept.r, p: kept.p });
        const wanted = Buffer.from(kept.hash, "base64");
        same = given.length === wanted.length && timingSafeEqual(given, wanted);
      }
      if (same) {
        this.misses = 0;
        return true;
      }
      this.misses += 1;
      if (this.misses >= FREE_MISSES) this.lockedUntil = this.now() + Math.min(15 * 60_000, 30_000 * 2 ** (this.misses - FREE_MISSES));
      return false;
    });
    this.checking = turn.catch(() => undefined);
    return turn;
  }

  /** Choose the password. Only possible while there is none. Returns the token for this browser. */
  async choose(password: string): Promise<string> {
    if (this.configured) throw new RunError(409, "A password has already been chosen. Sign in with it.");
    Owner.acceptable(password);
    const chosen = await this.hashed(password);
    // Checked again after the slow part: two people choosing at once must not both win.
    if (this.configured) throw new RunError(409, "A password has already been chosen. Sign in with it.");
    const { token, entry } = this.session();
    await this.write({ password: chosen, sessions: [entry] });
    for (const go of this.waiting.splice(0)) go();
    return token;
  }

  /** Returns the token for this browser, or refuses. */
  async signIn(password: string): Promise<string> {
    if (!(await this.matches(password))) throw new RunError(401, "That is not the password.");
    const { token, entry } = this.session();
    await this.write({ ...this.saved, sessions: [...(this.saved.sessions ?? []), entry] });
    return token;
  }

  /** Whether this token is a browser that signed in and has not been signed out or timed out. */
  check(token: string | undefined): boolean {
    if (token === undefined || token === "" || token.length > 200) return false;
    const id = Buffer.from(idOf(token));
    return (this.saved.sessions ?? []).some((s) => {
      const kept = Buffer.from(String(s.id));
      return s.expires > this.now() && kept.length === id.length && timingSafeEqual(kept, id);
    });
  }

  async signOut(token: string | undefined): Promise<void> {
    if (token === undefined) return;
    const id = idOf(token);
    await this.write({ ...this.saved, sessions: (this.saved.sessions ?? []).filter((s) => s.id !== id) });
  }

  /** Change the password. Every other browser is signed out; the one that asked stays in. */
  async change(current: string, next: string, token: string | undefined): Promise<void> {
    Owner.acceptable(next);
    if (!(await this.matches(current))) throw new RunError(401, "The current password is not right, so nothing was changed.");
    const id = token === undefined ? "" : idOf(token);
    await this.write({ password: await this.hashed(next), sessions: (this.saved.sessions ?? []).filter((s) => s.id === id) });
  }
}

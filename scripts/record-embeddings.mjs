#!/usr/bin/env node
/**
 * Record what an embedding model makes of the test wiki, so that the tests of
 * search by meaning run on a real model's vectors without a model service.
 *
 *   npm run build
 *   node scripts/record-embeddings.mjs all-minilm
 *   node scripts/record-embeddings.mjs embeddinggemma --host http://127.0.0.1:11434 --source "Ollama 0.40"
 *
 * It needs an Ollama that serves the model (ollama pull <model>). It runs the
 * app's own search over packages/core/test/fixtures/retrieval-wiki.json and
 * keeps every text the search had embedded, with its vector, in
 * packages/core/test/fixtures/embeddings-<model>.json. Run it again after a
 * change to how pages are cut into passages: the texts change with it, and
 * the test says which are missing.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { OllamaEmbedder, Wiki, fingerprint } from "../packages/core/dist/index.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { host: { type: "string" }, source: { type: "string" } } });
const model = positionals[0];
if (model === undefined) {
  console.error("Name the embedding model: node scripts/record-embeddings.mjs all-minilm");
  process.exit(2);
}
const host = values.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
const fixtures = path.resolve(import.meta.dirname, "../packages/core/test/fixtures");
const wikiOf = JSON.parse(await readFile(path.join(fixtures, "retrieval-wiki.json"), "utf8"));

/** A vector as eight bits a number. How close two vectors are moves by less than 0.01, and the file is a quarter the size. */
const pack = (vector) => {
  const most = Math.max(...vector.map(Math.abs)) || 1;
  return Buffer.from(Int8Array.from(vector, (x) => Math.round((x / most) * 127)).buffer).toString("base64");
};

const real = new OllamaEmbedder({ model, baseUrl: host });
const vectors = {};
const recording = {
  model,
  async embed(texts, as, signal) {
    const made = await real.embed(texts, as, signal);
    texts.forEach((text, i) => (vectors[`${as}:${fingerprint(text)}`] = pack(made[i])));
    return made;
  },
};

const wiki = await Wiki.open(await mkdtemp(path.join(tmpdir(), "ensemble-record-")), { embedder: recording });
for (const page of wikiOf.pages) await wiki.write(page, "agent");
const status = await wiki.reindex();
if (!status.meaning) {
  console.error(`${host} did not make embeddings with ${model}: ${status.reason}`);
  process.exit(1);
}
for (const request of wikiOf.requests) await wiki.passages(request.ask, 12);

const file = path.join(fixtures, `embeddings-${model.replace(/[^a-z0-9.-]+/gi, "-")}.json`);
const sorted = Object.fromEntries(Object.entries(vectors).sort(([a], [b]) => a.localeCompare(b)));
await writeFile(file, `${JSON.stringify({ model, source: values.source ?? `Ollama at ${host}`, vectors: sorted }, null, 1)}\n`, "utf8");
console.log(`Kept ${Object.keys(sorted).length} vectors of ${model} in ${path.relative(process.cwd(), file)}`);

// build/farm/run-put.mjs <farm run tag> <file> -- add a file to a farm run (its e2e.json), next to the
// run's index: in the run's own release if it has one, else <tag>.<file> in the permanent releases.
import fs from 'node:fs';
import path from 'node:path';
import { Releases } from './cdn/releases.mjs';
const [tag, file] = process.argv.slice(2), rels = new Releases(), name = path.basename(file);
if (await rels.get(tag)) await rels.upload(tag, name, fs.readFileSync(file), true);
else { await rels.open(); await rels.upload(rels.place(`${tag}.${name}`), `${tag}.${name}`, fs.readFileSync(file), true); }

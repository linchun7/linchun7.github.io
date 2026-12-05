import {readFileSync} from "node:fs";
import {validateIndex,validateRows} from "./model.mjs";
const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const editions = validateIndex(read("data/index.json"));
const n = editions.reduce((sum,edition)=>sum+validateRows(read(edition.file),edition).length,0);
console.log(`Release datasets: ${editions.length} editions, ${n} verified-schema rows`);

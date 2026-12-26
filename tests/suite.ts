// Node 20 on Windows does not expand shell wildcards in --test paths.
import { readdir } from "node:fs/promises";

const files = await readdir(new URL(".", import.meta.url));
for (const file of files.filter((name) => name.endsWith(".test.ts"))) {
  await import(`./${file}`);
}

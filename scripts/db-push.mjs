import { spawnSync } from "node:child_process";

// Builds must succeed for deployments that have no database attached
// (e.g. preview builds), so schema sync only runs when one is configured.
if (!process.env.DATABASE_URL) {
  console.warn("[build] DATABASE_URL is not set — skipping `prisma db push`.");
  process.exit(0);
}

const result = spawnSync("npx", ["prisma", "db", "push", "--skip-generate"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

process.exit(result.status ?? 1);

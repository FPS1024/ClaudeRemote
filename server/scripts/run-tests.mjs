import { spawnSync } from "node:child_process";

function run(script) {
  const result = spawnSync(process.execPath, [script], {
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const build = spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);

run("scripts/config-test.mjs");
run("scripts/pairing-test.mjs");
run("scripts/approval-test.mjs");
run("scripts/ws-smoke.mjs");

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

test("the bundled server exits after its native parent disappears", { skip: process.platform !== "darwin", timeout: 10000 }, async () => {
  const preload = resolve(import.meta.dirname, "desktop-parent-watch.cjs");
  const code = `const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['--require',${JSON.stringify(preload)},'-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    console.log(child.pid); setInterval(()=>{},1000);`;
  const parent = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] });
  let childPid;
  try {
    const [chunk] = await once(parent.stdout, "data");
    childPid = Number(String(chunk).trim());
    assert.ok(Number.isSafeInteger(childPid) && childPid > 0);
    await delay(400);
    process.kill(childPid, 0);
    parent.kill("SIGKILL");
    await once(parent, "exit");
    let exited = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      await delay(200);
      try { process.kill(childPid, 0); } catch { exited = true; break; }
    }
    assert.ok(exited, "server should not remain orphaned");
  } finally {
    parent.kill();
    if (childPid) { try { process.kill(childPid, "SIGTERM"); } catch {} }
  }
});

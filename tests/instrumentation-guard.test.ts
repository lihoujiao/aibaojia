import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "../instrumentation";
import { stopTimeoutJudgeLoop, timeoutJudgeLoopRunning } from "../lib/timeout-judge";

test("生产 instrumentation 不启动 setInterval", async () => {
  const env = process.env as Record<string, string | undefined>;
  const previousEnv = env.NODE_ENV;
  const previousRuntime = env.NEXT_RUNTIME;
  const previousPhase = env.NEXT_PHASE;
  stopTimeoutJudgeLoop();
  try {
    env.NODE_ENV = "production";
    env.NEXT_RUNTIME = "nodejs";
    delete env.NEXT_PHASE;
    await register();
    assert.equal(timeoutJudgeLoopRunning(), false);
  } finally {
    stopTimeoutJudgeLoop();
    if (previousEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousEnv;
    if (previousRuntime === undefined) delete env.NEXT_RUNTIME;
    else env.NEXT_RUNTIME = previousRuntime;
    if (previousPhase === undefined) delete env.NEXT_PHASE;
    else env.NEXT_PHASE = previousPhase;
  }
});

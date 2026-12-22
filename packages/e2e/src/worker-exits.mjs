// Loaded before vitest, which says that a test process died but not how.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const { fork } = childProcess;
childProcess.fork = (...args) => {
  const child = fork(...args);
  child.once("exit", (code, signal) => {
    if (code) console.error(`[Lab] A test process ended by itself: ${signal ?? `code ${code}`}`);
  });
  return child;
};
syncBuiltinESMExports();

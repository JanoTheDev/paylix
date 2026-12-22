import { buildAll } from "./build";

/** Builds once, before the spec files start side by side, and pins that build. */
export default async () => {
  process.env.LAB_BUILD = JSON.stringify(await buildAll());
};

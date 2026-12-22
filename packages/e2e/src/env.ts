import { keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** Throwaway keys, made from their name. They only ever hold money on a lab chain. */
export const labKey = (name: string) => keccak256(stringToBytes(`paylix lab ${name}`));
export const labAccount = (name: string) => privateKeyToAccount(labKey(name));

/** Settings the web app must see while it is built. None of them is real. */
export const BUILD_ENV = {
  DATABASE_URL: "postgresql://lab:lab@127.0.0.1:1/lab",
  BETTER_AUTH_SECRET: "lab-only-secret-lab-only-secret-lab-only",
};

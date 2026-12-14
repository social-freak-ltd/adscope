import { AdscopeError, type Provider } from "./provider.js";

/**
 * Loads the local provider on first use, so cloud-only and offline commands don't pay for it.
 * The cast lets this file type-check on its own. The path stays a literal inside a try block,
 * which lets the bundler include the module when it exists.
 */
export async function loadLocalProvider(): Promise<Provider> {
  let loaded: { createLocalProvider: () => Provider };
  try {
    loaded = (await import("../providers/local/index.js" as string)) as typeof loaded;
  } catch (error) {
    throw new AdscopeError(
      "LOCAL_PROVIDER_UNAVAILABLE",
      `The local provider couldn't be loaded: ${error instanceof Error ? error.message : error}`,
    );
  }
  return loaded.createLocalProvider();
}

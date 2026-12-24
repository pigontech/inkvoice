import { logger } from "../utils/logger";
import { getBackendPlugins } from "./registry";

/** Lets every plugin clear what it may not keep any longer, whether it is on or off. */
export function cleanUpPlugins(): void {
  for (const { id, cleanUp } of getBackendPlugins()) {
    try {
      cleanUp?.();
    } catch (err) {
      logger.error({ err, plugin: id }, "Plugin clean-up error");
    }
  }
}

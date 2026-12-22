import { createHash } from "node:crypto";
import { projectRoot } from "./project.mjs";

// macOS limits Unix socket paths to 104 bytes, including long project/temp roots.
export const discordSocketPath = () => "/tmp/cistack-discord-" + process.getuid() + "-" +
  createHash("sha256").update(projectRoot()).digest("hex").slice(0, 24) + ".sock";

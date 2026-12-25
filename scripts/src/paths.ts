import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
export const path = (relative: string) => fileURLToPath(new URL(relative, root));
export const ENV_FILE = path(".env");

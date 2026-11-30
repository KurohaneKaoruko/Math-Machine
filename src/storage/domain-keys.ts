import { digest } from "./store.js";
export const domainMetadataId = (name: string, id: string) => `meta-${digest({ name, id })}`;

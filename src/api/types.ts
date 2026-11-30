import type { Snapshot, StoredEvent } from "../storage/store.js";
import type { ResearchSnapshot } from "../domain/research.js";
import type { ResearchProgressEvent } from "../research/observation.js";
export type RunSnapshot = Snapshot | ResearchSnapshot;
export interface ResearchCommitEvent { schemaVersion: 2; type: string; runId: string; sequence: number; stateVersion: number; commitHash: string; changedRecords: number }
export type RunEvent = StoredEvent | ResearchCommitEvent | ResearchProgressEvent;

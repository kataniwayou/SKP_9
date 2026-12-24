import type { AssignmentReadDto, CacheReadDto, ProcessorReadDto, SchemaReadDto, StepReadDto, WorkflowReadDto } from './types';

/** The six entities the Inspector reads and saves (spec §7.1; saves go through /model/apply), each at `/{ENTITY_PATH[kind]}/{id}`. */
export type EntityKind = 'workflow' | 'step' | 'processor' | 'schema' | 'assignment' | 'cache';

export interface ReadDtoOf {
  workflow: WorkflowReadDto;
  step: StepReadDto;
  processor: ProcessorReadDto;
  schema: SchemaReadDto;
  assignment: AssignmentReadDto;
  cache: CacheReadDto;
}

export const ENTITY_PATH: Record<EntityKind, string> = {
  workflow: 'workflows', step: 'steps', processor: 'processors', schema: 'schemas', assignment: 'assignments', cache: 'caches',
};

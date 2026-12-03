/** Version-one limits shared by the scanner, catalog and Skill tool. */
import { skillNamePattern } from '../../shared/contracts/skills.ts';

export const SKILL_NAME_PATTERN = skillNamePattern;
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
export const MAX_CATALOG_DESCRIPTION_LENGTH = 500;
export const MIN_CATALOG_DESCRIPTION_LENGTH = 80;
export const MAX_CATALOG_TOTAL_LENGTH = 8_000;
export const MAX_SKILL_FILE_BYTES = 256 * 1024;
export const MAX_SKILL_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_SKILL_IMPORT_ENTRIES = 4096;
export const MAX_SKILL_RESOURCE_FILE_BYTES = 1024 * 1024;
export const MAX_SKILL_BODY_BYTES = 16_000;
export const MAX_SKILL_REFERENCE_BYTES = 10_000;
export const MAX_SKILL_RESOURCES = 64;
export const MAX_SKILL_RESULT_RESOURCES = 32;
export const MAX_SKILL_RESULT_BYTES = 28_000;

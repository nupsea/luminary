/** The random arm a section is in for a study feature (#627); drawn by the server, once. */

import { apiPost } from "@/lib/apiClient"
import type { components } from "@/types/api"

export type StudyFeature = "pretest" | "attempt_first" | "free_recall"
type SectionArm = components["schemas"]["SectionArmResponse"]

export const drawSectionArm = (feature: StudyFeature, sectionId: string) =>
  apiPost<SectionArm>(`/study/retention/${feature}/sections/${sectionId}/arm`)

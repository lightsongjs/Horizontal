import type { Project } from '../lib/types'
import { isInboxProject } from '../lib/captureTokens'
import { ProjectMark } from './ProjectMark'

/**
 * Cerculețul de progres al proiectului, în culoarea lui: cât din el e gata
 * (macheta `design/things`). Inbox n-are capăt, deci își păstrează iconița.
 */
export function ProgressPie({ project, pct, size, inboxSize = 18 }: {
  project: Pick<Project, 'id' | 'name' | 'accent'>
  pct: number
  /** Clasa de mărime (`big` în titlul paginii). */
  size?: 'big'
  inboxSize?: number
}) {
  if (isInboxProject(project)) return <ProjectMark project={project} size={inboxSize} />
  return (
    <span
      className={`pie${size ? ` ${size}` : ''}`}
      style={{ ['--v' as string]: pct, ['--pc' as string]: project.accent || undefined }}
      title={`${pct}% gata`}
    />
  )
}
